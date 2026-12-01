import {
	EMPTY_COVERAGE,
	EMPTY_STATUS,
	REPORT_OUTPUT_SCHEMA,
	renderBrief,
	TOOL_DESCRIPTIONS,
} from "./brief";
import type { Campaign } from "./campaign";
import type { AriadneConfig, Tier } from "./config";
import { artifactDirectory, writeArtifactAtomically } from "./artifacts";
import { rankCandidates } from "./candidates";
import { branchLiveness, isStale, projectCoverage } from "./coverage";
import { evaluateSeal, budgetOverruns } from "./gate";
import type { AriadneHost, ToolCallContext, ToolResult } from "./host";
import { parseEvidenceLine, verifyEvidence } from "./evidence";
import { appendLesson, lessonsPathFor } from "./lessons";
import { repeatedModelWarnings } from "./models";
import { renderCorrectionMessage, renderSuggestionMessage } from "./prompts";
import { reclaimStale } from "./reclaim";
import { rehashEvidence } from "./rehash";
import { addSuggestion, listSuggestions, resolveSuggestion } from "./suggestions";
import {
	AriadneError,
	effectiveBudget,
	hasUnverifiedCover,
	hasVerifiedCover,
	isClaimExpired,
	isLive,
	isVerified,
	newClaim,
	renewClaim,
	validateContract,
	type Attempt,
	type AttemptOutcome,
	type AriadneState,
	type Branch,
	type BranchRole,
	type Budget,
	type Claim,
	type ContractDraft,
	type CoverageKey,
	type Crosscheck,
	type Evidence,
	type Fact,
	type FactProvenance,
	type Intent,
	type IntentProvenance,
	type ObservedItem,
	type ReviewVerdict,
	type SealReceipt,
} from "./ledger";
import type { AgentLiveness } from "./types";
import { campaignUsage, formatUsage, formatUsageTotal, hasAttemptUsage } from "./usage";

export type AriadneToolName =
	| "contract"
	| "add_intents"
	| "open_attempt"
	| "open_branch"
	| "open_wave"
	| "report"
	| "verify"
	| "hint"
	| "board"
	| "retro"
	| "seal"
	| "attach"
	| "adopt"
	| "cancel"
	| "correct"
	| "resume"
	| "suggest";

export interface RegisteredTools {
	names: AriadneToolName[];
	execute(name: AriadneToolName, params: Record<string, unknown>, call: ToolCallContext): Promise<ToolResult>;
}

const ROLES: Record<BranchRole, true> = {
	recon: true,
	explore: true,
	verify: true,
	report: true,
	custom: true,
};
const OUTCOMES: Record<AttemptOutcome, true> = {
	progress: true,
	covered: true,
	refuted: true,
	blocked: true,
	exhausted: true,
	paused: true,
	canceled: true,
	crosscheck: true,
};
const TIERS: Record<Tier, true> = { fast: true, good: true };
const BRANCH_ID = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;

function text(content: string, details: unknown): ToolResult {
	return { content, details };
}

function failure(error: unknown): ToolResult {
	if (error instanceof AriadneError) {
		return { content: `${error.code}: ${error.message}`, isError: true, details: { code: error.code } };
	}
	return {
		content: `TOOL_ERROR: ${error instanceof Error ? error.message : String(error)}`,
		isError: true,
		details: { code: "TOOL_ERROR" },
	};
}

async function executeHandler(
	handler: (params: Record<string, unknown>, call: ToolCallContext) => Promise<ToolResult>,
	params: Record<string, unknown>,
	call: ToolCallContext,
): Promise<ToolResult> {
	try {
		return await handler(params, call);
	} catch (error) {
		return failure(error);
	}
}

function record(value: unknown, field: string): Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new AriadneError("INVALID_INPUT", `${field} must be an object.`);
	}
	return value as Record<string, unknown>;
}

function requiredText(value: unknown, field: string): string {
	if (typeof value !== "string" || value.trim() === "") {
		throw new AriadneError("INVALID_INPUT", `${field} must be non-empty.`);
	}
	return value.trim();
}

function optionalText(value: unknown, field: string): string | undefined {
	if (value === undefined || value === null) return undefined;
	return requiredText(value, field);
}

function stringList(value: unknown, field: string): string[] {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value)) throw new AriadneError("INVALID_INPUT", `${field} must be an array.`);
	return value.map((item, index) => requiredText(item, `${field}[${index}]`));
}

function parseEvidence(value: unknown, field: string): Evidence[] {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value)) throw new AriadneError("INVALID_INPUT", `${field} must be an array.`);
	return value.map((item, index) => {
		const line = requiredText(item, `${field}[${index}]`);
		return parseEvidenceLine(line, `${field}[${index}]`);
	});
}

function parseFacts(
	value: unknown,
	reportEvidence: readonly Evidence[],
	provenance: FactProvenance,
): Fact[] {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value)) throw new AriadneError("INVALID_INPUT", "facts must be an array.");
	return value.map((item, index) => {
		if (typeof item === "string") {
			const factText = requiredText(item, `facts[${index}]`);
			if (reportEvidence.length === 0) {
				throw new AriadneError("FACT_EVIDENCE", `facts[${index}] needs evidence in the same report.`);
			}
			return { text: factText, evidence: [...reportEvidence], provenance };
		}
		const fact = record(item, `facts[${index}]`);
		const factText = requiredText(fact["text"], `facts[${index}].text`);
		const own = parseEvidence(fact["evidence"], `facts[${index}].evidence`);
		const evidence = own.length > 0 ? own : [...reportEvidence];
		if (evidence.length === 0) {
			throw new AriadneError("FACT_EVIDENCE", `facts[${index}] needs at least one evidence line.`);
		}
		return { text: factText, evidence, provenance };
	});
}

function parseCandidates(value: unknown, cap: number | undefined): string[] {
	const items = stringList(value, "candidateIntents");
	return cap === undefined ? items : items.slice(0, cap);
}

function freshClaim(host: AriadneHost, config: AriadneConfig, now: number, ownerAgentId?: string): Claim {
	return newClaim(host.newId(), now, config.staleAfterMs, ownerAgentId);
}

function renewedBranchClaim(
	branch: Branch,
	host: AriadneHost,
	config: AriadneConfig,
	now: number,
	ownerAgentId?: string,
): Claim {
	return branch.claim === undefined
		? freshClaim(host, config, now, ownerAgentId)
		: renewClaim(branch.claim, now, config.staleAfterMs, ownerAgentId);
}

function advisoryWindows(params: Record<string, unknown>): { effortMs?: number; checkpointEveryMs?: number } {
	const parse = (field: string): number | undefined => {
		const value = params[field];
		if (value === undefined || value === null) return undefined;
		if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
			throw new AriadneError("INVALID_INPUT", `${field} must be a positive integer.`);
		}
		return value;
	};
	const effortMs = parse("effortMs");
	const checkpointEveryMs = parse("checkpointEveryMs");
	return {
		...(effortMs === undefined ? {} : { effortMs }),
		...(checkpointEveryMs === undefined ? {} : { checkpointEveryMs }),
	};
}

function branchList(state: AriadneState): Branch[] {
	return Object.values(state.branches).sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

function untrackedAgents(state: AriadneState, agents: readonly AgentLiveness[]): AgentLiveness[] {
	const tracked = new Set<string>();
	for (const branch of Object.values(state.branches)) {
		if (branch.spawn !== undefined) tracked.add(branch.spawn.agentId);
	}
	return agents
		.filter(agent => agent.kind === "sub" && !tracked.has(agent.id))
		.sort((a, b) => a.id.localeCompare(b.id));
}

function renderUntrackedAgents(state: AriadneState, agents: readonly AgentLiveness[]): string[] {
	const untracked = untrackedAgents(state, agents);
	if (untracked.length === 0) return ["- none"];
	return untracked.map(
		agent =>
			`- ${agent.id} name=${agent.name} status=${agent.status} parent=${agent.parentId ?? "none"}`,
	);
}

function trackedRunningWorker(state: AriadneState, host: AriadneHost): boolean {
	const agents = host.agents.list();
	return branchList(state).some(branch => isLive(branch) && branchLiveness(branch, agents) === "running");
}

function keyFor(state: AriadneState, keyId: string): CoverageKey {
	const key = state.contract?.covers.find(item => item.id === keyId);
	if (key === undefined) throw new AriadneError("UNKNOWN_KEY", `Coverage key ${keyId} is not in the contract.`);
	return key;
}

function branchFor(state: AriadneState, id: string): Branch {
	const branch = state.branches[id];
	if (branch === undefined) throw new AriadneError("UNKNOWN_BRANCH", `Branch ${id} does not exist.`);
	return branch;
}

function intentFor(state: AriadneState, id: string): Intent {
	const intent = state.intents[id];
	if (intent === undefined) throw new AriadneError("UNKNOWN_INTENT", `Intent ${id} does not exist.`);
	return intent;
}

function intentList(state: AriadneState): Intent[] {
	return Object.values(state.intents).sort(
		(a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
	);
}

function assertParallelSlot(
	state: AriadneState,
	config: AriadneConfig,
	key: string,
	angle: string,
	pending: readonly Pick<Intent, "id" | "key" | "angle" | "status">[] = [],
	ignoreIntentId?: string,
): void {
	const cap = config.maxParallelPerKey;
	const normalized = angle.trim().toLowerCase();
	const intents = [...intentList(state), ...pending].filter(
		intent => intent.id !== ignoreIntentId && (intent.key ?? "") === key,
	);
	const duplicate = intents.find(intent => intent.angle.trim().toLowerCase() === normalized);
	if (duplicate !== undefined) {
		throw new AriadneError(
			"DUPLICATE_INTENT",
			`Key ${key === "" ? "(exploratory)" : key} already has an Intent with angle "${angle}". Use a new angle with new evidence.`,
		);
	}
	if (cap === 0) return;
	const active = intents.filter(intent => intent.status === "open" || intent.status === "claimed").length;
	if (active >= cap) {
		throw new AriadneError(
			"PARALLEL_LIMIT",
			`Key ${key === "" ? "(exploratory)" : key} already has ${active} active Intent(s); maxParallelPerKey is ${cap}.`,
		);
	}
}

function assertBranchIdentity(state: AriadneState, host: AriadneHost, id: string): void {
	const existing = Object.values(state.branches).find(
		branch => branch.id.toLowerCase() === id.toLowerCase(),
	);
	if (existing !== undefined) throw new AriadneError("DUPLICATE_BRANCH", `Branch ${id} already exists.`);
	const agent = host.agents
		.list()
		.find(item => item.id.toLowerCase() === id.toLowerCase() || item.name.toLowerCase() === id.toLowerCase());
	if (agent !== undefined) throw new AriadneError("AGENT_EXISTS", `Agent ${id} already exists.`);
}

function assertKeySlot(state: AriadneState, covers: string): CoverageKey {
	const key = keyFor(state, covers);
	if (state.retiredKeys.includes(covers)) throw new AriadneError("KEY_RETIRED", `Key ${covers} is retired.`);
	if (hasVerifiedCover(state, covers)) throw new AriadneError("KEY_COVERED", `Key ${covers} has a verified cover.`);
	if (hasUnverifiedCover(state, covers)) {
		throw new AriadneError("UNVERIFIED_COVER", `Key ${covers} has an unverified cover; verify or downgrade it first.`);
	}
	return key;
}

function claimedIntent(
	host: AriadneHost,
	key: string,
	scope: string,
	angle: string,
	branchId: string,
	now: number,
	extra: { provenance?: IntentProvenance; parentId?: string } = {},
): Intent {
	return {
		id: host.newId(),
		...(key === "" ? {} : { key }),
		scope,
		angle,
		provenance: extra.provenance ?? "director",
		...(extra.parentId === undefined ? {} : { parentId: extra.parentId }),
		status: "claimed",
		createdAt: now,
		updatedAt: now,
		branchId,
	};
}

interface BranchSpec {
	id: string;
	role: BranchRole;
	scope: string;
	entryPoints: string[];
	covers: string;
	angle: string;
	tier?: Tier;
	parentId?: string;
}

function parseBranchSpec(value: unknown, index: number, config: AriadneConfig): BranchSpec {
	const field = `branches[${index}]`;
	const spec = record(value, field);
	const id = requiredText(spec["id"], `${field}.id`);
	if (!BRANCH_ID.test(id)) throw new AriadneError("BRANCH_ID_INVALID", `Invalid branch id: ${id}`);
	const role = requiredText(spec["role"], `${field}.role`) as BranchRole;
	if (ROLES[role] !== true) {
		throw new AriadneError("ROLE_INVALID", `Invalid branch role: ${role}; use ${Object.keys(ROLES).join(", ")}.`);
	}
	if (Array.isArray(spec["entryPoints"]) && spec["entryPoints"].length === 0) {
		throw new AriadneError("ENTRY_POINTS_EMPTY", "entryPoints, when supplied, must not be empty.");
	}
	const scope = requiredText(spec["scope"], `${field}.scope`);
	const covers = requiredText(spec["covers"], `${field}.covers`);
	const angle = requiredText(spec["angle"], `${field}.angle`);
	const requestedTier = optionalText(spec["tier"], `${field}.tier`) as Tier | undefined;
	const tier = requestedTier ?? config.defaultTier;
	if (tier !== undefined && TIERS[tier] !== true) throw new AriadneError("TIER_INVALID", `Invalid tier: ${tier}`);
	const parentId = optionalText(spec["parentId"], `${field}.parentId`);
	return {
		id,
		role,
		scope,
		entryPoints: stringList(spec["entryPoints"], `${field}.entryPoints`),
		covers,
		angle,
		...(tier === undefined ? {} : { tier }),
		...(parentId === undefined ? {} : { parentId }),
	};
}

function requireMode(state: AriadneState): void {
	if (!state.mode) throw new AriadneError("MODE_NOT_ACTIVE", "Ariadne mode is not active.");
}

function requireDirector(call: ToolCallContext): void {
	if (call.agent.kind !== "main") {
		throw new AriadneError("DIRECTOR_ONLY", "Only the director may use the campaign tools.");
	}
}

function coverageWords(state: AriadneState, host: AriadneHost): string {
	const coverage = projectCoverage(state, host.agents.list());
	return `Coverage ${coverage.counts.covered}/${coverage.counts.required} covered · owned ${coverage.counts.owned} · running ${coverage.counts.running}`;
}

function requireContract(state: AriadneState): NonNullable<AriadneState["contract"]> {
	if (state.contract === undefined) throw new AriadneError("NO_CONTRACT", "Set a contract first.");
	return state.contract;
}

function attemptsForKey(state: AriadneState, keyId: string): Attempt[] {
	return branchList(state)
		.filter(branch => branch.covers === keyId)
		.flatMap(branch => branch.attempts);
}

function compact(host: AriadneHost, text: string, tokens: number): string {
	if (host.countTokens(text) <= tokens) return text;
	const notice = "\n… compacted; use detail: full";
	let low = 0;
	let high = text.length;
	while (low < high) {
		const middle = Math.ceil((low + high) / 2);
		if (host.countTokens(text.slice(0, middle) + notice) <= tokens) low = middle;
		else high = middle - 1;
	}
	return text.slice(0, low) + notice;
}

function renderCoverage(state: AriadneState, host: AriadneHost): string[] {
	const coverage = projectCoverage(state, host.agents.list());
	if (coverage.cells.length === 0) return [EMPTY_STATUS, EMPTY_COVERAGE];
	return coverage.cells.map(cell => {
		const marker = cell.marker === undefined ? "" : ` ${cell.marker}`;
		const branch = cell.branchId === undefined ? "" : ` branch=${cell.branchId}`;
		const unverified =
			cell.unverifiedCover === undefined ? "" : ` unverified-cover=${cell.unverifiedCover}`;
		const superseded = cell.superseded.length === 0 ? "" : ` superseded=${cell.superseded.join(",")}`;
		const hint = cell.key.evidenceHint === undefined ? "none" : cell.key.evidenceHint;
		return `- ${cell.key.id} [${cell.required ? "required" : "optional"}] ${cell.state}${marker}${branch}${unverified}${superseded} hint=${hint} attempts=${cell.attempts} independent=${cell.independentAttempts}`;
	});
}

function renderBranches(state: AriadneState, host: AriadneHost): string[] {
	const agents = host.agents.list();
	const branches = branchList(state);
	if (branches.length === 0) return ["- none"];
	return branches.map(branch => {
		const liveness = branchLiveness(branch, agents);
		const stale = isStale(branch, host.now(), host.getConfig().staleAfterMs) ? " stale" : "";
		const disposition = branch.disposition === undefined ? "" : ` disposition=${branch.disposition}`;
		const parent = branch.parentId === undefined ? "" : ` parent=${branch.parentId}`;
		const isolation = branch.isolation === undefined ? "" : ` isolation=${branch.isolation}`;
		const spawn =
			branch.spawn === undefined
				? " agent=none"
				: ` agent=${branch.spawn.agentId}${branch.spawn.model === undefined ? "" : ` model=${branch.spawn.model}`} usage=${formatUsage(branch.spawn.usage, false)}${branch.spawn.patchPath === undefined ? "" : ` patch=${branch.spawn.patchPath}`}${branch.spawn.branchName === undefined ? "" : ` branch=${branch.spawn.branchName}`}`;
		const draft = branch.draft === undefined ? "" : ` draft=${branch.draft.outcome}`;
		const crosscheck =
			branch.crosscheck === undefined ? "" : ` crosscheck=${branch.crosscheck.agreement}`;
		return `- ${branch.id} ${branch.status}${stale} key=${branch.covers} angle=${branch.angle}${branch.wave === undefined ? "" : ` wave=${branch.wave}`}${isolation} live=${liveness}${parent}${spawn}${draft}${crosscheck}${disposition}`;
	});
}

function renderWaves(state: AriadneState): string[] {
	const groups = new Map<string, Branch[]>();
	for (const branch of branchList(state)) {
		if (branch.wave === undefined) continue;
		const group = groups.get(branch.wave) ?? [];
		group.push(branch);
		groups.set(branch.wave, group);
	}
	if (groups.size === 0) return ["- none"];
	return [...groups.entries()]
		.sort(([left], [right]) => left.localeCompare(right))
		.map(
			([wave, branches]) =>
				`- ${wave}: ${branches.map(branch => `${branch.id} (${branch.covers})`).join(", ")}`,
		);
}

function renderAttention(state: AriadneState, host: AriadneHost, config: AriadneConfig): string[] {
	const coverage = projectCoverage(state, host.agents.list());
	const agents = host.agents.list();
	const notes: string[] = [];
	for (const cell of coverage.cells) {
		if (cell.unverifiedCover !== undefined) {
			notes.push(`UNVERIFIED_COVER key=${cell.key.id} branch=${cell.unverifiedCover}`);
		}
	}
	for (const branch of branchList(state)) {
		const liveness = branchLiveness(branch, agents);
		if (liveness === "orphaned") notes.push(`ORPHANED_BRANCH branch=${branch.id}`);
		if (liveness === "quiet") notes.push(`QUIET_BRANCH branch=${branch.id}`);
		if (branch.claim?.lostAt !== undefined) notes.push(`CLAIM_LOST branch=${branch.id}`);
		if (branch.crosscheck?.agreement === "conflict") {
			notes.push(`CROSSCHECK_CONFLICT branch=${branch.id}`);
		}
		if (liveness === "running" && config.staleAfterMs !== undefined) {
			const last = branch.checkpoint?.stageChangedAt ?? branch.updatedAt;
			if (host.now() - last > config.staleAfterMs) notes.push(`STALLED_BRANCH branch=${branch.id}`);
		}
		if (branch.status === "covered" && !branch.verified) {
			notes.push(`UNVERIFIED_COVER key=${branch.covers} branch=${branch.id}`);
		}
		if (!isLive(branch) && (branch.disposition === undefined || branch.disposition.trim() === "")) {
			notes.push(`MISSING_DISPOSITION branch=${branch.id}`);
		}
	}
	for (const key of state.contract?.covers ?? []) {
		const attempts = attemptsForKey(state, key.id);
		const repeated = new Set<string>();
		const seen = new Set<string>();
		for (const attempt of attempts) {
			const angle = attempt.angle.trim().toLowerCase();
			if (seen.has(angle)) repeated.add(angle);
			else seen.add(angle);
		}
		if (repeated.size > 0) notes.push(`DUPLICATE_ANGLE key=${key.id}`);
		for (const warning of repeatedModelWarnings(key.id, attempts)) {
			notes.push(`REPEATED_MODEL key=${key.id} model=${warning.model}`);
		}
		const liveAfterCover = branchList(state).find(
			branch => branch.covers === key.id && isLive(branch),
		);
		if (liveAfterCover !== undefined && coverage.cells.some(cell => cell.key.id === key.id && cell.state === "covered")) {
			notes.push(`COVER_AND_LIVE key=${key.id} branch=${liveAfterCover.id}`);
		}
	}
	for (const entry of state.notes) {
		if (entry.text.startsWith("EVIDENCE_TOO_LARGE:")) notes.push(entry.text);
		if (entry.text.includes("CHAIR_ATTENTION")) notes.push(entry.text);
	}
	const activeCap = config.maxActiveBranches;
	const activeCount = branchList(state).filter(isLive).length;
	if (activeCap !== undefined && activeCount > activeCap) {
		notes.push(`ACTIVE_BRANCH_LIMIT ${activeCount} > ${activeCap}`);
	}
	const overruns = budgetOverruns(state, config, host.now());
	if (overruns.length > 0) notes.push(`BUDGET_OVERRUN ${overruns.join("; ")}`);
	if (state.corruption !== undefined) notes.push(`CORRUPTION ${state.corruption}`);
	for (const warning of state.replayWarnings) notes.push(`REPLAY_WARNING ${warning}`);
	return notes;
}

function renderBranchTree(state: AriadneState): string[] {
	const branches = branchList(state);
	const children = new Map<string, Branch[]>();
	const roots: Branch[] = [];
	for (const branch of branches) {
		const parent = branch.parentId !== undefined && state.branches[branch.parentId] !== undefined ? branch.parentId : undefined;
		if (parent === undefined) roots.push(branch);
		else {
			const list = children.get(parent) ?? [];
			list.push(branch);
			children.set(parent, list);
		}
	}
	const lines: string[] = [];
	const visit = (branch: Branch, depth: number, seen: Set<string>): void => {
		if (seen.has(branch.id)) return;
		seen.add(branch.id);
		lines.push(`${"  ".repeat(depth)}- ${branch.id} (${branch.covers}, ${branch.status})`);
		for (const child of children.get(branch.id) ?? []) visit(child, depth + 1, seen);
	};
	const seen = new Set<string>();
	for (const root of roots) visit(root, 0, seen);
	for (const branch of branches) visit(branch, 0, seen);
	return lines;
}

function renderFullFacts(state: AriadneState): string[] {
	const lines: string[] = [];
	for (const branch of branchList(state)) {
		for (const attempt of branch.attempts) {
			if (attempt.facts.length === 0 && attempt.candidateIntents.length === 0) continue;
			lines.push(`- ${branch.id} ${attempt.angle} ${attempt.outcome}`);
			for (const fact of attempt.facts) lines.push(`  fact: ${fact.text}`);
			for (const intent of attempt.candidateIntents) lines.push(`  candidate: ${intent}`);
		}
	}
	return lines;
}

function renderCandidateRanking(state: AriadneState): string[] {
	const ranked = rankCandidates(branchList(state));
	if (ranked.length === 0) return ["- none"];
	return ranked.map(
		rank =>
			`- ${rank.text} · count=${rank.count} · latest=${new Date(rank.latestAt).toISOString()} · keys=${rank.keyIds.join(", ")}`,
	);
}

function renderDrafts(state: AriadneState): string[] {
	return branchList(state).flatMap(branch => {
		const draft = branch.draft;
		if (draft === undefined) return [];
		return [
			`- ${branch.id} draft=${draft.outcome} source=${draft.source} evidence=${draft.evidence.length}: ${draft.summary}`,
		];
	});
}

function renderSteers(state: AriadneState): string[] {
	return state.steers.map(
		steer =>
			`- ${steer.branchId} · agent=${steer.agentId} · ${new Date(steer.at).toISOString()} · ${steer.text}`,
	);
}

function renderIntents(state: AriadneState): string[] {
	const intents = intentList(state);
	if (intents.length === 0) return ["- none"];
	return intents.map(intent => {
		const scope = intent.scope.replace(/\s+/g, " ").trim();
		return `- ${intent.id} ${intent.status} key=${intent.key ?? "none"} angle=${intent.angle} branch=${intent.branchId ?? "none"} scope=${scope}${intent.reason === undefined ? "" : ` reason=${intent.reason}`}${intent.revisit === undefined ? "" : ` revisit=${intent.revisit}`}`;
	});
}

function renderObservations(state: AriadneState): string[] {
	if (state.observations.length === 0) return ["- none"];
	return [...state.observations]
		.sort((a, b) => a.attemptAt - b.attemptAt || a.id.localeCompare(b.id))
		.map(
			item =>
				`- ${item.id} ${item.status} branch=${item.branchId}${item.intentId === undefined ? "" : ` intent=${item.intentId}`}${item.reason === undefined ? "" : ` reason=${item.reason}`}: ${item.text}`,
		);
}

function renderBoard(
	state: AriadneState,
	host: AriadneHost,
	config: AriadneConfig,
	detail: "compact" | "full",
): string {
	const coverage = projectCoverage(state, host.agents.list());
	const lines: string[] = [];
	if (state.contract === undefined) {
		lines.push(EMPTY_STATUS, EMPTY_COVERAGE);
	} else {
		lines.push(`Ariadne · ${state.campaignId}`);
		lines.push(`Goal: ${state.contract.goal}`);
		lines.push(`Contract rev ${state.contract.rev} · ${coverage.counts.covered}/${coverage.counts.required} covered · owned ${coverage.counts.owned} · running ${coverage.counts.running}`);
		if (detail === "compact") {
			const usageRows = branchList(state).flatMap(branch =>
				branch.attempts
					.filter(attempt => attempt.usage !== undefined)
					.map(attempt => `- ${branch.id} ${attempt.angle}: usage=${formatUsage(attempt.usage)}`),
			);
			if (usageRows.length > 0) {
				lines.push("Attempt usage:");
				lines.push(...usageRows);
			}
		}
		lines.push(`Campaign usage: ${formatUsageTotal(campaignUsage(branchList(state)))}`);
		lines.push("Coverage:");
		lines.push(...renderCoverage(state, host));
		lines.push("Branches:");
		lines.push(...renderBranches(state, host));
		const intentFrontier = intentList(state).filter(intent => intent.status === "open");
		lines.push(
			`Intent frontier: ${intentFrontier.length === 0 ? "none" : intentFrontier.map(intent => intent.id).join(", ")}`,
		);
		lines.push("Intents:");
		lines.push(...renderIntents(state));
		lines.push("Observed:");
		lines.push(...renderObservations(state));
		if (detail === "full") {
			lines.push("Untracked agents:");
			lines.push(...renderUntrackedAgents(state, host.agents.list()));
			lines.push("Waves:");
			lines.push(...renderWaves(state));
		}
		const frontier = coverage.cells
			.filter(cell => cell.state === "frontier")
			.map(cell => `${cell.key.id}${cell.marker === undefined ? "" : ` (${cell.marker})`}`);
		lines.push(`Frontier: ${frontier.length === 0 ? "none" : frontier.join(", ")}`);
		const attention = [...new Set(renderAttention(state, host, config))];
		lines.push(`Attention: ${attention.length === 0 ? "none" : attention.join(", ")}`);
		if (detail === "full") {
			lines.push("Branch tree:");
			const tree = renderBranchTree(state);
			lines.push(...(tree.length === 0 ? ["- none"] : tree));
			lines.push("Facts and candidate intents:");
			const facts = renderFullFacts(state);
			lines.push(...(facts.length === 0 ? ["- none"] : facts));
			lines.push("Candidate ranking:");
			lines.push(...renderCandidateRanking(state));
			lines.push("Report drafts:");
			const drafts = renderDrafts(state);
			lines.push(...(drafts.length === 0 ? ["- none"] : drafts));
			lines.push("Hints:");
			lines.push(...(state.hints.length === 0 ? ["- none"] : state.hints.map(hint => `- ${hint.text}`)));
			lines.push("Steers:");
			lines.push(...(state.steers.length === 0 ? ["- none"] : renderSteers(state)));
			lines.push("Attempts:");
			const attempts = branchList(state).flatMap(branch =>
				branch.attempts.map(
					attempt =>
						`- ${branch.id} ${attempt.angle} ${attempt.outcome} review=${attempt.review ?? "none"} model=${attempt.model ?? "none"} tier=${attempt.tier ?? "none"} usage=${formatUsage(attempt.usage, false)}`,
				),
			);
			lines.push(...(attempts.length === 0 ? ["- none"] : attempts));
		}
	}
	return lines.join("\n");
}

async function writeBoardSnapshot(
	host: AriadneHost,
	campaign: Campaign,
	state: AriadneState,
	content?: string,
): Promise<string | null> {
	if (!campaign.config().boardSnapshot || state.campaignId === "") return null;
	const path = artifactDirectory(campaign.config().artifactRoot, state.campaignId, "board.md");
	try {
		await writeArtifactAtomically(host, path, content ?? renderBoard(state, host, campaign.config(), "full"));
		return path;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		host.ui.notify(`Ariadne: board snapshot could not be written: ${message}`, "warning");
		return null;
	}
}

function renderRetro(
	state: AriadneState,
	config: AriadneConfig,
	agents: readonly AgentLiveness[],
): string {
	if (state.contract === undefined) return EMPTY_STATUS;
	const lines = [`Retro · ${state.campaignId}`];
	const current = new Set(state.contract.covers.map(key => key.id));
	const retired = state.retired
		.map(entry => entry.key)
		.filter(key => !current.has(key.id));
	const keys = [...state.contract.covers, ...retired];
	const rows = branchList(state).flatMap(branch =>
		branch.attempts.map(attempt => ({ keyId: branch.covers, branch, attempt })),
	);
	rows.sort((a, b) => a.attempt.at - b.attempt.at);
	const recent = rows.slice(-config.retroRecentAttempts);
	for (const key of keys) {
		const keyRows = recent.filter(row => row.keyId === key.id);
		const suffix = current.has(key.id) ? "" : ", retired";
		lines.push(`## ${key.id} (${key.required ? "required" : "optional"}${suffix})`);
		if (keyRows.length === 0) {
			lines.push("- no recent attempts");
			continue;
		}
		const repeated = new Map<Attempt, string[]>();
		for (const warning of repeatedModelWarnings(key.id, attemptsForKey(state, key.id))) {
			const models = repeated.get(warning.attempt) ?? [];
			models.push(warning.model);
			repeated.set(warning.attempt, models);
		}
		for (const { branch, attempt } of keyRows) {
			const evidence = attempt.evidence.map(item => `${item.kind}:${item.value}`).join(", ");
			lines.push(
				`- ${branch.id} · ${attempt.angle} · ${attempt.outcome} · agent=${branch.spawn?.agentId ?? "none"} · ${attempt.model ?? "model?"}/${attempt.tier ?? "tier?"} · review=${attempt.review ?? "none"} · next=${attempt.nextAngle ?? "none"} · disposition=${branch.disposition ?? "none"} · usage=${formatUsage(attempt.usage, false)}`,
			);
			for (const model of repeated.get(attempt) ?? []) {
				lines.push(`  warning: REPEATED_MODEL key=${key.id} model=${model}`);
			}
			if (evidence !== "") lines.push(`  evidence: ${evidence}`);
			for (const fact of attempt.facts) {
				const factEvidence = fact.evidence.map(item => `${item.kind}:${item.value}`).join(", ");
				lines.push(`  fact: ${fact.text}`);
				lines.push(
					`  fact provenance: branch=${branch.id} attempt=${attempt.angle} at=${new Date(attempt.at).toISOString()} evidence=${factEvidence}`,
				);
			}
			for (const intent of attempt.candidateIntents) lines.push(`  candidate: ${intent}`);
		}
	}
	if (state.hints.length > 0) {
		lines.push("## Hints");
		for (const hint of state.hints) lines.push(`- ${hint.text}`);
	}
	if (state.steers.length > 0) {
		lines.push("## Steers");
		lines.push(...renderSteers(state));
	}
	const crosschecks = branchList(state).filter(branch => branch.crosscheck !== undefined);
	if (crosschecks.length > 0) {
		lines.push("## Crosschecks");
		for (const branch of crosschecks) {
			const crosscheck = branch.crosscheck;
			if (crosscheck === undefined) continue;
			const evidence = crosscheck.evidence.map(item => `${item.kind}:${item.value}`).join(", ");
			lines.push(
				`- ${branch.id} · ${crosscheck.agreement}${crosscheck.siblingBranchId === undefined ? "" : ` · sibling=${crosscheck.siblingBranchId}`}${evidence === "" ? "" : ` · evidence=${evidence}`}${crosscheck.note === undefined ? "" : ` · ${crosscheck.note}`}`,
			);
		}
	}
	lines.push("## Candidate ranking");
	lines.push(...renderCandidateRanking(state));
	lines.push("## Untracked agents");
	lines.push(...renderUntrackedAgents(state, agents));
	lines.push(`Campaign usage: ${formatUsageTotal(campaignUsage(branchList(state)))}`);
	lines.push("Full transcripts: history://<id>.");
	return lines.join("\n");
}

async function runSeal(
	host: AriadneHost,
	campaign: Campaign,
	params: Record<string, unknown>,
): Promise<ToolResult> {
	await reclaimStale(host, campaign);
	const state = campaign.state();
	requireMode(state);
	const config = campaign.config();
	const now = host.now();
	const directorSummary = optionalText(params["summary"], "summary");
	const summary = directorSummary ?? state.chairNote;
	const author =
		directorSummary !== undefined ? "director" : state.chairNote !== undefined ? "chair" : "none";
	const extraWarnings = config.rehashEvidence
		? await rehashEvidence(host, state, config, now)
		: [];
	const result = evaluateSeal({
		state,
		config,
		agents: host.agents.list(),
		now,
		...(summary === undefined ? {} : { summary }),
		summaryAuthor: author,
		extraWarnings,
	});
	const artifacts: string[] = [];
	let receipt: SealReceipt | undefined;
	if (campaign.config().sealReport) {
		const stamp = new Date(result.details.generatedAt).toISOString().replace(/[:.]/g, "-");
		const path = `${campaign.config().artifactRoot}/${state.campaignId}/report-${stamp}.md`;
		await host.fs.write(path, result.report);
		artifacts.push(path);
		let reportHash: string | undefined;
		try {
			reportHash = await host.fs.hash(path);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			host.ui.notify(`Ariadne: report written but could not be hashed; no seal receipt: ${message}`, "warning");
		}
		if (reportHash !== undefined) {
			receipt = { verdict: result.verdict, reportPath: path, reportHash, at: host.now() };
			campaign.append({ type: "receipt", receipt });
		}
	}
	if (campaign.config().lessons && result.passed) {
		try {
			await appendLesson(host, lessonsPathFor(campaign.config().artifactRoot), state, result);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			host.ui.notify(`Ariadne: lesson could not be appended: ${message}`, "warning");
		}
	}
	const details = {
		...result.details,
		artifacts,
		snapshotPath: await writeBoardSnapshot(host, campaign, state),
		reportText: result.report,
		receipt: receipt ?? null,
	};
	const verdictLine = `Seal: ${result.verdict}${result.passed ? " (passed)" : " (blocked)"} · ${result.details.coverage.counts.covered}/${result.details.coverage.counts.required} required covered`;
	const blockers =
		result.details.blockers.length === 0
			? ""
			: ` · blockers: ${result.details.blockers.map(item => item.code).join(", ")}`;
	const artifactLine = artifacts.length === 0 ? "" : ` · report: ${artifacts[0]}`;
	return text(`${verdictLine}${blockers}${artifactLine}`, details);
}

export function registerTools(host: AriadneHost, campaign: Campaign): RegisteredTools {
	const schema = host.schema;

	async function bindAgent(
		params: Record<string, unknown>,
		call: ToolCallContext,
		mode: "attach" | "adopt",
	): Promise<ToolResult> {
		requireDirector(call);
		const state = campaign.state();
		requireMode(state);
		const branch = branchFor(state, requiredText(params["id"], "id"));
		if (!isLive(branch)) {
			throw new AriadneError("TERMINAL_BRANCH", `Branch ${branch.id} is ${branch.status}; it cannot be bound.`);
		}
		const agentId = requiredText(params["agentId"], "agentId");
		const agent = host.agents.list().find(item => item.id === agentId);
		if (agent?.status === "aborted") {
			throw new AriadneError("AGENT_ABORTED", `Agent ${agentId} is aborted; revive it before binding.`);
		}
		if (mode === "adopt") {
			const tracked = Object.values(state.branches).find(
				item => item.id !== branch.id && item.spawn?.agentId === agentId,
			);
			if (tracked !== undefined) {
				throw new AriadneError("AGENT_TRACKED", `Agent ${agentId} is already tracked by Branch ${tracked.id}.`);
			}
		}
		const now = host.now();
		const liveOwner =
			branch.spawn !== undefined &&
			branch.spawn.agentId !== agentId &&
			branch.claim !== undefined &&
			branch.claim.lostAt === undefined &&
			!isClaimExpired(branch.claim, now);
		if (liveOwner) {
			throw new AriadneError(
				"OWNED_BY_OTHER",
				`Branch ${branch.id} is owned by live worker ${branch.spawn?.agentId}; cancel or let its claim expire first.`,
			);
		}
		const claim = freshClaim(host, campaign.config(), now, agentId);
		const nextBranch: Branch = {
			...branch,
			status: "running",
			updatedAt: now,
			leaseUntil: claim.expiresAt,
			claim,
			spawn: {
				...(branch.spawn ?? {}),
				at: branch.spawn?.at ?? now,
				agentId,
			},
		};
		campaign.append({ type: "claim", branch: nextBranch, claim });
		const verb = mode === "attach" ? "Attached" : "Adopted";
		return text(`${verb} ${agentId} to ${branch.id}. ${coverageWords(campaign.state(), host)}`, {
			branch: nextBranch,
			claim,
			agent,
		});
	}

	const handlers: Record<AriadneToolName, (params: Record<string, unknown>, call: ToolCallContext) => Promise<ToolResult>> = {
		async contract(params, call) {
			requireDirector(call);
			const state = campaign.state();
			requireMode(state);
			const draft: ContractDraft = {
				goal: requiredText(params["goal"], "goal"),
				covers: Array.isArray(params["covers"])
					? params["covers"].map((item, index) => {
							const key = record(item, `covers[${index}]`);
							return {
								id: requiredText(key["id"], `covers[${index}].id`),
								description: requiredText(key["description"], `covers[${index}].description`),
								required: key["required"] === true,
								...(key["evidenceHint"] === undefined
									? {}
									: { evidenceHint: requiredText(key["evidenceHint"], `covers[${index}].evidenceHint`) }),
								...(key["minAttempts"] === undefined
									? {}
									: { minAttempts: key["minAttempts"] as number }),
							};
						})
					: [],
				...(params["constraints"] === undefined
					? {}
					: { constraints: stringList(params["constraints"], "constraints") }),
				...(params["budget"] === undefined
					? {}
					: { budget: params["budget"] as Budget }),
				...(params["revise"] === true ? { revise: true } : {}),
				...(params["reason"] === undefined ? {} : { reason: requiredText(params["reason"], "reason") }),
			};
			const result = validateContract(state, draft, host.now(), trackedRunningWorker(state, host));
			campaign.append({ type: "contract", contract: result.contract, retired: result.retired });
			if (state.autonomy === "autopilot") {
				campaign.append({
					type: "note",
					note: {
						at: host.now(),
						kind: "self-operation",
						text: "Contract set in autopilot without chair confirmation.",
						author: "director",
					},
				});
			}
			const retired = result.retired.map(item => item.key.id);
			return text(
				`Contract rev ${result.contract.rev}: ${result.contract.goal}\nKeys: ${result.contract.covers.map(key => `${key.id}${key.required ? "*" : ""}`).join(", ")}${retired.length === 0 ? "" : `\nRetired: ${retired.join(", ")}`}`,
				{ contract: result.contract, retired, coverage: coverageWords(campaign.state(), host) },
			);
		},
		async add_intents(params, call) {
			requireDirector(call);
			const state = campaign.state();
			requireMode(state);
			requireContract(state);
			const config = campaign.config();
			const now = host.now();
			const rawIntents = params["intents"];
			const rawRetireIntents = params["retireIntents"];
			const rawRetireObservations = params["retireObservations"];
			const rawDuplicateSuggestions = params["duplicateSuggestions"];
			const rawIgnoreSuggestions = params["ignoreSuggestions"];
			if (rawIntents !== undefined && !Array.isArray(rawIntents)) {
				throw new AriadneError("INVALID_INPUT", "intents must be an array.");
			}
			if (rawRetireIntents !== undefined && !Array.isArray(rawRetireIntents)) {
				throw new AriadneError("INVALID_INPUT", "retireIntents must be an array.");
			}
			if (rawRetireObservations !== undefined && !Array.isArray(rawRetireObservations)) {
				throw new AriadneError("INVALID_INPUT", "retireObservations must be an array.");
			}
			if (rawDuplicateSuggestions !== undefined && !Array.isArray(rawDuplicateSuggestions)) {
				throw new AriadneError("INVALID_INPUT", "duplicateSuggestions must be an array.");
			}
			if (rawIgnoreSuggestions !== undefined && !Array.isArray(rawIgnoreSuggestions)) {
				throw new AriadneError("INVALID_INPUT", "ignoreSuggestions must be an array.");
			}
			const intentItems = (rawIntents ?? []) as unknown[];
			const retireIntentItems = (rawRetireIntents ?? []) as unknown[];
			const retireObservationItems = (rawRetireObservations ?? []) as unknown[];
			const duplicateItems = (rawDuplicateSuggestions ?? []) as unknown[];
			const ignoreItems = (rawIgnoreSuggestions ?? []) as unknown[];
			if (
				intentItems.length === 0 &&
				retireIntentItems.length === 0 &&
				retireObservationItems.length === 0 &&
				duplicateItems.length === 0 &&
				ignoreItems.length === 0
			) {
				throw new AriadneError(
					"INVALID_INPUT",
					"Pass at least one Intent, Intent retirement, observation retirement, or suggestion decision.",
				);
			}

			const pending: Pick<Intent, "id" | "key" | "angle" | "status">[] = [];
			const specs: {
				key: string;
				scope: string;
				angle: string;
				provenance: IntentProvenance;
				parentId?: string;
				status: "open" | "waiting";
				reason?: string;
				revisit?: string;
				observationId?: string;
				suggestionId?: string;
			}[] = [];
			const observedIds = new Set<string>();
			const promotedSuggestionIds = new Set<string>();
			for (const [index, item] of intentItems.entries()) {
				const field = `intents[${index}]`;
				const spec = record(item, field);
				const scope = requiredText(spec["scope"], `${field}.scope`);
				const angle = optionalText(spec["angle"], `${field}.angle`) ?? scope;
				const rawKey = optionalText(spec["key"], `${field}.key`) ?? "";
				if (rawKey !== "") assertKeySlot(state, rawKey);
				const requestedProvenance = optionalText(spec["provenance"], `${field}.provenance`);
				if (
					requestedProvenance !== undefined &&
					requestedProvenance !== "fact" &&
					requestedProvenance !== "hint" &&
					requestedProvenance !== "director"
				) {
					throw new AriadneError(
						"INVALID_INPUT",
						`${field}.provenance must be fact, hint, or director.`,
					);
				}
				const requestedStatus = optionalText(spec["status"], `${field}.status`) ?? "open";
				if (requestedStatus !== "open" && requestedStatus !== "waiting") {
					throw new AriadneError("INVALID_INPUT", `${field}.status must be open or waiting.`);
				}
				const reason = optionalText(spec["reason"], `${field}.reason`);
				const revisit = optionalText(spec["revisit"], `${field}.revisit`);
				if (requestedStatus === "waiting") {
					if (reason === undefined) {
						throw new AriadneError("WAITING_REASON", `${field} is waiting and needs a reason.`);
					}
					if (revisit === undefined) {
						throw new AriadneError("WAITING_REVISIT", `${field} is waiting and needs a revisit condition.`);
					}
				}
				const parentId = optionalText(spec["parentId"], `${field}.parentId`);
				if (parentId !== undefined && state.intents[parentId] === undefined) {
					throw new AriadneError("UNKNOWN_INTENT", `Parent Intent ${parentId} does not exist.`);
				}
				const observationId = optionalText(spec["observationId"], `${field}.observationId`);
				if (observationId !== undefined) {
					if (observedIds.has(observationId)) {
						throw new AriadneError(
							"OBSERVATION_DUPLICATE",
							`Observation ${observationId} appears twice in the batch.`,
						);
					}
					const observed = state.observations.find(entry => entry.id === observationId);
					if (observed === undefined) {
						throw new AriadneError("UNKNOWN_OBSERVATION", `Observation ${observationId} does not exist.`);
					}
					if (observed.status !== "open") {
						throw new AriadneError(
							"OBSERVATION_NOT_OPEN",
							`Observation ${observationId} is ${observed.status}.`,
						);
					}
					observedIds.add(observationId);
				}
				const suggestionId = optionalText(spec["suggestionId"], `${field}.suggestionId`);
				if (suggestionId !== undefined) {
					if (promotedSuggestionIds.has(suggestionId)) {
						throw new AriadneError(
							"SUGGESTION_DUPLICATE",
							`Suggestion ${suggestionId} appears twice in the batch.`,
						);
					}
					const suggestion = listSuggestions(campaign).find(entry => entry.id === suggestionId);
					if (suggestion === undefined) {
						throw new AriadneError("UNKNOWN_SUGGESTION", `Suggestion ${suggestionId} does not exist.`);
					}
					if (suggestion.status !== "open") {
						throw new AriadneError(
							"SUGGESTION_DECIDED",
							`Suggestion ${suggestionId} is already ${suggestion.status}.`,
						);
					}
					promotedSuggestionIds.add(suggestionId);
				}
				assertParallelSlot(state, config, rawKey, angle, pending);
				pending.push({
					id: "",
					...(rawKey === "" ? {} : { key: rawKey }),
					angle,
					status: requestedStatus,
				});
				specs.push({
					key: rawKey,
					scope,
					angle,
					provenance: (requestedProvenance ?? "director") as IntentProvenance,
					...(parentId === undefined ? {} : { parentId }),
					status: requestedStatus,
					...(reason === undefined ? {} : { reason }),
					...(revisit === undefined ? {} : { revisit }),
					...(observationId === undefined ? {} : { observationId }),
					...(suggestionId === undefined ? {} : { suggestionId }),
				});
			}
			const decidedSuggestionIds = new Set<string>(promotedSuggestionIds);
			const duplicateSuggestions: { id: string; branchId: string; branch?: Branch }[] = [];
			for (const [index, item] of duplicateItems.entries()) {
				const field = `duplicateSuggestions[${index}]`;
				const spec = record(item, field);
				const id = requiredText(spec["id"], `${field}.id`);
				if (decidedSuggestionIds.has(id)) {
					throw new AriadneError("SUGGESTION_DUPLICATE", `Suggestion ${id} appears twice in the batch.`);
				}
				decidedSuggestionIds.add(id);
				const suggestion = listSuggestions(campaign).find(entry => entry.id === id);
				if (suggestion === undefined) {
					throw new AriadneError("UNKNOWN_SUGGESTION", `Suggestion ${id} does not exist.`);
				}
				if (suggestion.status !== "open") {
					throw new AriadneError("SUGGESTION_DECIDED", `Suggestion ${id} is already ${suggestion.status}.`);
				}
				const branch = state.branches[suggestion.branchId];
				duplicateSuggestions.push({
					id,
					branchId: suggestion.branchId,
					...(branch === undefined ? {} : { branch }),
				});
			}
			const ignoredSuggestions: { id: string; reason: string }[] = [];
			for (const [index, item] of ignoreItems.entries()) {
				const field = `ignoreSuggestions[${index}]`;
				const spec = record(item, field);
				const id = requiredText(spec["id"], `${field}.id`);
				const reason = requiredText(spec["reason"], `${field}.reason`);
				if (decidedSuggestionIds.has(id)) {
					throw new AriadneError("SUGGESTION_DUPLICATE", `Suggestion ${id} appears twice in the batch.`);
				}
				decidedSuggestionIds.add(id);
				const suggestion = listSuggestions(campaign).find(entry => entry.id === id);
				if (suggestion === undefined) {
					throw new AriadneError("UNKNOWN_SUGGESTION", `Suggestion ${id} does not exist.`);
				}
				if (suggestion.status !== "open") {
					throw new AriadneError("SUGGESTION_DECIDED", `Suggestion ${id} is already ${suggestion.status}.`);
				}
				ignoredSuggestions.push({ id, reason });
			}

			const retiringIntents: { intent: Intent; reason: string }[] = [];
			for (const [index, item] of retireIntentItems.entries()) {
				const field = `retireIntents[${index}]`;
				const spec = record(item, field);
				const reason = requiredText(spec["reason"], `${field}.reason`);
				const intent = intentFor(state, requiredText(spec["id"], `${field}.id`));
				if (intent.status === "retired") {
					throw new AriadneError("INTENT_RETIRED", `Intent ${intent.id} is already retired.`);
				}
				if (intent.branchId !== undefined && state.branches[intent.branchId] !== undefined && isLive(state.branches[intent.branchId]!)) {
					throw new AriadneError("INTENT_LIVE", `Intent ${intent.id} has a live Branch and cannot be retired.`);
				}
				retiringIntents.push({ intent, reason });
			}

			const retiringObservations: { item: ObservedItem; reason: string }[] = [];
			for (const [index, item] of retireObservationItems.entries()) {
				const field = `retireObservations[${index}]`;
				const spec = record(item, field);
				const reason = requiredText(spec["reason"], `${field}.reason`);
				const id = requiredText(spec["id"], `${field}.id`);
				const observed = state.observations.find(entry => entry.id === id);
				if (observed === undefined) {
					throw new AriadneError("UNKNOWN_OBSERVATION", `Observation ${id} does not exist.`);
				}
				if (observedIds.has(id)) {
					throw new AriadneError("OBSERVATION_CONFLICT", `Observation ${id} is promoted and retired together.`);
				}
				if (observed.status === "promoted") {
					throw new AriadneError("OBSERVATION_PROMOTED", `Observation ${id} is already promoted.`);
				}
				retiringObservations.push({ item: observed, reason });
			}

			const created = specs.map(spec => {
				const base: Intent = {
					id: host.newId(),
					...(spec.key === "" ? {} : { key: spec.key }),
					scope: spec.scope,
					angle: spec.angle,
					provenance: spec.provenance,
					...(spec.parentId === undefined ? {} : { parentId: spec.parentId }),
					status: spec.status,
					...(spec.status === "waiting" && spec.reason !== undefined ? { reason: spec.reason } : {}),
					...(spec.status === "waiting" && spec.revisit !== undefined ? { revisit: spec.revisit } : {}),
					createdAt: now,
					updatedAt: now,
				};
				return {
					intent: base,
					observationId: spec.observationId,
					suggestionId: spec.suggestionId,
				};
			});
			for (const { intent } of created) campaign.append({ type: "intent", intent });
			const observationUpdates: ObservedItem[] = created.flatMap(({ intent, observationId }) => {
				if (observationId === undefined) return [];
				const observed = state.observations.find(entry => entry.id === observationId);
				if (observed === undefined) return [];
				return [{ ...observed, status: "promoted" as const, intentId: intent.id }];
			});
			for (const { item, reason } of retiringObservations) {
				observationUpdates.push({ ...item, status: "retired", reason });
			}
			if (observationUpdates.length > 0) {
				campaign.append({ type: "observation", observations: observationUpdates });
			}
			for (const { intent, reason } of retiringIntents) {
				campaign.append({
					type: "intent",
					intent: { ...intent, status: "retired", reason, updatedAt: now },
				});
			}

			for (const { suggestionId } of created) {
				if (suggestionId === undefined) continue;
				resolveSuggestion(campaign, suggestionId, "promoted");
			}
			for (const duplicate of duplicateSuggestions) {
				resolveSuggestion(campaign, duplicate.id, "duplicate");
				campaign.append({
					type: "note",
					note: {
						at: now,
						kind: "correction",
						text: `DUPLICATE_INTENT: suggestion ${duplicate.id} repeats an existing Intent; it does not create work.`,
						author: "director",
					},
				});
				const branch = duplicate.branch;
				const agentId = branch?.spawn?.agentId;
				if (branch === undefined || agentId === undefined) {
					host.ui.notify(
						`Ariadne: SUGGESTION_DUPLICATE ${duplicate.id} matches an existing Intent; no worker to correct.`,
						"warning",
					);
					continue;
				}
				const delivered = await host.sendToAgent(
					agentId,
					renderCorrectionMessage({
						branchId: branch.id,
						objective: branch.scope,
						boundary:
							branch.entryPoints.length === 0
								? `coverage key ${branch.covers}; angle ${branch.angle}`
								: `${branch.entryPoints.join(", ")}; angle ${branch.angle}`,
						drift: `suggestion ${duplicate.id} repeats an existing Intent`,
					}),
				);
				if (!delivered.ok) {
					host.ui.notify(
						`Ariadne: correction for duplicate suggestion ${duplicate.id} failed: ${delivered.message}`,
						"warning",
					);
				}
			}
			for (const ignored of ignoredSuggestions) {
				resolveSuggestion(campaign, ignored.id, "ignored", ignored.reason);
				campaign.append({
					type: "note",
					note: {
						at: now,
						kind: "correction",
						text: `SUGGESTION_IGNORED: ${ignored.id}: ${ignored.reason}`,
						author: "director",
					},
				});
			}

			const next = campaign.state();
			const ids = created.map(entry => entry.intent.id);
			const retiredIntentIds = retiringIntents.map(entry => entry.intent.id);
			const retiredObservationIds = retiringObservations.map(entry => entry.item.id);
			const promotedIds = created.flatMap(entry =>
				entry.suggestionId === undefined ? [] : [entry.suggestionId],
			);
			const duplicateSuggestionIds = duplicateSuggestions.map(entry => entry.id);
			const ignoredSuggestionIds = ignoredSuggestions.map(entry => entry.id);
			const lines = [
				`Intents added: ${ids.length === 0 ? "none" : ids.join(", ")}`,
				`Intents retired: ${retiredIntentIds.length === 0 ? "none" : retiredIntentIds.join(", ")}`,
				`Observations retired: ${retiredObservationIds.length === 0 ? "none" : retiredObservationIds.join(", ")}`,
				`Suggestions promoted: ${promotedIds.length === 0 ? "none" : promotedIds.join(", ")}`,
				`Suggestions duplicated: ${duplicateSuggestionIds.length === 0 ? "none" : duplicateSuggestionIds.join(", ")}`,
				`Suggestions ignored: ${ignoredSuggestionIds.length === 0 ? "none" : ignoredSuggestionIds.join(", ")}`,
			];
			return text(lines.join("\n"), {
				intents: created.map(entry => entry.intent),
				observations: next.observations,
				retiredIntents: retiredIntentIds,
				retiredObservations: retiredObservationIds,
				promotedSuggestions: promotedSuggestionIds,
				duplicateSuggestions: duplicateSuggestionIds,
				ignoredSuggestions: ignoredSuggestionIds,
				suggestions: listSuggestions(campaign),
			});
		},
		async open_attempt(params, call) {
			requireDirector(call);
			const state = campaign.state();
			requireMode(state);
			requireContract(state);
			const id = requiredText(params["id"], "id");
			if (!BRANCH_ID.test(id)) throw new AriadneError("BRANCH_ID_INVALID", `Invalid branch id: ${id}`);
			assertBranchIdentity(state, host, id);
			const role = requiredText(params["role"], "role") as BranchRole;
			if (ROLES[role] !== true) {
				throw new AriadneError(
					"ROLE_INVALID",
					`Invalid branch role: ${role}; use ${Object.keys(ROLES).join(", ")}.`,
				);
			}
			if (Array.isArray(params["entryPoints"]) && params["entryPoints"].length === 0) {
				throw new AriadneError("ENTRY_POINTS_EMPTY", "entryPoints, when supplied, must not be empty.");
			}
			const requestedTier = optionalText(params["tier"], "tier") as Tier | undefined;
			const tier = requestedTier ?? campaign.config().defaultTier;
			if (tier !== undefined && TIERS[tier] !== true) throw new AriadneError("TIER_INVALID", `Invalid tier: ${tier}`);
			const parentId = optionalText(params["parentId"], "parentId");
			if (parentId !== undefined && state.branches[parentId] === undefined) {
				throw new AriadneError("UNKNOWN_PARENT", `Parent branch ${parentId} does not exist.`);
			}
			const now = host.now();
			const intentId = optionalText(params["intentId"], "intentId");
			let scope: string;
			let angle: string;
			let covers: string;
			let intent: Intent;
			if (intentId !== undefined) {
				const existing = intentFor(state, intentId);
				if (existing.status !== "open") {
					throw new AriadneError("INTENT_NOT_OPEN", `Intent ${intentId} is ${existing.status}, not open.`);
				}
				covers = existing.key ?? "";
				const requestedCovers = optionalText(params["covers"], "covers");
				if (requestedCovers !== undefined && requestedCovers !== covers) {
					throw new AriadneError(
						"INTENT_KEY",
						`Intent ${intentId} serves ${covers === "" ? "no coverage key" : covers}.`,
					);
				}
				if (covers !== "") assertKeySlot(state, covers);
				scope = existing.scope;
				angle = existing.angle;
				intent = { ...existing, status: "claimed", updatedAt: now, branchId: id };
			} else {
				scope = requiredText(params["scope"], "scope");
				angle = requiredText(params["angle"], "angle");
				covers = optionalText(params["covers"], "covers") ?? "";
				if (covers !== "") assertKeySlot(state, covers);
				assertParallelSlot(state, campaign.config(), covers, angle);
				intent = claimedIntent(host, covers, scope, angle, id, now);
			}
			const { maxBranches } = effectiveBudget(state, campaign.config());
			if (maxBranches !== undefined && Object.keys(state.branches).length >= maxBranches) {
				throw new AriadneError("BUDGET_BRANCHES", `Branch budget ${maxBranches} reached.`);
			}
			const isolation = campaign.config().isolationPreset;
			const claim = freshClaim(host, campaign.config(), now);
			const windows = advisoryWindows(params);
			const branch: Branch = {
				id,
				role,
				scope,
				entryPoints: stringList(params["entryPoints"], "entryPoints"),
				covers,
				angle,
				...(tier === undefined ? {} : { tier }),
				contractRev: state.contract?.rev ?? 1,
				...(isolation === undefined ? {} : { isolation }),
				...(parentId === undefined ? {} : { parentId }),
				status: "open",
				createdAt: now,
				updatedAt: now,
				leaseUntil: claim.expiresAt,
				attempts: [],
				evidence: [],
				verified: false,
				intentId: intent.id,
				claim,
				...windows,
			};
			campaign.append({ type: "open", branch, intent });
			const key = covers === "" ? undefined : keyFor(state, covers);
			const prior = branchList(state)
				.filter(item => item.covers === covers && !isLive(item))
				.slice(-3);
			const brief = renderBrief({
				campaignId: state.campaignId,
				contract: requireContract(state),
				...(key === undefined ? {} : { key }),
				branch,
				priorBranches: prior,
				hints: state.hints,
				artifactRoot: campaign.config().artifactRoot,
				...(isolation === undefined ? {} : { isolationPreset: isolation }),
				...(campaign.config().lessons
					? { lessonsPath: lessonsPathFor(campaign.config().artifactRoot) }
					: {}),
				...(campaign.config().briefMaxTokens === undefined
					? {}
					: { briefMaxTokens: campaign.config().briefMaxTokens }),
				countTokens: text => host.countTokens(text),
			});
			const worker = tier === "fast" ? "sonic" : "task";
			const schemaJson = JSON.stringify(REPORT_OUTPUT_SCHEMA);
			const isolationCall = isolation === undefined ? "" : ", isolated: true";
			return text(
				`${brief}\n\n# Task call\nNext: task({ name: "${id}", agent: "${worker}", solutionSpace: ${JSON.stringify(scope)}, task: <the brief>, outputSchema: ${schemaJson}${isolationCall} })`,
				{
					branch,
					intent,
					brief,
					next: {
						name: id,
						agent: worker,
						solutionSpace: scope,
						outputSchema: REPORT_OUTPUT_SCHEMA,
						...(isolation === undefined ? {} : { isolated: true }),
					},
				},
			);
		},
		async open_branch(params, call) {
			requireDirector(call);
			const state = campaign.state();
			requireMode(state);
			requireContract(state);
			const id = requiredText(params["id"], "id");
			if (!BRANCH_ID.test(id)) throw new AriadneError("BRANCH_ID_INVALID", `Invalid branch id: ${id}`);
			const covers = requiredText(params["covers"], "covers");
			assertBranchIdentity(state, host, id);
			const key = assertKeySlot(state, covers);
			const maxBranches = effectiveBudget(state, campaign.config()).maxBranches;
			if (maxBranches !== undefined && Object.keys(state.branches).length >= maxBranches) {
				throw new AriadneError("BUDGET_BRANCHES", `Branch budget ${maxBranches} reached.`);
			}
			const role = requiredText(params["role"], "role") as BranchRole;
			if (ROLES[role] !== true) {
				throw new AriadneError(
					"ROLE_INVALID",
					`Invalid branch role: ${role}; use ${Object.keys(ROLES).join(", ")}.`,
				);
			}
			if (Array.isArray(params["entryPoints"]) && params["entryPoints"].length === 0) {
				throw new AriadneError("ENTRY_POINTS_EMPTY", "entryPoints, when supplied, must not be empty.");
			}
			const scope = requiredText(params["scope"], "scope");
			const angle = requiredText(params["angle"], "angle");
			assertParallelSlot(state, campaign.config(), covers, angle);
			const requestedTier = optionalText(params["tier"], "tier") as Tier | undefined;
			const tier = requestedTier ?? campaign.config().defaultTier;
			if (tier !== undefined && TIERS[tier] !== true) throw new AriadneError("TIER_INVALID", `Invalid tier: ${tier}`);
			const parentId = optionalText(params["parentId"], "parentId");
			if (parentId !== undefined && state.branches[parentId] === undefined) {
				throw new AriadneError("UNKNOWN_PARENT", `Parent branch ${parentId} does not exist.`);
			}
			const now = host.now();
			const isolation = campaign.config().isolationPreset;
			const claim = freshClaim(host, campaign.config(), now);
			const windows = advisoryWindows(params);
			const intent = claimedIntent(host, covers, scope, angle, id, now, {
				...(parentId === undefined ? {} : { parentId }),
			});
			const branch: Branch = {
				id,
				role,
				scope,
				entryPoints: stringList(params["entryPoints"], "entryPoints"),
				covers,
				angle,
				...(tier === undefined ? {} : { tier }),
				contractRev: state.contract?.rev ?? 1,
				...(isolation === undefined ? {} : { isolation }),
				...(parentId === undefined ? {} : { parentId }),
				status: "open",
				createdAt: now,
				updatedAt: now,
				leaseUntil: claim.expiresAt,
				attempts: [],
				evidence: [],
				verified: false,
				intentId: intent.id,
				claim,
				...windows,
			};
			campaign.append({ type: "open", branch, intent });
			const prior = branchList(state)
				.filter(item => item.covers === covers && !isLive(item))
				.slice(-3);
			const brief = renderBrief({
				campaignId: state.campaignId,
				contract: requireContract(state),
				key,
				branch,
				priorBranches: prior,
				hints: state.hints,
				artifactRoot: campaign.config().artifactRoot,
				...(isolation === undefined ? {} : { isolationPreset: isolation }),
				...(campaign.config().lessons
					? { lessonsPath: lessonsPathFor(campaign.config().artifactRoot) }
					: {}),
				...(campaign.config().briefMaxTokens === undefined
					? {}
					: { briefMaxTokens: campaign.config().briefMaxTokens }),
				countTokens: text => host.countTokens(text),
			});
			const worker = tier === "fast" ? "sonic" : "task";
			const schemaJson = JSON.stringify(REPORT_OUTPUT_SCHEMA);
			const isolationCall = isolation === undefined ? "" : ", isolated: true";
			return text(
				`${brief}\n\n# Task call\nNext: task({ name: "${id}", agent: "${worker}", solutionSpace: ${JSON.stringify(scope)}, task: <the brief>, outputSchema: ${schemaJson}${isolationCall} })`,
				{
					branch,
					brief,
					next: {
						name: id,
						agent: worker,
						solutionSpace: scope,
						outputSchema: REPORT_OUTPUT_SCHEMA,
						...(isolation === undefined ? {} : { isolated: true }),
					},
				},
			);
		},
		async open_wave(params, call) {
			requireDirector(call);
			const state = campaign.state();
			requireMode(state);
			requireContract(state);
			const raw = params["branches"];
			if (!Array.isArray(raw) || raw.length === 0) {
				throw new AriadneError("WAVE_EMPTY", "branches must be a non-empty array.");
			}
			const specs = raw.map((item, index) => parseBranchSpec(item, index, campaign.config()));
			const byLowerId = new Map<string, BranchSpec>();
			const idsByIntent = new Map<string, string>();
			const pending: Pick<Intent, "id" | "key" | "angle" | "status">[] = [];
			for (const spec of specs) {
				const lower = spec.id.toLowerCase();
				if (byLowerId.has(lower)) {
					throw new AriadneError("DUPLICATE_BRANCH", `Branch ${spec.id} appears twice in the wave.`);
				}
				byLowerId.set(lower, spec);
				const intentKey = `${spec.covers}\u0000${spec.angle.trim().toLowerCase()}`;
				if (idsByIntent.has(intentKey)) {
					throw new AriadneError(
						"DUPLICATE_INTENT",
						`Key ${spec.covers} repeats angle ${spec.angle} in the wave.`,
					);
				}
				idsByIntent.set(intentKey, spec.id);
				pending.push({ id: "", key: spec.covers, angle: spec.angle, status: "claimed" });
			}
			const maxBranches = effectiveBudget(state, campaign.config()).maxBranches;
			if (maxBranches !== undefined && Object.keys(state.branches).length + specs.length > maxBranches) {
				throw new AriadneError(
					"BUDGET_BRANCHES",
					`Branch budget ${maxBranches} would be exceeded by a wave of ${specs.length}.`,
				);
			}
			const keys = new Map<string, CoverageKey>();
			for (const [index, spec] of specs.entries()) {
				keys.set(spec.id, assertKeySlot(state, spec.covers));
				assertBranchIdentity(state, host, spec.id);
				assertParallelSlot(
					state,
					campaign.config(),
					spec.covers,
					spec.angle,
					pending.slice(0, index),
				);
				if (spec.parentId === undefined) continue;
				const parent = spec.parentId.toLowerCase();
				if (parent === spec.id.toLowerCase()) {
					throw new AriadneError("PARENT_CYCLE", `Branch ${spec.id} cannot parent itself.`);
				}
				const parentSpec = byLowerId.get(parent);
				if (parentSpec !== undefined) {
					spec.parentId = parentSpec.id;
					continue;
				}
				const existingParent = Object.values(state.branches).find(
					branch => branch.id.toLowerCase() === parent,
				);
				if (existingParent === undefined) {
					throw new AriadneError("UNKNOWN_PARENT", `Parent branch ${spec.parentId} does not exist.`);
				}
				spec.parentId = existingParent.id;
			}
			for (const spec of specs) {
				const seen = new Set<string>([spec.id.toLowerCase()]);
				let parentId = spec.parentId;
				while (parentId !== undefined) {
					const parent = parentId.toLowerCase();
					if (seen.has(parent)) {
						throw new AriadneError("PARENT_CYCLE", `Wave parent cycle at ${parentId}.`);
					}
					const parentSpec = byLowerId.get(parent);
					if (parentSpec === undefined) break;
					seen.add(parent);
					parentId = parentSpec.parentId;
				}
			}
			const wave = host.newId();
			const now = host.now();
			const isolation = campaign.config().isolationPreset;
			const intents = specs.map(spec =>
				claimedIntent(host, spec.covers, spec.scope, spec.angle, spec.id, now, {
					...(spec.parentId === undefined ? {} : { parentId: spec.parentId }),
				}),
			);
			const claims = specs.map(() => freshClaim(host, campaign.config(), now));
			const branches: Branch[] = specs.map((spec, index) => {
				const intent = intents[index];
				const claim = claims[index];
				if (intent === undefined || claim === undefined) throw new Error(`Internal: no intent for ${spec.id}.`);
				return {
					id: spec.id,
					role: spec.role,
					scope: spec.scope,
					entryPoints: spec.entryPoints,
					covers: spec.covers,
					angle: spec.angle,
					...(spec.tier === undefined ? {} : { tier: spec.tier }),
					contractRev: state.contract?.rev ?? 1,
					wave,
					...(isolation === undefined ? {} : { isolation }),
					...(spec.parentId === undefined ? {} : { parentId: spec.parentId }),
					status: "open",
					createdAt: now,
					updatedAt: now,
					leaseUntil: claim.expiresAt,
					attempts: [],
					evidence: [],
					verified: false,
					intentId: intent.id,
					claim,
				};
			});
			for (const [index, branch] of branches.entries()) {
				const intent = intents[index];
				if (intent === undefined) throw new Error(`Internal: no intent for ${branch.id}.`);
				campaign.append({ type: "open", branch, intent });
			}
			const briefs = branches.map(branch => {
				const key = keys.get(branch.id);
				if (key === undefined) throw new Error(`Internal: no key for ${branch.id}.`);
				const prior = branchList(state)
					.filter(item => item.covers === branch.covers && !isLive(item))
					.slice(-3);
				return {
					id: branch.id,
					brief: renderBrief({
						campaignId: state.campaignId,
						contract: requireContract(state),
						key,
						branch,
						priorBranches: prior,
						hints: state.hints,
						artifactRoot: campaign.config().artifactRoot,
						...(isolation === undefined ? {} : { isolationPreset: isolation }),
						...(campaign.config().lessons
							? { lessonsPath: lessonsPathFor(campaign.config().artifactRoot) }
							: {}),
						...(campaign.config().briefMaxTokens === undefined
							? {}
							: { briefMaxTokens: campaign.config().briefMaxTokens }),
						countTokens: text => host.countTokens(text),
					}),
				};
			});
			const tasks = branches.map((branch, index) => ({
				name: branch.id,
				agent: branch.tier === "fast" ? "sonic" : "task",
				solutionSpace: branch.scope,
				task: briefs[index]?.brief ?? "",
				outputSchema: REPORT_OUTPUT_SCHEMA,
				...(isolation === undefined ? {} : { isolated: true }),
			}));
			const schemaJson = JSON.stringify(REPORT_OUTPUT_SCHEMA);
			const isolationCall = isolation === undefined ? "" : ", isolated: true";
			const taskLines = tasks.map(
				task =>
					`  { name: "${task.name}", agent: "${task.agent}", solutionSpace: ${JSON.stringify(task.solutionSpace)}, task: <the ${task.name} brief>, outputSchema: ${schemaJson}${isolationCall} }`,
			);
			const lines = [
				`Wave ${wave}: ${branches.map(branch => `${branch.id} (${branch.covers})`).join(", ")}`,
				...briefs.flatMap(item => ["", item.brief]),
				"",
				"# Task call",
				`Next: task({ context: "campaign", tasks: [`,
				...taskLines.map((line, index) => (index === taskLines.length - 1 ? line : `${line},`)),
				"] })",
			];
			return text(lines.join("\n"), { wave, branches, briefs, next: { tasks } });
		},
		async report(params, call) {
			requireDirector(call);
			const state = campaign.state();
			requireMode(state);
			const branch = branchFor(state, requiredText(params["id"], "id"));
			if (branch.verified) throw new AriadneError("FROZEN", `Branch ${branch.id} is verified and frozen.`);
			const acceptedDraft = params["acceptDraft"] === true ? branch.draft : undefined;
			if (params["acceptDraft"] === true && acceptedDraft === undefined) {
				throw new AriadneError("DRAFT_NOT_FOUND", `Branch ${branch.id} has no report draft to accept.`);
			}
			const outcome = (
				acceptedDraft === undefined
					? requiredText(params["outcome"], "outcome")
					: acceptedDraft.outcome
			) as AttemptOutcome;
			if (OUTCOMES[outcome] !== true) throw new AriadneError("OUTCOME_INVALID", `Invalid outcome: ${outcome}`);
			const summary =
				acceptedDraft === undefined
					? requiredText(params["summary"], "summary")
					: acceptedDraft.summary;
			const downgrade =
				branch.status === "covered" &&
				!branch.verified &&
				(outcome === "blocked" || outcome === "exhausted");
			if (!isLive(branch) && !downgrade) {
				throw new AriadneError("TERMINAL_BRANCH", `Branch ${branch.id} is ${branch.status}; later reports are rejected.`);
			}
			const suppliedToken = optionalText(params["claimToken"], "claimToken");
			if (
				suppliedToken !== undefined &&
				(branch.claim === undefined ||
					branch.claim.token !== suppliedToken ||
					branch.claim.lostAt !== undefined ||
					isClaimExpired(branch.claim, host.now()))
			) {
				const note = {
					at: host.now(),
					kind: "correction" as const,
					text: `CLAIM_LOST: a late result for ${branch.id} was discarded.`,
					author: "director" as const,
				};
				campaign.append({ type: "note", note });
				throw new AriadneError("CLAIM_LOST", `The claim for ${branch.id} is lost; the result was discarded.`);
			}
			const now = host.now();
			const winner =
				branch.covers === ""
					? undefined
					: branchList(state).find(
							item => item.id !== branch.id && item.covers === branch.covers && isVerified(item),
						);
			const evidence =
				acceptedDraft === undefined
					? parseEvidence(params["evidence"], "evidence")
					: parseEvidence(acceptedDraft.evidence, "draft.evidence");
			const factProvenance: FactProvenance = { branchId: branch.id, attemptAt: now };
			const facts =
				acceptedDraft === undefined
					? parseFacts(params["facts"], evidence, factProvenance)
					: parseFacts(acceptedDraft.facts, evidence, factProvenance);
			if (
				outcome === "covered" &&
				winner === undefined &&
				!evidence.some(item => item.kind === "path" || item.kind === "manifest")
			) {
				throw new AriadneError(
					"COVER_NEEDS_PATH",
					"A covered outcome needs at least one path: or manifest: evidence line.",
				);
			}
			if (outcome === "refuted" && evidence.length === 0) {
				throw new AriadneError("REFUTE_NEEDS_EVIDENCE", "A refuted outcome needs evidence.");
			}
			const candidateIntents =
				acceptedDraft === undefined
					? parseCandidates(params["candidateIntents"], campaign.config().maxCandidateIntents)
					: parseCandidates(acceptedDraft.candidateIntents, campaign.config().maxCandidateIntents);
			const review = optionalText(params["review"], "review") as ReviewVerdict | undefined;
			if (review !== undefined && review !== "thin" && review !== "solid") {
				throw new AriadneError("REVIEW_INVALID", `Invalid review: ${review}`);
			}
			const nextAngle = optionalText(params["nextAngle"], "nextAngle");
			const duplicate = branch.attempts.some(attempt => {
				const sameEvidence =
					attempt.evidence.length === evidence.length &&
					attempt.evidence.every((item, index) => {
						const other = evidence[index];
						return other !== undefined && item.kind === other.kind && item.value === other.value;
					});
				const sameFacts =
					attempt.facts.length === facts.length &&
					attempt.facts.every((fact, index) => {
						const other = facts[index];
						return (
							other !== undefined &&
							fact.text === other.text &&
							JSON.stringify(fact.evidence) === JSON.stringify(other.evidence)
						);
					});
				return (
					attempt.outcome === outcome &&
					attempt.summary === summary &&
					attempt.angle === branch.angle &&
					attempt.review === review &&
					attempt.nextAngle === nextAngle &&
					sameEvidence &&
					sameFacts &&
					JSON.stringify(attempt.candidateIntents) === JSON.stringify(candidateIntents)
				);
			});
			if (duplicate) {
				throw new AriadneError("DUPLICATE_DELIVERY", `An identical result is already recorded for ${branch.id}.`);
			}
			if (winner !== undefined) {
				const agreement: Crosscheck["agreement"] =
					outcome === "covered" ? "agree" : outcome === "refuted" ? "conflict" : "unknown";
				const crosscheck: Crosscheck = {
					at: now,
					siblingBranchId: winner.id,
					agreement,
					evidence,
					note: summary,
				};
				const remainingBranch: Branch = { ...branch };
				delete remainingBranch.claim;
				delete remainingBranch.draft;
				const nextBranch: Branch = {
					...remainingBranch,
					status: "crosscheck",
					updatedAt: now,
					leaseUntil: 0,
					evidence: [...branch.evidence, ...evidence],
					crosscheck,
					disposition: summary,
					...(outcome === "paused" ? { pausedReason: summary } : {}),
				};
				const intent =
					branch.intentId === undefined ? undefined : state.intents[branch.intentId];
				const nextIntent =
					intent === undefined
						? undefined
						: { ...intent, status: "resolved" as const, updatedAt: now };
				campaign.append({
					type: "crosscheck",
					branch: nextBranch,
					crosscheck,
					...(nextIntent === undefined ? {} : { intent: nextIntent }),
				});
				return text(
					`Crosscheck ${agreement} for ${branch.id} against ${winner.id}. ${coverageWords(campaign.state(), host)}`,
					{
						branch: nextBranch,
						crosscheck,
						...(nextIntent === undefined ? {} : { intent: nextIntent }),
					},
				);
			}
			if (outcome === "paused" && branch.spawn !== undefined) {
				const worker = host.agents.list().find(item => item.id === branch.spawn?.agentId);
				if (worker !== undefined && worker.status !== "aborted") {
					throw new AriadneError(
						"PAUSE_REQUIRES_KILL",
						`Kill worker ${branch.spawn.agentId} before reporting paused.`,
					);
				}
			}
			const attemptUsage =
				branch.spawn?.usage !== undefined && !hasAttemptUsage(branch)
					? { usage: branch.spawn.usage }
					: {};
			const attempt: Attempt = {
				at: now,
				angle: branch.angle,
				outcome,
				summary,
				facts,
				evidence,
				candidateIntents,
				...(nextAngle === undefined ? {} : { nextAngle }),
				...(branch.spawn?.model === undefined ? {} : { model: branch.spawn.model }),
				...((branch.spawn?.tier ?? branch.tier) === undefined
					? {}
					: { tier: (branch.spawn?.tier ?? branch.tier) as Tier }),
				...attemptUsage,
				...(review === undefined ? {} : { review }),
			};
			const terminal = outcome !== "progress";
			const remainingBranch: Branch = { ...branch };
			if (acceptedDraft !== undefined) delete remainingBranch.draft;
			if (!terminal) {
				const stage = optionalText(params["stage"], "stage") ?? summary;
				const nextStep =
					optionalText(params["nextStep"], "nextStep") ?? nextAngle ?? summary;
				const previous = branch.checkpoint;
				const checkpoint = {
					at: now,
					stage,
					stageChangedAt:
						previous !== undefined && previous.stage === stage ? previous.stageChangedAt : now,
					evidence,
					facts,
					nextStep,
				};
				const claim = renewedBranchClaim(
					branch,
					host,
					campaign.config(),
					now,
					branch.claim?.ownerAgentId,
				);
				const running = branchLiveness(branch, host.agents.list()) === "running";
				const nextBranch: Branch = {
					...remainingBranch,
					status: running ? "running" : "checkpointed",
					updatedAt: now,
					leaseUntil: claim.expiresAt,
					claim,
					attempts: [...branch.attempts, attempt],
					evidence: [...branch.evidence, ...evidence],
					checkpoint,
				};
				campaign.append({ type: "checkpoint", branch: nextBranch, checkpoint });
				const observations: ObservedItem[] =
					branch.role === "recon"
						? candidateIntents.map(candidate => ({
								id: host.newId(),
								text: candidate,
								branchId: branch.id,
								attemptAt: now,
								status: "open" as const,
							}))
						: [];
				if (observations.length > 0) {
					campaign.append({ type: "observation", observations });
				}
				return text(
					`Checkpoint for ${branch.id} (${branch.covers}) stage=${checkpoint.stage}. ${coverageWords(campaign.state(), host)}`,
					{ branch: nextBranch, attempt, checkpoint, observations },
				);
			}
			const nextBranch: Branch = {
				...remainingBranch,
				status: outcome,
				updatedAt: now,
				leaseUntil: 0,
				attempts: [...branch.attempts, attempt],
				evidence: [...branch.evidence, ...evidence],
				disposition: summary,
				...(outcome === "paused" ? { pausedReason: summary } : {}),
			};
			delete nextBranch.claim;
			const intent =
				branch.intentId === undefined ? undefined : state.intents[branch.intentId];
			const nextIntent =
				intent === undefined
					? undefined
					: { ...intent, status: "resolved" as const, updatedAt: now };
			const observations: ObservedItem[] =
				branch.role === "recon"
					? candidateIntents.map(candidate => ({
							id: host.newId(),
							text: candidate,
							branchId: branch.id,
							attemptAt: now,
							status: "open" as const,
						}))
					: [];
			campaign.append({
				type: "attempt",
				branch: nextBranch,
				...(nextIntent === undefined ? {} : { intent: nextIntent }),
			});
			if (observations.length > 0) {
				campaign.append({ type: "observation", observations });
			}
			return text(
				`Reported ${outcome} for ${branch.id} (${branch.covers}). ${coverageWords(campaign.state(), host)}`,
				{
					branch: nextBranch,
					attempt,
					...(nextIntent === undefined ? {} : { intent: nextIntent }),
					observations,
				},
			);
		},
		async verify(params, call) {
			requireDirector(call);
			const state = campaign.state();
			requireMode(state);
			const branch = branchFor(state, requiredText(params["id"], "id"));
			if (branch.status !== "covered") {
				throw new AriadneError("NOT_COVERED", `Branch ${branch.id} is ${branch.status}, not covered.`);
			}
			if (branch.verified) throw new AriadneError("FROZEN", `Branch ${branch.id} is verified and frozen.`);
			const winner = branchList(state).find(
				item => item.id !== branch.id && item.covers === branch.covers && isVerified(item),
			);
			if (winner !== undefined) {
				throw new AriadneError(
					"KEY_COVERED",
					`Key ${branch.covers} already has a verified cover at ${winner.id}; record a crosscheck instead.`,
				);
			}
			const covering = [...branch.attempts].reverse().find(attempt => attempt.outcome === "covered");
			if (covering === undefined) throw new AriadneError("NOT_COVERED", `Branch ${branch.id} has no covering attempt.`);
			const explicit = parseEvidence(params["evidence"], "evidence");
			const all = [...covering.evidence, ...explicit];
			const unique = [...new Map(all.map(item => [`${item.kind}:${item.value}`, item])).values()];
			const maxBytes = campaign.config().evidenceMaxBytes;
			const result = await verifyEvidence(
				host,
				unique,
				maxBytes === undefined ? {} : { maxBytes },
			);
			const resolved = result.evidence;
			if (result.oversized !== undefined) {
				const message = `${result.oversized.path} is ${result.oversized.size} bytes; the cap is ${result.oversized.maxBytes}.`;
				campaign.append({
					type: "note",
					note: {
						at: host.now(),
						kind: "correction",
						text: `EVIDENCE_TOO_LARGE: ${message}`,
						author: "director",
					},
				});
				throw new AriadneError("EVIDENCE_TOO_LARGE", message);
			}
			const verified = result.verified;
			if (!verified) {
				const missing = resolved.some(
					item =>
						item.note === "missing" || item.note === "not a file" || item.note === "empty",
				);
				return text(
					`Verify: unverified for ${branch.id}${missing ? " (missing path)" : " (no regular file hashed)"}.`,
					{ branchId: branch.id, verified: false, evidence: resolved },
				);
			}
			const nextBranch: Branch = {
				...branch,
				verified: true,
				updatedAt: host.now(),
				leaseUntil: 0,
				evidence: [...branch.evidence, ...resolved],
			};
			delete nextBranch.claim;
			campaign.append({ type: "verify", branch: nextBranch });
			const window = campaign.config().crosscheckWindowMs;
			if (window !== undefined) {
				const siblings = branchList(campaign.state()).filter(
					item => item.id !== branch.id && item.covers === branch.covers && isLive(item),
				);
				for (const sibling of siblings) {
					let stop: (() => void) | undefined;
					stop = host.setInterval(() => {
						stop?.();
						host.ui.notify(
							`Ariadne: CROSSCHECK_WINDOW branch=${sibling.id} key=${branch.covers}; ask it to checkpoint or accept a partial result.`,
							"warning",
						);
						void host.sendUserMessage(
							`<ariadne-crosscheck>
CROSSCHECK window for Branch ${sibling.id} on coverage key ${branch.covers}. Branch ${branch.id} already holds the verified cover.
Ask ${sibling.id} to checkpoint or deliver a partial result; the crosscheck records agreement, conflict, or unknown. This alert never stops the worker.
</ariadne-crosscheck>`,
							{ attribution: "agent" },
						);
					}, window);
				}
			}
			return text(
				`Verified ${branch.id}: ${resolved.filter(item => item.sha256 !== undefined).length} file hash(es). ${coverageWords(campaign.state(), host)}`,
				{ branch: nextBranch, verified: true, evidence: resolved },
			);
		},
		async hint(params, call) {
			requireDirector(call);
			const state = campaign.state();
			requireMode(state);
			const hint = {
				id: host.newId(),
				text: requiredText(params["text"], "text"),
				at: host.now(),
				author: "human" as const,
			};
			campaign.append({ type: "hint", hint });
			return text(`Hint recorded: ${hint.text}`, { hint });
		},
		async suggest(params, _call) {
			const state = campaign.state();
			requireMode(state);
			const id = requiredText(params["id"], "id");
			const branch = Object.values(state.branches).find(
				item => item.id.toLowerCase() === id.toLowerCase(),
			);
			if (branch === undefined) throw new AriadneError("UNKNOWN_BRANCH", `Branch ${id} does not exist.`);
			if (!isLive(branch)) {
				throw new AriadneError("TERMINAL_BRANCH", `Branch ${branch.id} is ${branch.status}; it cannot suggest.`);
			}
			const scope = requiredText(params["scope"], "scope");
			const angle = requiredText(params["angle"], "angle");
			const evidence = stringList(params["evidence"], "evidence");
			const suggestion = addSuggestion(campaign, {
				id: branch.id,
				branchId: branch.id,
				scope,
				angle,
				evidence,
				at: host.now(),
			});
			if (host.isIdle()) {
				await host.sendUserMessage(
					renderSuggestionMessage({
						branchId: branch.id,
						scope,
						angle,
						evidence,
					}),
					{ attribution: "agent" },
				);
			}
			return text(
				`Suggestion recorded for ${branch.id}: ${scope} (${angle}). Advisory only; the director decides.`,
				{ suggestion },
			);
		},
		async board(params, call) {
			requireDirector(call);
			const readOnly = params["readOnly"] === true;
			if (!readOnly) await reclaimStale(host, campaign);
			const state = campaign.state();
			requireMode(state);
			const detailParam = optionalText(params["detail"], "detail");
			const detail = detailParam === "full" ? "full" : "compact";
			const content =
				detail === "compact"
					? compact(
							host,
							renderBoard(state, host, campaign.config(), detail),
							campaign.config().boardCompactTokens,
						)
					: renderBoard(state, host, campaign.config(), detail);
			const coverage = projectCoverage(state, host.agents.list());
			const snapshotPath = readOnly
				? null
				: await writeBoardSnapshot(host, campaign, state, detail === "full" ? content : undefined);
			return text(content, {
				contract: state.contract ?? null,
				campaignId: state.campaignId,
				sessionId: state.sessionId,
				mode: state.mode,
				autonomy: state.autonomy,
				coverage,
				counts: coverage.counts,
				branches: branchList(state),
				intents: state.intents,
				observations: state.observations,
				claims: branchList(state).flatMap(branch =>
					branch.claim === undefined ? [] : [{ branchId: branch.id, ...branch.claim }],
				),
				hints: state.hints,
				steers: state.steers,
				candidateRanking: rankCandidates(branchList(state)),
				untrackedAgents: untrackedAgents(state, host.agents.list()),
				suggestions: listSuggestions(campaign),
				receipt: state.lastReceipt ?? null,
				snapshotPath,
			});
		},
		async retro(_params, call) {
			requireDirector(call);
			const state = campaign.state();
			requireMode(state);
			return text(renderRetro(state, campaign.config(), host.agents.list()), {
				contract: state.contract ?? null,
				branches: branchList(state),
				hints: state.hints,
				steers: state.steers,
				candidateRanking: rankCandidates(branchList(state)),
				untrackedAgents: untrackedAgents(state, host.agents.list()),
			});
		},
		async cancel(params, call) {
			requireDirector(call);
			const state = campaign.state();
			requireMode(state);
			const branch = branchFor(state, requiredText(params["id"], "id"));
			const reason = requiredText(params["reason"], "reason");
			if (!isLive(branch)) {
				throw new AriadneError("TERMINAL_BRANCH", `Branch ${branch.id} is ${branch.status}; it cannot be canceled.`);
			}
			const agentId = branch.spawn?.agentId;
			if (agentId !== undefined) {
				try {
					await host.agents.kill(agentId);
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					return {
						content: `CANCEL_FAILED: could not kill ${agentId}: ${message}`,
						isError: true,
						details: { code: "CANCEL_FAILED", branchId: branch.id },
					};
				}
			}
			const now = host.now();
			const attempt: Attempt = {
				at: now,
				angle: branch.angle,
				outcome: "canceled",
				summary: reason,
				facts: [],
				evidence: [],
				candidateIntents: [],
				...(branch.spawn?.model === undefined ? {} : { model: branch.spawn.model }),
				...((branch.spawn?.tier ?? branch.tier) === undefined
					? {}
					: { tier: (branch.spawn?.tier ?? branch.tier) as Tier }),
				...(branch.spawn?.usage !== undefined && !hasAttemptUsage(branch)
					? { usage: branch.spawn.usage }
					: {}),
			};
			const canceled: Branch = {
				...branch,
				status: "canceled",
				updatedAt: now,
				leaseUntil: 0,
				attempts: [...branch.attempts, attempt],
				disposition: reason,
				cancelReason: reason,
			};
			delete canceled.claim;
			const intent =
				branch.intentId === undefined ? undefined : state.intents[branch.intentId];
			const nextIntent =
				intent === undefined || intent.status === "resolved"
					? undefined
					: { ...intent, status: "resolved" as const, updatedAt: now };
			campaign.append({
				type: "cancel",
				branch: canceled,
				cancel: { at: now, reason, ...(agentId === undefined ? {} : { agentId }) },
				...(nextIntent === undefined ? {} : { intent: nextIntent }),
			});
			return text(`Canceled ${branch.id}: ${reason}. ${coverageWords(campaign.state(), host)}`, {
				branch: canceled,
				attempt,
				...(nextIntent === undefined ? {} : { intent: nextIntent }),
			});
		},
		async attach(params, call) {
			return bindAgent(params, call, "attach");
		},
		async adopt(params, call) {
			return bindAgent(params, call, "adopt");
		},
		async correct(params, call) {
			requireDirector(call);
			const state = campaign.state();
			requireMode(state);
			const branch = branchFor(state, requiredText(params["id"], "id"));
			if (!isLive(branch)) {
				throw new AriadneError("TERMINAL_BRANCH", `Branch ${branch.id} is ${branch.status}; it cannot be corrected.`);
			}
			const blocker = requiredText(params["text"], "text");
			const agentId = branch.spawn?.agentId;
			if (agentId === undefined) {
				throw new AriadneError("NO_WORKER", `Branch ${branch.id} has no worker to correct.`);
			}
			const message = renderCorrectionMessage({
				branchId: branch.id,
				objective: branch.scope,
				boundary: branch.entryPoints.length === 0 ? branch.covers : branch.entryPoints.join(", "),
				drift: blocker,
			});
			const delivered = await host.sendToAgent(agentId, message);
			if (!delivered.ok) {
				return {
					content: `CORRECTION_FAILED: ${delivered.message}`,
					isError: true,
					details: { code: "CORRECTION_FAILED", branchId: branch.id },
				};
			}
			const now = host.now();
			campaign.append({
				type: "note",
				note: {
					at: now,
					kind: "correction",
					text: `Correction for ${branch.id}: ${blocker}`,
					author: "director",
				},
			});
			const claim = renewedBranchClaim(
				branch,
				host,
				campaign.config(),
				now,
				branch.claim?.ownerAgentId,
			);
			const nextBranch: Branch = {
				...branch,
				updatedAt: now,
				leaseUntil: claim.expiresAt,
				claim,
			};
			campaign.append({ type: "claim", branch: nextBranch, claim });
			return text(`Corrected ${branch.id} on ${agentId}.`, { branch: nextBranch, message });
		},
		async resume(params, call) {
			requireDirector(call);
			const state = campaign.state();
			requireMode(state);
			const branch = branchFor(state, requiredText(params["id"], "id"));
			const checkpoint = branch.checkpoint;
			if (checkpoint === undefined) {
				throw new AriadneError("NO_CHECKPOINT", `Branch ${branch.id} has no checkpoint to resume from.`);
			}
			if (!isLive(branch)) {
				throw new AriadneError("TERMINAL_BRANCH", `Branch ${branch.id} is ${branch.status}; resume needs a live Branch.`);
			}
			if (branch.intentId === undefined) {
				throw new AriadneError("NO_INTENT", `Branch ${branch.id} has no Intent to continue.`);
			}
			const intent = intentFor(state, branch.intentId);
			if (intent.status === "retired") {
				throw new AriadneError("INTENT_RETIRED", `Intent ${intent.id} is retired; open a new Intent.`);
			}
			const newId = optionalText(params["newId"], "newId") ?? host.newId();
			if (!BRANCH_ID.test(newId)) throw new AriadneError("BRANCH_ID_INVALID", `Invalid branch id: ${newId}`);
			assertBranchIdentity(state, host, newId);
			const checkpointPath = optionalText(params["checkpointPath"], "checkpointPath");
			const reason = optionalText(params["reason"], "reason") ?? "resumed from checkpoint";
			const now = host.now();
			const checkpointEvidence: Evidence[] = [
				...checkpoint.evidence,
				...(checkpointPath === undefined ? [] : [{ kind: "path" as const, value: checkpointPath }]),
			];
			const closeAttempt: Attempt = {
				at: now,
				angle: branch.angle,
				outcome: "canceled",
				summary: reason,
				facts: checkpoint.facts,
				evidence: checkpointEvidence,
				candidateIntents: [],
			};
			const closed: Branch = {
				...branch,
				status: "canceled",
				updatedAt: now,
				leaseUntil: 0,
				attempts: [...branch.attempts, closeAttempt],
				evidence: [...branch.evidence, ...checkpointEvidence],
				disposition: reason,
				cancelReason: reason,
			};
			delete closed.claim;
			const agentId = branch.spawn?.agentId;
			campaign.append({
				type: "cancel",
				branch: closed,
				cancel: { at: now, reason, ...(agentId === undefined ? {} : { agentId }) },
			});
			const claim = freshClaim(host, campaign.config(), now);
			const newBranch: Branch = {
				id: newId,
				role: branch.role,
				scope: branch.scope,
				entryPoints: branch.entryPoints,
				covers: branch.covers,
				angle: branch.angle,
				...(branch.tier === undefined ? {} : { tier: branch.tier }),
				contractRev: state.contract?.rev ?? 1,
				...(branch.isolation === undefined ? {} : { isolation: branch.isolation }),
				parentId: branch.id,
				status: "open",
				createdAt: now,
				updatedAt: now,
				leaseUntil: claim.expiresAt,
				attempts: [],
				evidence: [],
				verified: false,
				intentId: intent.id,
				claim,
				...(branch.effortMs === undefined ? {} : { effortMs: branch.effortMs }),
				...(branch.checkpointEveryMs === undefined
					? {}
					: { checkpointEveryMs: branch.checkpointEveryMs }),
			};
			const nextIntent: Intent = {
				...intent,
				status: "claimed",
				updatedAt: now,
				branchId: newId,
			};
			campaign.append({
				type: "resume",
				intent: nextIntent,
				branch: newBranch,
				resume: {
					at: now,
					intentId: intent.id,
					fromBranchId: branch.id,
					toBranchId: newId,
					...(checkpointPath === undefined ? {} : { checkpointPath }),
				},
			});
			const key = branch.covers === "" ? undefined : keyFor(state, branch.covers);
			const prior = [
				...branchList(state).filter(
					item => item.covers === branch.covers && !isLive(item) && item.id !== branch.id,
				),
				closed,
			].slice(-3);
			const isolation = newBranch.isolation;
			const brief = renderBrief({
				campaignId: state.campaignId,
				contract: requireContract(state),
				...(key === undefined ? {} : { key }),
				branch: newBranch,
				priorBranches: prior,
				hints: state.hints,
				artifactRoot: campaign.config().artifactRoot,
				...(isolation === undefined ? {} : { isolationPreset: isolation }),
				...(checkpointPath === undefined ? {} : { checkpointPath, checkpoint }),
				...(campaign.config().lessons
					? { lessonsPath: lessonsPathFor(campaign.config().artifactRoot) }
					: {}),
				...(campaign.config().briefMaxTokens === undefined
					? {}
					: { briefMaxTokens: campaign.config().briefMaxTokens }),
				countTokens: text => host.countTokens(text),
			});
			const worker = newBranch.tier === "fast" ? "sonic" : "task";
			const schemaJson = JSON.stringify(REPORT_OUTPUT_SCHEMA);
			const isolationCall = isolation === undefined ? "" : ", isolated: true";
			return text(
				`Resumed ${branch.id} as ${newId} from its checkpoint.\n\n${brief}\n\n# Task call\nNext: task({ name: "${newId}", agent: "${worker}", solutionSpace: ${JSON.stringify(newBranch.scope)}, task: <the brief>, outputSchema: ${schemaJson}${isolationCall} })`,
				{
					branch: newBranch,
					previous: closed,
					intent: nextIntent,
					brief,
					next: {
						name: newId,
						agent: worker,
						solutionSpace: newBranch.scope,
						outputSchema: REPORT_OUTPUT_SCHEMA,
						...(isolation === undefined ? {} : { isolated: true }),
					},
				},
			);
		},
		async seal(params, call) {
			requireDirector(call);
			return runSeal(host, campaign, params);
		},
	};

	const definitions: Record<AriadneToolName, { parameters: unknown }> = {
		contract: {
			parameters: schema.object({
				goal: schema.string(),
				covers: schema.array(
					schema.object({
						id: schema.string(),
						description: schema.string(),
						required: schema.boolean(),
						evidenceHint: schema.optional(schema.string()),
						minAttempts: schema.optional(schema.number()),
					}),
				),
				constraints: schema.optional(schema.array(schema.string())),
				budget: schema.optional(
					schema.object({
						maxBranches: schema.optional(schema.number()),
						maxAttemptsPerKey: schema.optional(schema.number()),
						maxWallClockMs: schema.optional(schema.number()),
					}),
				),
				revise: schema.optional(schema.boolean()),
				reason: schema.optional(schema.string()),
			}),
		},
		add_intents: {
			parameters: schema.object({
				intents: schema.optional(
					schema.array(
						schema.object({
							scope: schema.string(),
							key: schema.optional(schema.string()),
							provenance: schema.describe(schema.optional(schema.string()), "fact | hint | director"),
							parentId: schema.optional(schema.string()),
							angle: schema.optional(schema.string()),
							status: schema.describe(schema.optional(schema.string()), "open | waiting"),
							reason: schema.optional(schema.string()),
							revisit: schema.optional(schema.string()),
							observationId: schema.optional(schema.string()),
							suggestionId: schema.optional(schema.string()),
						}),
					),
				),
				retireIntents: schema.optional(
					schema.array(schema.object({ id: schema.string(), reason: schema.string() })),
				),
				retireObservations: schema.optional(
					schema.array(schema.object({ id: schema.string(), reason: schema.string() })),
				),
				duplicateSuggestions: schema.optional(
					schema.array(schema.object({ id: schema.string() })),
				),
				ignoreSuggestions: schema.optional(
					schema.array(schema.object({ id: schema.string(), reason: schema.string() })),
				),
			}),
		},
		open_attempt: {
			parameters: schema.object({
				id: schema.string(),
				intentId: schema.optional(schema.string()),
				role: schema.describe(schema.string(), "recon | explore | verify | report | custom"),
				scope: schema.optional(schema.string()),
				entryPoints: schema.optional(schema.array(schema.string())),
				covers: schema.optional(schema.string()),
				angle: schema.optional(schema.string()),
				tier: schema.describe(schema.optional(schema.string()), "fast | good"),
				parentId: schema.optional(schema.string()),
				effortMs: schema.optional(schema.number()),
				checkpointEveryMs: schema.optional(schema.number()),
			}),
		},
		open_branch: {
			parameters: schema.object({
				id: schema.string(),
				role: schema.describe(schema.string(), "recon | explore | verify | report | custom"),
				scope: schema.string(),
				entryPoints: schema.optional(schema.array(schema.string())),
				covers: schema.string(),
				angle: schema.string(),
				tier: schema.describe(schema.optional(schema.string()), "fast | good"),
				parentId: schema.optional(schema.string()),
				effortMs: schema.optional(schema.number()),
				checkpointEveryMs: schema.optional(schema.number()),
			}),
		},
		open_wave: {
			parameters: schema.object({
				branches: schema.array(
					schema.object({
						id: schema.string(),
						role: schema.describe(schema.string(), "recon | explore | verify | report | custom"),
						scope: schema.string(),
						entryPoints: schema.optional(schema.array(schema.string())),
						covers: schema.string(),
						angle: schema.string(),
						tier: schema.describe(schema.optional(schema.string()), "fast | good"),
						parentId: schema.optional(schema.string()),
					}),
				),
			}),
		},
		report: {
			parameters: schema.object({
				id: schema.string(),
				outcome: schema.describe(
					schema.optional(schema.string()),
					"progress | covered | refuted | blocked | exhausted | paused; omitted when acceptDraft is true",
				),
				summary: schema.optional(schema.string()),
				acceptDraft: schema.optional(schema.boolean()),
				facts: schema.optional(
					schema.array(
						schema.object({
							text: schema.string(),
							evidence: schema.optional(schema.array(schema.string())),
						}),
					),
				),
				evidence: schema.optional(schema.array(schema.string())),
				candidateIntents: schema.optional(schema.array(schema.string())),
				review: schema.describe(schema.optional(schema.string()), "thin | solid"),
				nextAngle: schema.optional(schema.string()),
				stage: schema.describe(schema.optional(schema.string()), "checkpoint stage label"),
				nextStep: schema.optional(schema.string()),
				claimToken: schema.optional(schema.string()),
			}),
		},
		verify: {
			parameters: schema.object({
				id: schema.string(),
				evidence: schema.optional(schema.array(schema.string())),
			}),
		},
		hint: { parameters: schema.object({ text: schema.string() }) },
		board: {
			parameters: schema.object({
				detail: schema.describe(schema.optional(schema.string()), "compact | full"),
			}),
		},
		retro: { parameters: schema.object({}) },
		attach: {
			parameters: schema.object({ id: schema.string(), agentId: schema.string() }),
		},
		adopt: {
			parameters: schema.object({ id: schema.string(), agentId: schema.string() }),
		},
		cancel: {
			parameters: schema.object({ id: schema.string(), reason: schema.string() }),
		},
		correct: {
			parameters: schema.object({ id: schema.string(), text: schema.string() }),
		},
		resume: {
			parameters: schema.object({
				id: schema.string(),
				newId: schema.optional(schema.string()),
				checkpointPath: schema.optional(schema.string()),
				reason: schema.optional(schema.string()),
			}),
		},
		seal: {
			parameters: schema.object({ summary: schema.optional(schema.string()) }),
		},
		suggest: {
			parameters: schema.object({
				id: schema.string(),
				scope: schema.string(),
				angle: schema.string(),
				evidence: schema.optional(schema.array(schema.string())),
			}),
		},
	};

	const names = Object.keys(definitions) as AriadneToolName[];
	for (const name of names) {
		host.registerTool({
			name,
			description: TOOL_DESCRIPTIONS[name],
			parameters: definitions[name].parameters,
			defaultInactive: name === "suggest" ? false : true,
			approval: "read",
			execute: (params, call) => executeHandler(handlers[name], params, call),
		});
	}

	return {
		names,
		execute(name, params, call) {
			return executeHandler(handlers[name], params, call);
		},
	};
}

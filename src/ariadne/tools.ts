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
import { evaluateSeal } from "./gate";
import type { AriadneHost, ToolCallContext, ToolResult } from "./host";
import { appendLesson, lessonsPathFor } from "./lessons";
import { repeatedModelWarnings } from "./models";
import { reclaimStale } from "./reclaim";
import { rehashEvidence } from "./rehash";
import {
	AriadneError,
	effectiveBudget,
	hasLiveBranch,
	hasUnverifiedCover,
	hasVerifiedCover,
	isLive,
	validateContract,
	type Attempt,
	type AttemptOutcome,
	type AriadneState,
	type Branch,
	type BranchRole,
	type Budget,
	type ContractDraft,
	type CoverageKey,
	type Evidence,
	type Fact,
	type ReviewVerdict,
	type SealReceipt,
} from "./ledger";
import type { AgentLiveness } from "./types";
import { campaignUsage, formatUsage, formatUsageTotal, hasAttemptUsage } from "./usage";

export type AriadneToolName =
	| "contract"
	| "open_branch"
	| "open_wave"
	| "report"
	| "verify"
	| "hint"
	| "board"
	| "retro"
	| "seal";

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
		if (line.startsWith("path:")) {
			const path = line.slice("path:".length).trim();
			if (path === "") throw new AriadneError("INVALID_EVIDENCE", `${field}[${index}] has an empty path.`);
			return { kind: "path", value: path };
		}
		if (line.startsWith("cmd:") || line.startsWith("command:")) {
			const command = line.slice(line.indexOf(":") + 1).trim();
			if (command === "") throw new AriadneError("INVALID_EVIDENCE", `${field}[${index}] has an empty command.`);
			return { kind: "command", value: command };
		}
		throw new AriadneError("INVALID_EVIDENCE", `${field}[${index}] must start with path: or cmd:.`);
	});
}

function parseFacts(value: unknown, reportEvidence: readonly Evidence[]): Fact[] {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value)) throw new AriadneError("INVALID_INPUT", "facts must be an array.");
	return value.map((item, index) => {
		if (typeof item === "string") {
			const factText = requiredText(item, `facts[${index}]`);
			if (reportEvidence.length === 0) {
				throw new AriadneError("FACT_EVIDENCE", `facts[${index}] needs evidence in the same report.`);
			}
			return { text: factText, evidence: [...reportEvidence] };
		}
		const fact = record(item, `facts[${index}]`);
		const factText = requiredText(fact["text"], `facts[${index}].text`);
		const own = parseEvidence(fact["evidence"], `facts[${index}].evidence`);
		const evidence = own.length > 0 ? own : [...reportEvidence];
		if (evidence.length === 0) {
			throw new AriadneError("FACT_EVIDENCE", `facts[${index}] needs at least one evidence line.`);
		}
		return { text: factText, evidence };
	});
}

function parseCandidates(value: unknown, cap: number | undefined): string[] {
	const items = stringList(value, "candidateIntents");
	return cap === undefined ? items : items.slice(0, cap);
}

function leaseUntil(config: AriadneConfig, now: number): number {
	return config.staleAfterMs === undefined ? 0 : now + config.staleAfterMs;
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
	return branchList(state).some(branch => isLive(branch) && branchLiveness(branch, agents) === "active");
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

function assertBranchSlot(state: AriadneState, host: AriadneHost, id: string, covers: string): CoverageKey {
	const existing = Object.values(state.branches).find(
		branch => branch.id.toLowerCase() === id.toLowerCase(),
	);
	if (existing !== undefined) throw new AriadneError("DUPLICATE_BRANCH", `Branch ${id} already exists.`);
	const agent = host.agents
		.list()
		.find(item => item.id.toLowerCase() === id.toLowerCase() || item.name.toLowerCase() === id.toLowerCase());
	if (agent !== undefined) throw new AriadneError("AGENT_EXISTS", `Agent ${id} already exists.`);
	const key = keyFor(state, covers);
	if (state.retiredKeys.includes(covers)) throw new AriadneError("KEY_RETIRED", `Key ${covers} is retired.`);
	if (hasVerifiedCover(state, covers)) throw new AriadneError("KEY_COVERED", `Key ${covers} has a verified cover.`);
	if (hasLiveBranch(state, covers)) throw new AriadneError("LIVE_OWNER", `Key ${covers} already has a live branch.`);
	if (hasUnverifiedCover(state, covers)) {
		throw new AriadneError("UNVERIFIED_COVER", `Key ${covers} has an unverified cover; verify or downgrade it first.`);
	}
	return key;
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
	return `Coverage ${coverage.counts.covered}/${coverage.counts.required} covered · ${coverage.counts.activeBranches} active`;
}

function requireContract(state: AriadneState): NonNullable<AriadneState["contract"]> {
	if (state.contract === undefined) throw new AriadneError("NO_CONTRACT", "Set a contract first.");
	return state.contract;
}

function effectiveLimit(
	state: AriadneState,
	config: AriadneConfig,
): { maxBranches: number | undefined; maxAttemptsPerKey: number | undefined } {
	const budget = effectiveBudget(state, config);
	return { maxBranches: budget.maxBranches, maxAttemptsPerKey: budget.maxAttemptsPerKey };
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
		return `- ${branch.id} ${branch.status}${stale} key=${branch.covers} angle=${branch.angle}${branch.wave === undefined ? "" : ` wave=${branch.wave}`}${isolation} live=${liveness}${parent}${spawn}${draft}${disposition}`;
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

function renderAttention(state: AriadneState, host: AriadneHost): string[] {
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
	}
	const activeCap = host.getConfig().maxActiveBranches;
	const activeCount = branchList(state).filter(isLive).length;
	if (activeCap !== undefined && activeCount > activeCap) {
		notes.push(`ACTIVE_BRANCH_LIMIT ${activeCount} > ${activeCap}`);
	}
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

function renderBoard(state: AriadneState, host: AriadneHost, detail: "compact" | "full"): string {
	const coverage = projectCoverage(state, host.agents.list());
	const lines: string[] = [];
	if (state.contract === undefined) {
		lines.push(EMPTY_STATUS, EMPTY_COVERAGE);
	} else {
		lines.push(`Ariadne · ${state.campaignId}`);
		lines.push(`Goal: ${state.contract.goal}`);
		lines.push(`Contract rev ${state.contract.rev} · ${coverage.counts.covered}/${coverage.counts.required} covered · ${coverage.counts.activeBranches} active`);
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
		const attention = [...new Set(renderAttention(state, host))];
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
		await writeArtifactAtomically(host, path, content ?? renderBoard(state, host, "full"));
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
		async open_branch(params, call) {
			requireDirector(call);
			const state = campaign.state();
			requireMode(state);
			requireContract(state);
			const id = requiredText(params["id"], "id");
			if (!BRANCH_ID.test(id)) throw new AriadneError("BRANCH_ID_INVALID", `Invalid branch id: ${id}`);
			const covers = requiredText(params["covers"], "covers");
			const key = assertBranchSlot(state, host, id, covers);
			const { maxBranches } = effectiveLimit(state, campaign.config());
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
			const requestedTier = optionalText(params["tier"], "tier") as Tier | undefined;
			const tier = requestedTier ?? campaign.config().defaultTier;
			if (tier !== undefined && TIERS[tier] !== true) throw new AriadneError("TIER_INVALID", `Invalid tier: ${tier}`);
			const parentId = optionalText(params["parentId"], "parentId");
			if (parentId !== undefined && state.branches[parentId] === undefined) {
				throw new AriadneError("UNKNOWN_PARENT", `Parent branch ${parentId} does not exist.`);
			}
			const now = host.now();
			const isolation = campaign.config().isolationPreset;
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
				leaseUntil: leaseUntil(campaign.config(), now),
				attempts: [],
				evidence: [],
				verified: false,
			};
			campaign.append({ type: "open", branch });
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
			const idsByKey = new Map<string, string>();
			const idsByAngle = new Map<string, string>();
			for (const spec of specs) {
				const lower = spec.id.toLowerCase();
				if (byLowerId.has(lower)) {
					throw new AriadneError("DUPLICATE_BRANCH", `Branch ${spec.id} appears twice in the wave.`);
				}
				byLowerId.set(lower, spec);
				if (idsByKey.has(spec.covers)) {
					throw new AriadneError(
						"DUPLICATE_KEY",
						`Coverage key ${spec.covers} appears twice in the wave.`,
					);
				}
				idsByKey.set(spec.covers, spec.id);
				const angle = spec.angle.trim().toLowerCase();
				if (idsByAngle.has(angle)) {
					throw new AriadneError("DUPLICATE_ANGLE", `Angle ${spec.angle} appears twice in the wave.`);
				}
				idsByAngle.set(angle, spec.id);
			}
			const { maxBranches } = effectiveLimit(state, campaign.config());
			if (maxBranches !== undefined && Object.keys(state.branches).length + specs.length > maxBranches) {
				throw new AriadneError(
					"BUDGET_BRANCHES",
					`Branch budget ${maxBranches} would be exceeded by a wave of ${specs.length}.`,
				);
			}
			const keys = new Map<string, CoverageKey>();
			for (const spec of specs) {
				keys.set(spec.id, assertBranchSlot(state, host, spec.id, spec.covers));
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
			const branches: Branch[] = specs.map(spec => ({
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
				leaseUntil: leaseUntil(campaign.config(), now),
				attempts: [],
				evidence: [],
				verified: false,
			}));
			for (const branch of branches) campaign.append({ type: "open", branch });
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
			const evidence =
				acceptedDraft === undefined
					? parseEvidence(params["evidence"], "evidence")
					: parseEvidence(acceptedDraft.evidence, "draft.evidence");
			const facts =
				acceptedDraft === undefined
					? parseFacts(params["facts"], evidence)
					: parseFacts(acceptedDraft.facts, evidence);
			if (outcome === "covered" && !evidence.some(item => item.kind === "path")) {
				throw new AriadneError("COVER_NEEDS_PATH", "A covered outcome needs at least one path: evidence line.");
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
				return (
					attempt.outcome === outcome &&
					attempt.summary === summary &&
					attempt.angle === branch.angle &&
					attempt.review === review &&
					attempt.nextAngle === nextAngle &&
					sameEvidence &&
					JSON.stringify(attempt.facts) === JSON.stringify(facts) &&
					JSON.stringify(attempt.candidateIntents) === JSON.stringify(candidateIntents)
				);
			});
			if (duplicate) {
				throw new AriadneError("DUPLICATE_DELIVERY", `An identical result is already recorded for ${branch.id}.`);
			}
			const { maxAttemptsPerKey } = effectiveLimit(state, campaign.config());
			const keyAttempts = attemptsForKey(state, branch.covers);
			if (maxAttemptsPerKey !== undefined && keyAttempts.length >= maxAttemptsPerKey) {
				throw new AriadneError("BUDGET_ATTEMPTS", `Attempt budget ${maxAttemptsPerKey} reached for ${branch.covers}.`);
			}
			const now = host.now();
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
			const status = outcome === "progress" ? "active" : outcome;
			const remainingBranch: Branch = { ...branch };
			if (acceptedDraft !== undefined) delete remainingBranch.draft;
			const nextBranch: Branch = {
				...remainingBranch,
				status,
				updatedAt: now,
				leaseUntil: terminal ? 0 : leaseUntil(campaign.config(), now),
				attempts: [...branch.attempts, attempt],
				evidence: [...branch.evidence, ...evidence],
				...(terminal ? { disposition: summary } : {}),
				...(outcome === "paused" ? { pausedReason: summary } : {}),
			};
			campaign.append({ type: "attempt", branch: nextBranch });
			return text(
				`Reported ${outcome} for ${branch.id} (${branch.covers}). ${coverageWords(campaign.state(), host)}`,
				{ branch: nextBranch, attempt },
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
			const covering = [...branch.attempts].reverse().find(attempt => attempt.outcome === "covered");
			if (covering === undefined) throw new AriadneError("NOT_COVERED", `Branch ${branch.id} has no covering attempt.`);
			const explicit = parseEvidence(params["evidence"], "evidence");
			const all = [...covering.evidence, ...explicit];
			const unique = [...new Map(all.map(item => [`${item.kind}:${item.value}`, item])).values()];
			const maxBytes = campaign.config().evidenceMaxBytes;
			const resolved: Evidence[] = [];
			let hasFile = false;
			let missing = false;
			for (const item of unique) {
				if (item.kind === "command") {
					resolved.push(item);
					continue;
				}
				const stat = host.fs.stat(item.value);
				if (!stat.exists) {
					missing = true;
					resolved.push({ ...item, note: "missing" });
					continue;
				}
				if (!stat.isFile) {
					resolved.push({ ...item, note: "directory" });
					continue;
				}
				if (maxBytes !== undefined && stat.size > maxBytes) {
					const message = `${item.value} is ${stat.size} bytes; the cap is ${maxBytes}.`;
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
				const sha256 = await host.fs.hash(item.value);
				hasFile = true;
				resolved.push({ ...item, sha256 });
			}
			const verified = hasFile && !missing;
			if (!verified) {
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
			campaign.append({ type: "verify", branch: nextBranch });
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
					? compact(host, renderBoard(state, host, detail), campaign.config().boardCompactTokens)
					: renderBoard(state, host, detail);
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
				hints: state.hints,
				steers: state.steers,
				candidateRanking: rankCandidates(branchList(state)),
				untrackedAgents: untrackedAgents(state, host.agents.list()),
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
		seal: {
			parameters: schema.object({ summary: schema.optional(schema.string()) }),
		},
	};

	const names = Object.keys(definitions) as AriadneToolName[];
	for (const name of names) {
		host.registerTool({
			name,
			description: TOOL_DESCRIPTIONS[name],
			parameters: definitions[name].parameters,
			defaultInactive: true,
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

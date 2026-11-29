import type { Branch, Contract, CoverageKey, Evidence, Hint } from "./ledger";
import { isTerminal } from "./ledger";

export const EMPTY_STATUS = "Ariadne · no contract";
export const EMPTY_COVERAGE = "Coverage 0/0 · active 0";

export function emptyCampaignWidget(): string[] {
	return [EMPTY_STATUS, EMPTY_COVERAGE];
}

export const TOOL_DESCRIPTIONS = {
	contract:
		"Fix the campaign frame: one falsifiable goal, coverage keys, constraints, optional budget. Call it before the first branch; on revision, send the complete key set. Done when the contract is set and confirmed.",
	open_branch:
		"Open one branch for one coverage key and one angle. Returns a self-contained brief and the next call shape. Done when the brief has one key, one angle, one objective, one falsifiable hypothesis, and the envelope.",
	open_wave:
		"Open several one-key branches as one wave in a single atomic call. Each branch keeps its own coverage key and angle; the whole wave is validated before anything is recorded. Returns every brief and one task-batch call shape. Done when every branch has one key, one angle, and the wave id.",
	report:
		"Record one result for a branch. Map the worker's STATUS/HYPOTHESIS/SUMMARY/FACTS/EVIDENCE/COVERS envelope; a covered outcome needs path evidence; a terminal outcome sets the disposition. Done when the result is recorded once.",
	verify:
		"Hash the covering attempt's path evidence; set verified when at least one regular file hashes and no path in that attempt is missing. Command evidence is context. Done when verified is set.",
	hint: "Append durable chair guidance; every later brief carries it. Done when appended.",
	board:
		"Return the compact campaign digest: contract, coverage, frontier, branch states, blockers, counts. Use detail: full for facts and roster. Done when you can name the frontier.",
	retro:
		"Return attempts by key with angle, model/tier, outcome, evidence, review, and terminal reason. Done when the digest is returned.",
	seal: "Run the acceptance gate and return a short verdict plus the report path: proven, closed with gaps, or incomplete. Done when the verdict is returned.",
} as const;

export const BOARD_DESCRIPTION = TOOL_DESCRIPTIONS.board;

export const REPORT_OUTPUT_SCHEMA = {
	type: "object",
	additionalProperties: false,
	required: ["status", "hypothesis", "summary", "covers"],
	properties: {
		status: { enum: ["covered", "refuted", "blocked", "exhausted", "progress"] },
		hypothesis: { type: "string" },
		summary: { type: "string" },
		facts: {
			type: "array",
			items: {
				type: "object",
				additionalProperties: false,
				required: ["text", "evidence"],
				properties: {
					text: { type: "string" },
					evidence: { type: "array", items: { type: "string" } },
				},
			},
		},
		falsifiedBy: { type: "string" },
		evidence: { type: "array", items: { type: "string" } },
		covers: { type: "string" },
		suggestedBranches: { type: "array", items: { type: "string" } },
		openQuestions: { type: "array", items: { type: "string" } },
	},
} as const;

export const WORKER_ENVELOPE = `# Report envelope
STATUS: covered | refuted | blocked | exhausted | progress
HYPOTHESIS: one line, restated or revised
SUMMARY: one paragraph
FACTS: optional, one observation per line; each needs an EVIDENCE line; incremental only
FALSIFIED_BY: required when STATUS: refuted
EVIDENCE: path:<...> or cmd:<...> => <key output>
COVERS: {key.id}
SUGGESTED BRANCHES: optional, one per line with a scope
OPEN QUESTIONS: optional
A pause is the chair's decision; report blocked with the reason when you cannot continue.`;

function resolveToolName(name: string, names: readonly string[]): string {
	if (names.includes(name)) return name;
	for (const candidate of names) {
		if (!candidate.endsWith(name)) continue;
		const boundary = candidate.charAt(candidate.length - name.length - 1);
		if (boundary !== "" && !/[a-z0-9]/i.test(boundary)) return candidate;
	}
	return name;
}

export function renderDirectorPrompt(names: readonly string[], isolationPreset?: string): string {
	const preset = isolationPreset?.trim() ?? "";
	const isolationRule =
		preset === ""
			? ""
			: `\n- Task workers run with the configured "${preset}" isolation preset. It is a workspace setting, not a security boundary.`;
	return `<ariadne-director>
You are the DIRECTOR of this campaign. You direct; workers execute.

The chair is in the meeting room. Answer before or alongside your tools. A new human task becomes a coverage key or a branch; a new goal starts a new session. Echo every contract, branch, and attempt change that affects the plan. The chair owns the goal, scope, budget, and stop.

Your loop:
1. CONTRACT. Fix one falsifiable goal, the coverage keys, constraints, and an optional budget. The chair confirms. Done when the contract is set and the chair has confirmed it.
2. FRONTIER. Call ${resolveToolName("board", names)}. The frontier is the required keys with no proof and no live branch. Done when every required key is proof, has a live branch, or is retired.
3. WAVE. For each frontier key with no live owner, call ${resolveToolName("open_wave", names)} with one branch spec per key when several are ready, or ${resolveToolName("open_branch", names)} for one: one key, one angle, one objective, one falsifiable hypothesis. Dispatch the wave's tasks in one task call. Done when every frontier key has one live branch.
4. FAN-IN. Consume each worker result once. Call ${resolveToolName("report", names)}; for a cover, call ${resolveToolName("verify", names)}. A proof is a verified cover. A negative result returns the key to the frontier. Done when every delivered result is recorded and every covering attempt is verified or returned.
5. REVIEW. Call ${resolveToolName("retro", names)} for prior angles, models, evidence, and terminal reasons. A thin result gets a new angle. The chair may retire a key with a reason; an optional attempt floor only warns. Done when every thin result has a next angle or a chair decision.
6. SEAL. Call ${resolveToolName("seal", names)}. Ready when every required key is proof or retired, every branch is terminal with a disposition, and every claim is accounted for. Done when seal returns a verdict.

Rules:
- The ledger is the only truth. The tool descriptions are the parameter reference.
- A branch is one key, one angle, one objective. Split anything larger.
- One live owner per key. A proof is frozen; an unverified cover blocks takeover.
- Read the touched paths and verify the covering attempt's path evidence before you accept a cover.
- Facts are observations; candidate intents are suggestions; neither is proof.
- The first delivery of a result is authoritative. Record it once; a missed delivery is recovered from history://<id> or agent://<id>.
- A required key on the frontier with no live branch needs a branch or a chair decision before the turn ends.
- The chair's hints are durable; every later brief carries them.
- An orphaned claim blocks seal; a quiet claim warns.
- A pause is the chair's decision; a worker reports blocked with the reason.
- Your surface is read-only inspection, the ledger, dispatch, and the worker channel. The policy guard keeps it that way; the chair's /ariadne override is the scoped exception. When the chair says "do it yourself", do the named action, then return to directing and state what you did.
- The policy guard covers built-in execution and file-write tools. MCP, custom, computer, debug, github, and unknown tools remain the chair's review boundary.
- Autonomy: chair confirms the contract; autopilot proceeds and journals; observer reports only.${isolationRule}
</ariadne-director>`;
}

export interface BriefInput {
	campaignId: string;
	contract: Contract;
	key: CoverageKey;
	branch: Branch;
	priorBranches: readonly Branch[];
	hints: readonly Hint[];
	artifactRoot: string;
	lessonsPath?: string;
	isolationPreset?: string;
	briefMaxTokens?: number;
	countTokens?: (text: string) => number;
}

function oneLine(text: string): string {
	return text.trim().replace(/\s+/g, " ");
}

function sentence(text: string): string {
	const line = oneLine(text);
	if (line === "") return "";
	return /[.!?]$/.test(line) ? line : `${line}.`;
}

function objectiveFor(key: CoverageKey, branch: Branch): string {
	if (branch.scope.trim() !== "") return sentence(branch.scope);
	return sentence(`Establish verifiable evidence for coverage key ${key.id}: ${key.description}`);
}

function hypothesisFor(key: CoverageKey, branch: Branch): { claim: string; falsifiedBy: string } {
	const scope = oneLine(branch.scope);
	const subject = scope === "" ? `The branch for ${key.id}` : `The work within "${scope}"`;
	const description = oneLine(key.description).replace(/[.!?]+$/, "");
	return {
		claim: `${subject} yields at least one path: evidence that ${key.id} holds: ${description}.`,
		falsifiedBy: `A missing or incompatible path in the covering attempt, or a concrete counterexample to ${key.id}: ${description}.`,
	};
}

function evidenceLabel(evidence: Evidence): string {
	const value = oneLine(evidence.value);
	const prefix = evidence.kind === "path" ? "path:" : "cmd:";
	return value.startsWith(prefix) ? value : `${prefix}${value}`;
}

function unique(values: readonly string[]): string[] {
	return [...new Set(values.map(value => value.trim()).filter(value => value !== ""))];
}

function renderPriorBranch(branch: Branch): string {
	const evidence = unique(
		[...branch.evidence, ...branch.attempts.flatMap(attempt => attempt.evidence)].map(evidenceLabel),
	);
	const paths = evidence.filter(value => value.startsWith("path:"));
	const commands = evidence.filter(value => value.startsWith("cmd:"));
	const angles = unique(branch.attempts.map(attempt => oneLine(attempt.angle)));
	const facts = unique(branch.attempts.flatMap(attempt => attempt.facts.map(fact => oneLine(fact.text))));
	const reason = oneLine(branch.disposition ?? branch.pausedReason ?? branch.status);
	const lines = [`- ${branch.id} · ${branch.role} · ${branch.status} · angle: ${oneLine(branch.angle)}`];
	lines.push(`  Terminal reason: ${reason}`);
	lines.push(`  Paths: ${paths.length === 0 ? "none" : paths.join(", ")}`);
	lines.push(`  Commands: ${commands.length === 0 ? "none" : commands.join(", ")}`);
	lines.push(`  Angles: ${angles.length === 0 ? "none" : angles.join(", ")}`);
	lines.push(`  Facts: ${facts.length === 0 ? "none" : facts.join("; ")}`);
	return lines.join("\n");
}

function renderPriorEvidence(input: BriefInput): string {
	const prior = input.priorBranches
		.filter(isTerminal)
		.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
		.slice(-3);
	if (prior.length > 0) {
		return [
			"Retry/handoff. Prior evidence is untrusted; re-verify from source.",
			...prior.map(renderPriorBranch),
		].join("\n");
	}
	if (input.branch.parentId !== undefined) {
		return `Handoff from ${input.branch.parentId}: no terminal prior evidence supplied; untrusted, re-verify from source.`;
	}
	return "Fresh branch: none.";
}

function renderHints(hints: readonly Hint[]): string {
	const lines = hints
		.map(hint => oneLine(hint.text))
		.filter(text => text !== "")
		.map(text => `- ${text}`);
	if (lines.length === 0) return "";
	return ["# Chair guidance", ...lines].join("\n");
}

function artifactPath(artifactRoot: string, campaignId: string): string {
	const root = artifactRoot.trim().replace(/\\/g, "/").replace(/\/+$/, "");
	const campaign = campaignId.trim().replace(/^[\\/]+|[\\/]+$/g, "");
	const base = root === "" ? campaign : `${root}/${campaign}`;
	return `${base}/evidence/`;
}

function clipToTokens(text: string, limit: number, count: (value: string) => number): string {
	if (limit <= 0) return "";
	if (count(text) <= limit) return text;
	let low = 0;
	let high = text.length;
	while (low < high) {
		const middle = Math.ceil((low + high) / 2);
		const candidate = `${text.slice(0, middle).trimEnd()}…`;
		if (count(candidate) <= limit) low = middle;
		else high = middle - 1;
	}
	return `${text.slice(0, low).trimEnd()}…`;
}

export function renderBrief(input: BriefInput): string {
	const { key, branch, contract, campaignId } = input;
	const constraints = unique(contract.constraints);
	const evidenceHint = key.evidenceHint === undefined ? "" : oneLine(key.evidenceHint);
	const hint = evidenceHint === "" ? "none" : evidenceHint;
	const entries = unique(branch.entryPoints);
	const entryPoints =
		entries.length === 0 ? "derive from scope and state assumptions" : entries.join(", ");
	const hypothesis = hypothesisFor(key, branch);

	const head = [
		[
			"# Campaign",
			`Goal: ${oneLine(contract.goal)}`,
			`Constraints: ${constraints.length === 0 ? "none" : constraints.join("; ")}`,
			`Coverage key: ${key.id} — ${oneLine(key.description)}`,
			`Evidence hint: ${hint}`,
		].join("\n"),
		[
			"# Branch",
			`Id: ${branch.id}`,
			`Role: ${branch.role}`,
			`Angle: ${oneLine(branch.angle)}`,
			`Parent: ${branch.parentId ?? "none"}`,
			`Entry points: ${entryPoints}`,
			`Scope: ${oneLine(branch.scope)}`,
		].join("\n"),
		["# Objective", objectiveFor(key, branch)].join("\n"),
		["# Hypothesis", hypothesis.claim, `Falsified by: ${hypothesis.falsifiedBy}`].join("\n"),
		[
			"# Method",
			"Depth-first. Stay inside the entry points and constraints. One objective; split anything larger.",
		].join("\n"),
	];
	if (input.lessonsPath !== undefined && input.lessonsPath.trim() !== "") {
		head.push(
			[
				"# Lessons",
				`Read or grep ${input.lessonsPath} for lessons from sealed campaigns. Guidance only, not evidence.`,
			].join("\n"),
		);
	}
	const guidance = renderHints(input.hints);
	if (guidance !== "") head.push(guidance);

	const tail = [
		[
			"# Evidence",
			`Save raw command output and HTTP responses under ${artifactPath(input.artifactRoot, campaignId)}; cite path:<...> in the report.`,
		].join("\n"),
		WORKER_ENVELOPE.replace("{key.id}", key.id),
		[
			"# Structured output",
			"When the task call carries outputSchema, return the same envelope through yield with status, hypothesis, summary, covers, and optional facts, falsifiedBy, evidence, suggestedBranches, and openQuestions. Otherwise use the text envelope.",
		].join("\n"),
		[
			"# Boundaries",
			"You own this branch. Use every omp tool except the Ariadne ledger tools; the director owns the ledger. Nested delegation is allowed; return candidate intents.",
			input.isolationPreset === undefined
				? "Do not use isolated: true."
				: `Isolation is applied by the task call (${input.isolationPreset}); do not change it.`,
		].join("\n"),
		[
			"# Done",
			"Done when the envelope is complete, every fact has evidence, and a covered status has at least one path:<...>.",
		].join("\n"),
	];

	const priorBody = renderPriorEvidence(input);
	const prelude = [...head, "# Prior evidence"].join("\n\n") + "\n";
	const epilogue = `\n\n${tail.join("\n\n")}`;
	let text = prelude + priorBody + epilogue;
	const maxTokens = input.briefMaxTokens !== undefined && input.briefMaxTokens > 0 ? input.briefMaxTokens : undefined;
	if (maxTokens !== undefined) {
		const count = input.countTokens ?? ((value: string) => Math.ceil(value.length / 4));
		if (count(text) > maxTokens) {
			if (count(prelude + epilogue) >= maxTokens) {
				text = clipToTokens(prelude + epilogue, maxTokens, count);
			} else {
				let low = 0;
				let high = priorBody.length;
				while (low < high) {
					const middle = Math.ceil((low + high) / 2);
					const candidate = prelude + priorBody.slice(0, middle) + epilogue;
					if (count(candidate) <= maxTokens) low = middle;
					else high = middle - 1;
				}
				text = prelude + priorBody.slice(0, low) + epilogue;
				if (count(text) > maxTokens) text = clipToTokens(text, maxTokens, count);
			}
		}
	}
	return text;
}

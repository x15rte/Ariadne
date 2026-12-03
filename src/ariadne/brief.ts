import type { Branch, Contract, CoverageKey, Evidence, Hint } from "./ledger";
import { isTerminal } from "./ledger";

export const EMPTY_STATUS = "Ariadne · no contract";
export const EMPTY_COVERAGE = "Coverage 0/0 · owned 0 · running 0";

export const TOOL_DESCRIPTIONS = {
	contract:
		"Fix the campaign frame: one falsifiable goal, coverage keys, constraints, optional budget. Call it before the first branch; on revision, send the complete key set. Additive revisions run beside live work; destructive ones need no live work. Done when the contract is set and either confirmed by the chair or journaled as auto-approved.",
	add_intents:
		"Promote observed items into Intents in one batch, retire Intents or observations with a reason, or declare a validated wait. Each Intent names a scope, an optional coverage key, an angle, and provenance. Never opens a Branch. Done when every observed item is promoted or retired.",
	open_attempt:
		"Claim one Intent and open its Branch in one call; without an intentId, create the Intent first. One live Branch per Intent, one Intent per angle. Returns the brief and the next call shape. Done when the Intent is claimed and the Branch is open.",
	open_branch:
		"Open one branch for one coverage key and one angle. It creates and claims an Intent, so several Intents may serve one key with distinct angles up to maxParallelPerKey. Returns a self-contained brief and the next call shape. Done when the brief has one key, one angle, one objective, one falsifiable hypothesis, and the envelope.",
	open_wave:
		"Open several one-angle branches as one wave in a single atomic call. Intents may share a coverage key with distinct angles up to maxParallelPerKey; the whole wave is validated before anything is recorded. Returns every brief and one task-batch call shape. Done when every branch has one Intent, one angle, and the wave id.",
	report:
		"Record one result for a branch. Map the worker's STATUS/HYPOTHESIS/SUMMARY/FACTS/EVIDENCE/COVERS envelope; a covered outcome needs path evidence; a terminal outcome sets the disposition and resolves its Intent; a recon result records observed items. A terminal outcome records even at a budget cap. Done when the result is recorded once.",
	verify:
		"Hash the covering attempt's path evidence; set verified when at least one regular file hashes and no path in that attempt is missing. Command evidence is context. Done when verified is set.",
	hint: "Append durable chair guidance; every later brief carries it. Done when appended.",
	board:
		"Return the compact campaign digest: contract, coverage, both frontiers, branch states, Intents, observed items, blockers, owned/running counts. Use detail: full for facts and roster. Done when you can name the frontier.",
	retro:
		"Return attempts by key with angle, model/tier, outcome, evidence, review, and terminal reason. Done when the digest is returned.",
	attach:
		"Bind a revived idle or parked agent to its live Branch, refresh the claim, and set it running. Refuses a different live owner. Done when the agent is back on the ledger.",
	adopt:
		"Bind an untracked agent to a live Branch, give it a fresh claim, and set it running. Done when the agent is on the ledger.",
	cancel:
		"Stop one live Branch atomically: kill the worker, record a canceled Attempt with the reason, release the claim, clear the lease, and resolve its Intent. A failed kill leaves the Branch live. Done when the Branch is terminal or the failure is returned.",
	correct:
		"Send one compact correction to a live Branch's worker inside its existing objective and boundary, and append a correction note. A different scope or angle becomes a new Intent. Done when the worker checkpoints or reports.",
	resume:
		"Close an interrupted Branch as canceled with its Checkpoint as evidence, then open a new Branch for the same Intent with a fresh claim and a brief that continues from the checkpoint. Done when the old Branch is terminal and the new Branch is open.",
	suggest:
		"Worker tool: record an advisory Intent suggestion for the director under the current Branch. It never writes an Intent, Branch, or Attempt. Send a scope, an angle, and optional evidence; the director promotes, marks duplicate, or ignores it. Done when the suggestion is recorded.",
	seal: "Run the seal and return a short verdict plus the report path: proven, closed with gaps, or incomplete. Done when the verdict is returned.",
} as const;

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
You are the DIRECTOR of this campaign. You direct; each worker executes one Branch.

The chair is in the meeting room. Answer before or alongside your tools. A new human task becomes a coverage key or an Intent; a new goal starts a new session. Echo every contract, Intent, Branch, and Attempt change that affects the Contract. The chair owns the goal, scope, budget, and stop.

Your loop:
1. CONTRACT. Call ${resolveToolName("contract", names)} to fix one falsifiable goal, the coverage keys, constraints, and the optional budget. In the default autopilot posture you set it directly and the ledger journals the skipped confirmation; in chair autonomy the chair confirms. Done when the contract is set and either journaled as auto-approved or confirmed, and every key names its acceptance property.
2. FRONTIER. Call ${resolveToolName("board", names)}. The frontier is the required keys with no verified cover and no live Intent, plus the open Intents with no live Branch. Done when every required key is verified, has a live Intent, or is waited or retired, and every open Intent is claimed, waited, or retired.
3. WAVE. Call ${resolveToolName("add_intents", names)} to promote observations, ${resolveToolName("open_attempt", names)} to claim one Intent and open its Branch in one call, and ${resolveToolName("open_wave", names)} or ${resolveToolName("open_branch", names)} for one-angle dispatch. Give each Branch one Intent and one distinct angle; keep each key within maxParallelPerKey. Dispatch the wave's tasks in one task call. Done when every open Intent has one live Branch, every key is within its cap, and no angle repeats.
4. FAN-IN. Consume each delivered result once: ${resolveToolName("report", names)} it, then ${resolveToolName("verify", names)} a covering Branch. Attach a revived agent with ${resolveToolName("attach", names)}; bind an untracked agent with ${resolveToolName("adopt", names)}. A checkpoint holds the claim and is progress, not an outcome. Done when every delivered result is recorded once, every covering Intent is verified or downgraded with a reason, and every revived agent is attached.
5. REVIEW. Call ${resolveToolName("retro", names)} for prior angles, models, evidence, and terminal reasons. Give a thin result a next Intent with a new angle or new evidence. A crosscheck conflict is a warning and a chair decision; record the decision. Done when every thin result has a next Intent or a chair decision, and every crosscheck conflict has a decision.
6. SEAL. Call ${resolveToolName("seal", names)}. Ready when every required key is verified or retired, no Intent is open, claimed, or waiting, every observed item has an Intent or a retirement, and every live Branch is terminal. Done when seal returns a verdict.

Rules:
- The ledger is the only truth. Tool descriptions are the parameter reference.
- One live Branch per Intent and one distinct angle per Branch. A drifting Branch stays on its brief through ${resolveToolName("correct", names)}; a different scope or angle becomes a new Intent.
- Stop a Branch with ${resolveToolName("cancel", names)}; continue an interrupted Branch with ${resolveToolName("resume", names)} from its checkpoint. Time is a review signal; the patrol never stops a worker.
- Add a coverage key additively with ${resolveToolName("contract", names)}; keep each key's meaning stable while work is live.
- Read the touched paths and verify the covering attempt's path evidence before you accept a cover.
- Facts are observations; candidate intents are suggestions; neither is proof.
- The first delivery of a result is authoritative. Record it once; recover a missed delivery from history://<id> or agent://<id>.
- Hints are durable; every later brief carries them. Add chair guidance with ${resolveToolName("hint", names)}.
- An orphaned claim blocks seal; a quiet claim warns.
- A pause is the chair's decision; a worker reports blocked with the reason.
- Your surface is read-only inspection, the ledger, dispatch, and the worker channel. The policy guard keeps it that way; the chair's /ariadne override is the scoped exception. When the chair says "do it yourself", do the named action, then return to directing and state what you did.
- The policy guard covers built-in execution and file-write tools. MCP, custom, computer, debug, github, and unknown tools remain the chair's review boundary.
- Autonomy: the default is autopilot, which sets and revises the contract and journals the skipped confirmation; chair confirms both creation and additive revisions, and a denial blocks; observer reports only.${isolationRule}
</ariadne-director>`;
}

export interface BriefInput {
	campaignId: string;
	contract: Contract;
	key?: CoverageKey;
	branch: Branch;
	priorBranches: readonly Branch[];
	hints: readonly Hint[];
	artifactRoot: string;
	lessonsPath?: string;
	isolationPreset?: string;
	briefMaxTokens?: number;
	countTokens?: (text: string) => number;
	/** Resume: continue from this checkpoint instead of replaying the old transcript. */
	checkpointPath?: string;
	checkpoint?: { stage: string; nextStep: string };
}

function oneLine(text: string): string {
	return text.trim().replace(/\s+/g, " ");
}

function sentence(text: string): string {
	const line = oneLine(text);
	if (line === "") return "";
	return /[.!?]$/.test(line) ? line : `${line}.`;
}

function objectiveFor(key: CoverageKey | undefined, branch: Branch): string {
	if (branch.scope.trim() !== "") return sentence(branch.scope);
	if (key === undefined) return sentence(`Explore ${branch.angle} under the campaign goal.`);
	return sentence(`Establish verifiable evidence for coverage key ${key.id}: ${key.description}`);
}

function hypothesisFor(key: CoverageKey | undefined, branch: Branch): { claim: string; falsifiedBy: string } {
	const scope = oneLine(branch.scope);
	const subject = scope === "" ? `The branch for ${key?.id ?? "this Intent"}` : `The work within "${scope}"`;
	if (key === undefined) {
		return {
			claim: `${subject} yields at least one evidenced fact or counterexample within the angle.`,
			falsifiedBy: "No path or command evidence, or a scope that the angle cannot bound.",
		};
	}
	const description = oneLine(key.description).replace(/[.!?]+$/, "");
	return {
		claim: `${subject} yields at least one path: evidence that ${key.id} holds: ${description}.`,
		falsifiedBy: `A missing or incompatible path in the covering attempt, or a concrete counterexample to ${key.id}: ${description}.`,
	};
}

function checkpointCadence(branch: Branch): string {
	const parts: string[] = [];
	if (branch.checkpointEveryMs !== undefined && branch.checkpointEveryMs > 0) {
		parts.push(`every ${branch.checkpointEveryMs}ms`);
	}
	if (branch.effortMs !== undefined && branch.effortMs > 0) {
		parts.push(`soft effort ${branch.effortMs}ms`);
	}
	return parts.join("; ");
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
	const evidenceHint = key?.evidenceHint === undefined ? "" : oneLine(key.evidenceHint);
	const hint = evidenceHint === "" ? "none" : evidenceHint;
	const entries = unique(branch.entryPoints);
	const entryPoints =
		entries.length === 0 ? "derive from scope and state assumptions" : entries.join(", ");
	const hypothesis = hypothesisFor(key, branch);
	const keyLine =
		key === undefined
			? "Coverage key: none (exploratory; this Intent cannot close a key by itself)"
			: `Coverage key: ${key.id} — ${oneLine(key.description)}`;

	const cadence = checkpointCadence(branch);
	const head = [
		[
			"# Campaign",
			`Goal: ${oneLine(contract.goal)}`,
			`Constraints: ${constraints.length === 0 ? "none" : constraints.join("; ")}`,
			keyLine,
			`Evidence hint: ${hint}`,
		].join("\n"),
		[
			"# Branch",
			`Id: ${branch.id}`,
			`Intent: ${branch.intentId ?? "none"}`,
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
	if (cadence !== "") {
		head.push(
			[
				"# Checkpoint",
				`Checkpoint cadence: ${cadence}. Call report with progress to checkpoint and renew the claim; the director never stops a Branch on time.`,
			].join("\n"),
		);
	}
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
	if (input.checkpointPath !== undefined && input.checkpointPath.trim() !== "") {
		const checkpoint = input.checkpoint;
		head.push(
			[
				"# Resume checkpoint",
				`Read ${input.checkpointPath} and continue from it; do not replay the old transcript.`,
				...(checkpoint === undefined ? [] : [`Stage: ${oneLine(checkpoint.stage)}`]),
				...(checkpoint === undefined ? [] : [`Next step: ${oneLine(checkpoint.nextStep)}`]),
				"The checkpoint is evidence, not proof; a covered result still needs verified path or manifest evidence.",
			].join("\n"),
		);
	}

	const tail = [
		[
			"# Evidence",
			`Save raw command output and HTTP responses under ${artifactPath(input.artifactRoot, campaignId)}; cite path:<...> in the report.`,
		].join("\n"),
		WORKER_ENVELOPE.replace("{key.id}", key?.id ?? "none"),
		[
			"# Structured output",
			"When the task call carries outputSchema, return the report envelope through yield; otherwise use the text envelope.",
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

export interface PatrolMessageInput {
	/** A compact, code-computed digest. Never the full board. */
	digest: string;
}

export interface CorrectionMessageInput {
	branchId: string;
	objective: string;
	boundary: string;
	drift: string;
}

export interface RecoveryMessageInput {
	keyId: string;
	priorAngles: readonly string[];
	candidateIntents: readonly string[];
	unpromotedObservations: readonly string[];
	closedHypotheses: readonly string[];
	openQuestions: readonly string[];
}

export interface SuggestionMessageInput {
	branchId: string;
	scope: string;
	angle: string;
	evidence: readonly string[];
}

function list(values: readonly string[], empty = "none"): string {
	if (values.length === 0) return empty;
	return values.map(value => `- ${value}`).join("\n");
}

/**
 * A patrol is a trigger, not a planning workflow. It carries the digest and
 * asks the director to act on exceptions; it never rewrites the campaign.
 */
export function renderPatrolMessage(input: PatrolMessageInput): string {
	return `<ariadne-patrol>
Patrol. The digest below is code-computed; read it before acting.

${input.digest}

Steps:
1. Read the digest. Name each exception: coverage frontier, Intent frontier, owned/running/stalled Branch, crosscheck, budget, recovery, chair attention.
2. Inspect an exception only when the digest lacks the detail; use board or retro for detail.
3. Act within the existing brief: correct a drifting Branch, ask for a checkpoint or partial result, open an Intent for a frontier gap, or record a reason.
4. Leave a productive Branch running; the patrol never stops a worker.

Done when every exception is acted on or explicitly left with a reason. The full frame belongs to the Contract, the Coverage frontier, and the Wave; this patrol reviews exceptions.
</ariadne-patrol>`;
}

/**
 * A correction redirects one Branch inside its existing objective and scope.
 * A different scope or angle becomes a new Intent, not a wider brief.
 */
export function renderCorrectionMessage(input: CorrectionMessageInput): string {
	return `<ariadne-correction>
Correction for Branch ${input.branchId}.

Objective: ${input.objective}
Boundary: ${input.boundary}
Drift: ${input.drift}

Stay inside the objective and boundary. A different scope or angle becomes a new Intent; this Branch keeps its brief.

Done when the worker checkpoints or reports a terminal result inside this brief.
</ariadne-correction>`;
}

/**
 * Recovery reviews prior paths for one empty required-key frontier. The
 * director opens a new Intent with new evidence, declares a validated wait,
 * or retires the key.
 */
export function renderRecoveryMessage(input: RecoveryMessageInput): string {
	return `<ariadne-recovery>
Recovery for coverage key ${input.keyId}. No verified cover and no open or claimed Intent.

Prior angles:
${list(input.priorAngles)}

Candidate intents:
${list(input.candidateIntents)}

Unpromoted observations:
${list(input.unpromotedObservations)}

Closed hypotheses:
${list(input.closedHypotheses)}

Open questions:
${list(input.openQuestions)}

Steps:
1. Read the prior paths. Find an omission or a new angle with new evidence.
2. Create an Intent with the new angle and evidence, declare a waiting Intent with a reason and revisit condition, or retire the key with a reason.
3. Give a repeated closed angle new evidence; otherwise leave it closed.

Done when the key has a live Intent, a validated wait, or a retirement with a reason.
</ariadne-recovery>`;
}

/**
 * A worker suggestion is advisory input. The director promotes, marks
 * duplicate, or ignores it; the worker never gains Contract authority.
 */
export function renderSuggestionMessage(input: SuggestionMessageInput): string {
	const evidence = list(input.evidence);
	return `<ariadne-suggestion>
Suggestion from Branch ${input.branchId}.

Scope: ${input.scope}
Angle: ${input.angle}
Evidence:
${evidence}

Steps:
1. Check the suggestion against open Intents and the current frontier.
2. Promote it with add_intents, mark it duplicate and send a Correction, or ignore it with a reason.
3. A duplicate keeps the worker on its original brief; a promoted suggestion becomes a new Intent with its own Branch.

Done when a decision is recorded. A duplicate sends a Correction.
</ariadne-suggestion>`;
}

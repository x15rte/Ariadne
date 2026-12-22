import { renderDirectorPrompt, type DirectorPromptInput } from "./brief";
import { renderUntrusted } from "./untrusted";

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

export interface CrosscheckMessageInput {
	branchId: string;
	siblingId: string;
	keyId: string;
}

export interface EffortWindowMessageInput {
	branchId: string;
	effortMs: number;
}

export interface ChairAttentionMessageInput {
	keyId: string;
	rounds: number;
}

export const ARIADNE_MODE_MESSAGE_TYPE = "ariadne.mode";
export type AriadneModeStatus = "on" | "off";
const ARIADNE_MODE_TAG = /<ariadne-mode status="(on|off)">/;

export function parseAriadneModeStatus(content: unknown): AriadneModeStatus | undefined {
	if (typeof content !== "string") return undefined;
	const status = ARIADNE_MODE_TAG.exec(content)?.[1];
	return status === "on" || status === "off" ? status : undefined;
}

function modeBlock(status: AriadneModeStatus, body: string): string {
	return `<ariadne-mode status="${status}">\n${body}\n</ariadne-mode>`;
}

export interface DirectorSystemPromptInput extends DirectorPromptInput {
	toolNames: readonly string[];
}

export function renderDirectorSystemPromptBlock(input: DirectorSystemPromptInput): string {
	const gate = [
		"<ariadne-director-gate>",
		"Ariadne mode follows the latest <ariadne-mode> message in the transcript.",
		'With status="on", run the Director protocol below.',
		'With status="off" or no mode message yet, use ordinary omp-agent target behavior.',
		"</ariadne-director-gate>",
	].join("\n");
	return `${gate}\n\n${renderDirectorPrompt(input.toolNames, input)}`;
}

export function renderModeOnMessage(): string {
	return modeBlock(
		"on",
		"Ariadne mode is on. Follow the Director protocol in the system prompt.",
	);
}

export interface ModeOffMessageInput {
	deactivated?: boolean;
}

export function renderModeOffMessage(input: ModeOffMessageInput = {}): string {
	if (input.deactivated === true) {
		return modeBlock(
			"off",
			[
				"Ariadne mode is off. The Ariadne tools leave the tool list while Vibe is active.",
				"Earlier Director instructions are inactive. Follow the active omp mode on the Chair's request.",
			].join("\n"),
		);
	}
	return modeBlock(
		"off",
		[
			"Ariadne mode is off. Work as an ordinary omp agent on the Chair's request.",
			"Earlier Director instructions are inactive.",
			"The Ariadne tools remain listed and refuse calls until the Chair runs /ariadne.",
		].join("\n"),
	);
}

function untrustedList(label: string, values: readonly string[], empty = "none"): string {
	if (values.length === 0) return empty;
	return renderUntrusted(label, values);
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
1. Read the digest. Name each exception: coverage frontier; Intent frontier; owned/running/stalled Branch; recent outcomes; budget; recovery; chair attention.
2. Inspect an exception only when the digest lacks the detail; use board or retro for detail.
3. Act within the existing brief: correct a drifting Branch, ask for a checkpoint or partial Worker report, open an Intent for a frontier gap, or record a reason.
4. Leave a productive Branch running; the Worker keeps running.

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

Done when the worker checkpoints or reports a terminal outcome inside this brief.
</ariadne-correction>`;
}

/**
 * Recovery reviews prior paths for one empty required-key frontier. The
 * director opens a new Intent with new evidence, declares a validated wait,
 * or retires the key.
 */
export function renderRecoveryMessage(input: RecoveryMessageInput): string {
	return `<ariadne-recovery>
Recovery for coverage key ${input.keyId}. There is no verified cover and no open, claimed, or waiting Intent.

Prior angles:
${untrustedList("prior-angles", input.priorAngles)}

Candidate intents:
${untrustedList("candidate-intent", input.candidateIntents)}

Unpromoted observed items:
${untrustedList("observed-item", input.unpromotedObservations)}

Closed hypotheses:
${untrustedList("closed-hypothesis", input.closedHypotheses)}

Open questions:
${untrustedList("open-question", input.openQuestions)}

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
	const suggestion = renderUntrusted("suggestion", {
		scope: input.scope,
		angle: input.angle,
		evidence: input.evidence,
	});
	return `<ariadne-suggestion>
Suggestion from Branch ${input.branchId}.

${suggestion}

Steps:
1. Check the suggestion against open Intents and the current frontier.
2. Promote it with add_intents, mark it duplicate and send a Correction, or ignore it with a reason.
3. A duplicate keeps the worker on its original brief; a promoted suggestion becomes a new Intent with its own Branch.

Done when a decision is recorded. A duplicate sends a Correction.
</ariadne-suggestion>`;
}

/**
 * A crosscheck window is a narrow trigger: one sibling has been outrun by a
 * verified cover and is asked to checkpoint. It never stops the worker.
 */
export function renderCrosscheckMessage(input: CrosscheckMessageInput): string {
	return `<ariadne-crosscheck>
CROSSCHECK window for Branch ${input.siblingId} on coverage key ${input.keyId}. Branch ${input.branchId} already holds the verified cover.
Ask ${input.siblingId} to checkpoint or deliver a partial Worker report; the crosscheck records agreement, conflict, or unknown. The Worker keeps running.
</ariadne-crosscheck>`;
}

/**
 * An effort window is advisory. The director asks for a checkpoint or partial
 * result; the worker keeps running.
 */
export function renderEffortWindowMessage(input: EffortWindowMessageInput): string {
	return `EFFORT_WINDOW: Branch ${input.branchId} passed its ${input.effortMs}ms advisory window; ask for a checkpoint or partial Worker report. The worker is not stopped.`;
}

/**
 * Chair attention is advisory. A recovery round has not changed and the
 * patrol backs off; it does not block work.
 */
export function renderChairAttentionNote(input: ChairAttentionMessageInput): string {
	return `CHAIR_ATTENTION: recovery for coverage key ${input.keyId} is unchanged after ${input.rounds} rounds.`;
}

export function renderChairAttentionMessage(input: ChairAttentionMessageInput): string {
	return `${renderChairAttentionNote(input)} It is advisory and does not block work.`;
}

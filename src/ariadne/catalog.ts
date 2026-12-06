import type { AriadneSchemaBuilder } from "./host";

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

export interface AriadneToolCatalogEntry {
	readonly description: string;
	readonly parameters: (schema: AriadneSchemaBuilder) => unknown;
	readonly defaultInactive: boolean;
	readonly approval: "read";
	readonly observerBlocked: boolean;
	readonly workerOnly: boolean;
}

export const ARIADNE_TOOL_NAMES: readonly AriadneToolName[] = [
	"contract",
	"add_intents",
	"open_attempt",
	"open_branch",
	"open_wave",
	"report",
	"verify",
	"hint",
	"board",
	"retro",
	"attach",
	"adopt",
	"cancel",
	"correct",
	"resume",
	"seal",
	"suggest",
];

export const TOOL_CATALOG: Record<AriadneToolName, AriadneToolCatalogEntry> = {
	contract: {
		description:
			"Fix the campaign frame: one falsifiable goal, coverage keys (each may declare a parallel bound), constraints, optional budget. Call it before the first branch; on revision, send the complete key set. Additive revisions run beside live work; destructive ones need no live work. Done when the contract is set and either confirmed by the chair or journaled as auto-approved.",
		parameters: (schema) =>
			schema.object({
				goal: schema.string(),
				covers: schema.array(
					schema.object({
						id: schema.string(),
						description: schema.string(),
						required: schema.boolean(),
						evidenceHint: schema.optional(schema.string()),
						minAttempts: schema.optional(schema.number()),
						parallel: schema.optional(schema.number()),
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
		defaultInactive: true,
		approval: "read",
		observerBlocked: true,
		workerOnly: false,
	},
	add_intents: {
		description:
			"Promote observed items into Intents in one batch, retire Intents or observations with a reason, or declare a validated wait. Each Intent names a scope, an optional coverage key, an angle, and provenance. Never opens a Branch. Done when every observed item is promoted or retired.",
		parameters: (schema) =>
			schema.object({
				intents: schema.optional(
					schema.array(
						schema.object({
							scope: schema.string(),
							key: schema.optional(schema.string()),
							provenance: schema.describe(
								schema.optional(schema.string()),
								"fact | hint | director",
							),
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
		defaultInactive: true,
		approval: "read",
		observerBlocked: true,
		workerOnly: false,
	},
	open_attempt: {
		description:
			"Claim one Intent and open its Branch in one call; without an intentId, create the Intent first. One live Branch per Intent, one Intent per angle. Returns the brief and the next call shape. Done when the Intent is claimed and the Branch is open.",
		parameters: (schema) =>
			schema.object({
				id: schema.string(),
				intentId: schema.optional(schema.string()),
				role: schema.describe(
					schema.string(),
					"recon | explore | verify | report | custom",
				),
				scope: schema.optional(schema.string()),
				entryPoints: schema.optional(schema.array(schema.string())),
				covers: schema.optional(schema.string()),
				angle: schema.optional(schema.string()),
				tier: schema.describe(schema.optional(schema.string()), "fast | good"),
				parentId: schema.optional(schema.string()),
				effortMs: schema.optional(schema.number()),
				checkpointEveryMs: schema.optional(schema.number()),
			}),
		defaultInactive: true,
		approval: "read",
		observerBlocked: true,
		workerOnly: false,
	},
	open_branch: {
		description:
			"Open one branch for one coverage key and one angle. It creates and claims an Intent, so several Intents may serve one key with distinct angles up to the coverage key's parallel bound. Returns a self-contained brief and the next call shape. Done when the brief has one key, one angle, one objective, one falsifiable hypothesis, and the envelope.",
		parameters: (schema) =>
			schema.object({
				id: schema.string(),
				role: schema.describe(
					schema.string(),
					"recon | explore | verify | report | custom",
				),
				scope: schema.string(),
				entryPoints: schema.optional(schema.array(schema.string())),
				covers: schema.string(),
				angle: schema.string(),
				tier: schema.describe(schema.optional(schema.string()), "fast | good"),
				parentId: schema.optional(schema.string()),
				effortMs: schema.optional(schema.number()),
				checkpointEveryMs: schema.optional(schema.number()),
			}),
		defaultInactive: true,
		approval: "read",
		observerBlocked: true,
		workerOnly: false,
	},
	open_wave: {
		description:
			"Open several one-angle branches as one wave in a single atomic call. Intents may share a coverage key with distinct angles up to the coverage key's parallel bound; the whole wave is validated before anything is recorded. Returns every brief and one task-batch call shape. Done when every branch has one Intent, one angle, and the wave id.",
		parameters: (schema) =>
			schema.object({
				branches: schema.array(
					schema.object({
						id: schema.string(),
						role: schema.describe(
							schema.string(),
							"recon | explore | verify | report | custom",
						),
						scope: schema.string(),
						entryPoints: schema.optional(schema.array(schema.string())),
						covers: schema.string(),
						angle: schema.string(),
						tier: schema.describe(schema.optional(schema.string()), "fast | good"),
						parentId: schema.optional(schema.string()),
					}),
				),
			}),
		defaultInactive: true,
		approval: "read",
		observerBlocked: true,
		workerOnly: false,
	},
	report: {
		description:
			"Record one result for a branch. Map the worker's STATUS/HYPOTHESIS/SUMMARY/FACTS/EVIDENCE/COVERS envelope; a covered outcome needs path evidence; a terminal outcome sets the disposition and resolves its Intent; a recon result records observed items. A terminal outcome records even at a budget cap. Done when the result is recorded once.",
		parameters: (schema) =>
			schema.object({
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
		defaultInactive: true,
		approval: "read",
		observerBlocked: false,
		workerOnly: false,
	},
	verify: {
		description:
			"Hash the covering attempt's path evidence; set verified when at least one regular file hashes and no path in that attempt is missing. Command evidence is context. Done when verified is set.",
		parameters: (schema) =>
			schema.object({
				id: schema.string(),
				evidence: schema.optional(schema.array(schema.string())),
			}),
		defaultInactive: true,
		approval: "read",
		observerBlocked: false,
		workerOnly: false,
	},
	hint: {
		description: "Append durable chair guidance; every later brief carries it. Done when appended.",
		parameters: (schema) => schema.object({ text: schema.string() }),
		defaultInactive: true,
		approval: "read",
		observerBlocked: false,
		workerOnly: false,
	},
	board: {
		description:
			"Return the compact campaign digest: contract, coverage, both frontiers, branch states, Intents, observed items, blockers, owned/running counts. Use detail: full for facts and roster. Done when you can name the frontier.",
		parameters: (schema) =>
			schema.object({
				detail: schema.describe(schema.optional(schema.string()), "compact | full"),
			}),
		defaultInactive: true,
		approval: "read",
		observerBlocked: false,
		workerOnly: false,
	},
	retro: {
		description:
			"Return attempts by key with angle, model/tier, outcome, evidence, review, and terminal reason. Done when the digest is returned.",
		parameters: (schema) => schema.object({}),
		defaultInactive: true,
		approval: "read",
		observerBlocked: false,
		workerOnly: false,
	},
	attach: {
		description:
			"Bind a revived idle or parked agent to its live Branch, refresh the claim, and set it running. Refuses a different live owner. Done when the agent is back on the ledger.",
		parameters: (schema) =>
			schema.object({ id: schema.string(), agentId: schema.string() }),
		defaultInactive: true,
		approval: "read",
		observerBlocked: true,
		workerOnly: false,
	},
	adopt: {
		description:
			"Bind an untracked agent to a live Branch, give it a fresh claim, and set it running. Done when the agent is on the ledger.",
		parameters: (schema) =>
			schema.object({ id: schema.string(), agentId: schema.string() }),
		defaultInactive: true,
		approval: "read",
		observerBlocked: true,
		workerOnly: false,
	},
	cancel: {
		description:
			"Stop one live Branch atomically: kill the worker, record a canceled Attempt with the reason, release the claim, clear the lease, and resolve its Intent. A failed kill leaves the Branch live. Done when the Branch is terminal or the failure is returned.",
		parameters: (schema) =>
			schema.object({ id: schema.string(), reason: schema.string() }),
		defaultInactive: true,
		approval: "read",
		observerBlocked: true,
		workerOnly: false,
	},
	correct: {
		description:
			"Send one compact correction to a live Branch's worker inside its existing objective and boundary, and append a correction note. A different scope or angle becomes a new Intent. Done when the worker checkpoints or reports.",
		parameters: (schema) =>
			schema.object({ id: schema.string(), text: schema.string() }),
		defaultInactive: true,
		approval: "read",
		observerBlocked: true,
		workerOnly: false,
	},
	resume: {
		description:
			"Close an interrupted Branch as canceled with its Checkpoint as evidence, then open a new Branch for the same Intent with a fresh claim and a brief that continues from the checkpoint. Done when the old Branch is terminal and the new Branch is open.",
		parameters: (schema) =>
			schema.object({
				id: schema.string(),
				newId: schema.optional(schema.string()),
				checkpointPath: schema.optional(schema.string()),
				reason: schema.optional(schema.string()),
			}),
		defaultInactive: true,
		approval: "read",
		observerBlocked: true,
		workerOnly: false,
	},
	seal: {
		description:
			"Run the seal and return a short verdict plus the report path: proven, closed with gaps, or incomplete. Done when the verdict is returned.",
		parameters: (schema) => schema.object({ summary: schema.optional(schema.string()) }),
		defaultInactive: true,
		approval: "read",
		observerBlocked: false,
		workerOnly: false,
	},
	suggest: {
		description:
			"Worker tool: record an advisory Intent suggestion for the director under the current Branch. It never writes an Intent, Branch, or Attempt. Send a scope, an angle, and optional evidence; the director promotes, marks duplicate, or ignores it. Done when the suggestion is recorded.",
		parameters: (schema) =>
			schema.object({
				id: schema.string(),
				scope: schema.string(),
				angle: schema.string(),
				evidence: schema.optional(schema.array(schema.string())),
			}),
		defaultInactive: false,
		approval: "read",
		observerBlocked: false,
		workerOnly: true,
	},
};

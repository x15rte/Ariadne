import type { AriadneSchemaBuilder } from "./host";

export type AriadneToolName =
	| "contract"
	| "add_intents"
	| "open_branch_for_intent"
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
	| "record_decision"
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
	"open_branch_for_intent",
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
	"record_decision",
	"seal",
	"suggest",
];

export const TOOL_CATALOG: Record<AriadneToolName, AriadneToolCatalogEntry> = {
	contract: {
		description:
			"Fix the campaign frame: one falsifiable goal, coverage keys (each may declare a parallel bound), constraints, optional budget. Call it before the first branch. To change an existing Contract pass revise: true and send the complete key set; the goal is immutable. Additive revisions run beside live work; removing or changing a key, tightening constraints, or lowering the budget needs no live work, and retiring a required key needs a reason. Done when the contract is set and either confirmed by the chair or journaled as auto-approved.",
		parameters: (schema) =>
			schema.object({
				goal: schema.describe(
					schema.string(),
					"one falsifiable statement; immutable within the campaign",
				),
				covers: schema.describe(
					schema.array(
						schema.object({
							id: schema.describe(schema.string(), "stable lowercase coverage key id"),
							description: schema.describe(
								schema.string(),
								"the key's meaning; immutable once the key exists",
							),
							required: schema.describe(
								schema.boolean(),
								"whether the Seal needs this key verified or retired",
							),
							evidenceHint: schema.describe(
								schema.optional(schema.string()),
								"how a Worker should prove this key",
							),
							minAttempts: schema.describe(
								schema.optional(schema.number()),
								"minimum Attempts before the key counts as exhausted; unset uses config",
							),
							parallel: schema.describe(
								schema.optional(schema.number()),
								"maximum active Intents on this key; 0 = no per-key limit",
							),
						}),
					),
					"the complete key set on every revision",
				),
				constraints: schema.describe(
					schema.optional(schema.array(schema.string())),
					"hard limits carried into every brief",
				),
				budget: schema.describe(
					schema.optional(
						schema.object({
							maxBranches: schema.describe(
								schema.optional(schema.number()),
								"maximum Branches in the campaign; blocks new dispatch; falls back to config",
							),
							maxAttemptsPerKey: schema.describe(
								schema.optional(schema.number()),
								"maximum Attempts per coverage key; advisory; falls back to config",
							),
							maxWallClockMs: schema.describe(
								schema.optional(schema.number()),
								"maximum wall-clock time in milliseconds; advisory; falls back to config",
							),
							maxActiveBranches: schema.describe(
								schema.optional(schema.number()),
								"maximum simultaneously live Branches; advisory; falls back to config",
							),
							maxTokens: schema.describe(
								schema.optional(schema.number()),
								"maximum known Campaign tokens; Contract-only; reaching it blocks new dispatch",
							),
							maxCost: schema.describe(
								schema.optional(schema.number()),
								"maximum known Campaign cost in UsageRecord.cost units; Contract-only; reaching it blocks new dispatch",
							),
						}),
					),
					"optional campaign budget; existing limits fall back to config, maxTokens and maxCost are Contract-only, omitted fields are unlimited",
				),
				revise: schema.describe(
					schema.optional(schema.boolean()),
					"true is required to change an existing Contract; omit it on the first call",
				),
				reason: schema.describe(
					schema.optional(schema.string()),
					"why a required key is retired or a destructive revision is made; recorded with every retired key",
				),
			}),
		defaultInactive: true,
		approval: "read",
		observerBlocked: true,
		workerOnly: false,
	},
	add_intents: {
		description:
			"Promote observed items into Intents in one batch, retire Intents or observed items with a reason, or declare a validated wait. Each Intent names a scope, an optional coverage key, an angle, and provenance. Never opens a Branch. Done when every observed item is promoted or retired.",
		parameters: (schema) =>
			schema.object({
				intents: schema.describe(
					schema.optional(
						schema.array(
							schema.object({
								scope: schema.describe(schema.string(), "the area of work; one objective"),
								key: schema.describe(
									schema.optional(schema.string()),
									"coverage key served; omit for an exploratory Intent",
								),
								provenance: schema.describe(
									schema.optional(schema.string()),
									"fact | hint | director",
								),
								parentId: schema.describe(
									schema.optional(schema.string()),
									"parent Branch id for lineage",
								),
								angle: schema.describe(
									schema.optional(schema.string()),
									"distinct approach; keep one Intent per angle",
								),
								status: schema.describe(
									schema.optional(schema.string()),
									"open | waiting; a waiting Intent needs a reason and revisit condition",
								),
								reason: schema.describe(
									schema.optional(schema.string()),
									"why this Intent is waiting or retired",
								),
								revisit: schema.describe(
									schema.optional(schema.string()),
									"condition that reopens a waiting Intent",
								),
								observationId: schema.describe(
									schema.optional(schema.string()),
									"observed item promoted by this Intent",
								),
								suggestionId: schema.describe(
									schema.optional(schema.string()),
									"Suggestion promoted by this Intent",
								),
							}),
						),
					),
					"new Intents to promote in one batch",
				),
				retireIntents: schema.describe(
					schema.optional(
						schema.array(
							schema.object({
								id: schema.describe(schema.string(), "Intent id"),
								reason: schema.describe(schema.string(), "why the Intent is retired"),
							}),
						),
					),
					"Intents to retire with a reason",
				),
				retireObservations: schema.describe(
					schema.optional(
						schema.array(
							schema.object({
								id: schema.describe(schema.string(), "observed item id"),
								reason: schema.describe(schema.string(), "why the observed item is retired"),
							}),
						),
					),
					"observed items to retire with a reason",
				),
				duplicateSuggestions: schema.describe(
					schema.optional(
						schema.array(
							schema.object({
								id: schema.describe(schema.string(), "Suggestion id"),
							}),
						),
					),
					"Suggestions that duplicate an existing Intent",
				),
				ignoreSuggestions: schema.describe(
					schema.optional(
						schema.array(
							schema.object({
								id: schema.describe(schema.string(), "Suggestion id"),
								reason: schema.describe(schema.string(), "why the Suggestion is ignored"),
							}),
						),
					),
					"Suggestions the Director declines with a reason",
				),
			}),
		defaultInactive: true,
		approval: "read",
		observerBlocked: true,
		workerOnly: false,
	},
	open_branch_for_intent: {
		description:
			"Claim one Intent and open its Branch; when intentId is absent, scope and angle are required, and the call creates and claims the Intent from them and the Coverage key. It opens a Branch and records no Attempt. One live Branch per Intent, one Intent per angle. Returns the brief and the next call shape. Done when the Intent is claimed and the Branch is open.",
		parameters: (schema) =>
			schema.object({
				id: schema.describe(schema.string(), "unique Branch id"),
				intentId: schema.describe(
					schema.optional(schema.string()),
					"open Intent to claim; omit to create and claim one from scope, angle, and covers",
				),
				role: schema.describe(
					schema.string(),
					"recon | explore | verify | report | custom",
				),
				scope: schema.describe(
					schema.optional(schema.string()),
					"objective for the new Intent; required without intentId, inherited with it",
				),
				entryPoints: schema.describe(
					schema.optional(schema.array(schema.string())),
					"starting paths for the Worker",
				),
				covers: schema.describe(
					schema.optional(schema.string()),
					"coverage key; empty or omitted = exploratory; must match the Intent's key when intentId is supplied",
				),
				angle: schema.describe(
					schema.optional(schema.string()),
					"distinct one-angle approach; required without intentId, inherited with it",
				),
				tier: schema.describe(schema.optional(schema.string()), "fast | good"),
				parentId: schema.describe(
					schema.optional(schema.string()),
					"parent Branch id for lineage",
				),
				effortMs: schema.describe(
					schema.optional(schema.number()),
					"advisory effort window in milliseconds; 0 = unset; never stops the Worker",
				),
				checkpointEveryMs: schema.describe(
					schema.optional(schema.number()),
					"advisory checkpoint interval in milliseconds; 0 = unset",
				),
			}),
		defaultInactive: true,
		approval: "read",
		observerBlocked: true,
		workerOnly: false,
	},
	open_branch: {
		description:
			"Open one branch for one coverage key and one angle. It creates and claims an Intent, so several Intents may serve one key with distinct angles up to the coverage key's parallel bound. Returns a self-contained brief and the next call shape. Done when the brief has one key, one angle, one objective, one falsifiable hypothesis, and the structured report fields.",
		parameters: (schema) =>
			schema.object({
				id: schema.describe(schema.string(), "unique Branch id"),
				role: schema.describe(
					schema.string(),
					"recon | explore | verify | report | custom",
				),
				scope: schema.describe(schema.string(), "the Branch objective; one objective"),
				entryPoints: schema.describe(
					schema.optional(schema.array(schema.string())),
					"starting paths for the Worker",
				),
				covers: schema.describe(schema.string(), "coverage key served by this Branch"),
				angle: schema.describe(schema.string(), "distinct one-angle approach"),
				tier: schema.describe(schema.optional(schema.string()), "fast | good"),
				parentId: schema.describe(
					schema.optional(schema.string()),
					"parent Branch id for lineage",
				),
				effortMs: schema.describe(
					schema.optional(schema.number()),
					"advisory effort window in milliseconds; 0 = unset; never stops the Worker",
				),
				checkpointEveryMs: schema.describe(
					schema.optional(schema.number()),
					"advisory checkpoint interval in milliseconds; 0 = unset",
				),
			}),
		defaultInactive: true,
		approval: "read",
		observerBlocked: true,
		workerOnly: false,
	},
	open_wave: {
		description:
			"Open several one-angle branches as one Wave in a single atomic call. Intents may share a coverage key with distinct angles up to the coverage key's parallel bound; the whole Wave is validated before anything is recorded. Returns every brief and one Wave call shape. Done when every branch has one Intent, one angle, and the Wave id.",
		parameters: (schema) =>
			schema.object({
				branches: schema.describe(
					schema.array(
						schema.object({
							id: schema.describe(schema.string(), "unique Branch id"),
							role: schema.describe(
								schema.string(),
								"recon | explore | verify | report | custom",
							),
							scope: schema.describe(schema.string(), "the Branch objective; one objective"),
							entryPoints: schema.describe(
								schema.optional(schema.array(schema.string())),
								"starting paths for the Worker",
							),
							covers: schema.describe(schema.string(), "coverage key served by this Branch"),
							angle: schema.describe(schema.string(), "distinct one-angle approach"),
							tier: schema.describe(schema.optional(schema.string()), "fast | good"),
							parentId: schema.describe(
								schema.optional(schema.string()),
								"parent Branch id for lineage",
							),
						}),
					),
					"one spec per Branch; the whole Wave is validated before anything is recorded",
				),
			}),
		defaultInactive: true,
		approval: "read",
		observerBlocked: true,
		workerOnly: false,
	},
	report: {
		description:
			"Record one Attempt for a Branch. Accept the worker's structured report fields status, summary, facts, evidence, and candidateIntents. A covered Attempt needs path or manifest evidence; a refuted Attempt needs evidence and its summary names the falsifier. Set acceptDraft to record the delivered draft without retyping its fields. A progress outcome records a Checkpoint, renews the claim, and is not an outcome. A terminal outcome sets the disposition and resolves its Intent; a recon Attempt records candidate Intents as observed items. A terminal outcome records even at a budget cap.",
		parameters: (schema) =>
			schema.object({
				id: schema.describe(schema.string(), "Branch id"),
				outcome: schema.describe(
					schema.optional(schema.string()),
					"progress | covered | refuted | blocked | exhausted | paused; omitted when acceptDraft is true",
				),
				summary: schema.describe(
					schema.optional(schema.string()),
					"one paragraph; a refuted summary names the falsifier and its evidence",
				),
				acceptDraft: schema.describe(
					schema.optional(schema.boolean()),
					"record the branch's delivered structured report draft; omit outcome and summary",
				),
				facts: schema.describe(
					schema.optional(
						schema.array(
							schema.object({
								text: schema.describe(schema.string(), "one observed fact"),
								evidence: schema.describe(
									schema.optional(schema.array(schema.string())),
									"path:, manifest:, or cmd: locators; omit to inherit the report evidence",
								),
							}),
						),
					),
					"incremental observed items; each inherits the report evidence when it carries none",
				),
				evidence: schema.describe(
					schema.optional(schema.array(schema.string())),
					'path:<file>, manifest:<file>, or cmd:<command> => {"expect":{...},"observed":{...}}; a covered Attempt needs a path or manifest',
				),
				candidateIntents: schema.describe(
					schema.optional(schema.array(schema.string())),
					"advisory directions for the Director; never an Intent write",
				),
				review: schema.describe(schema.optional(schema.string()), "thin | solid"),
				nextAngle: schema.describe(
					schema.optional(schema.string()),
					"follow-up angle for the Director; optional",
				),
				stage: schema.describe(
					schema.optional(schema.string()),
					"checkpoint stage label; defaults to summary",
				),
				nextStep: schema.describe(
					schema.optional(schema.string()),
					"next action for this Branch; defaults to nextAngle or summary",
				),
				claimToken: schema.describe(
					schema.optional(schema.string()),
					"claim token to validate a late Attempt; a mismatched or expired token discards it",
				),
			}),
		defaultInactive: true,
		approval: "read",
		observerBlocked: false,
		workerOnly: false,
	},
	verify: {
		description:
			'Verify the covering Attempt\'s evidence: hash path: and manifest: entries and re-check recorded cmd:<command> => {"expect":{...},"observed":{...}} assertions without executing a command. Set verified when at least one regular file hashes, no path or manifest entry is missing, and every command assertion passes.',
		parameters: (schema) =>
			schema.object({
				id: schema.describe(schema.string(), "Branch id"),
				evidence: schema.describe(
					schema.optional(schema.array(schema.string())),
					'extra path:<file>, manifest:<file>, or cmd:<command> => {"expect":{...},"observed":{...}} lines to check with the covering Attempt evidence; a command is never executed',
				),
			}),
		defaultInactive: true,
		approval: "read",
		observerBlocked: false,
		workerOnly: false,
	},
	hint: {
		description: "Append durable chair guidance; every later brief carries it.",
		parameters: (schema) =>
			schema.object({
				text: schema.describe(schema.string(), "durable guidance for every later brief"),
			}),
		defaultInactive: true,
		approval: "read",
		observerBlocked: false,
		workerOnly: false,
	},
	board: {
		description:
			"Return the compact campaign digest: contract, coverage, both frontiers, branch states, Intents, observed items, blockers, owned/running counts. Use detail: full for facts and roster.",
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
			"Return Attempts by key with angle, model/tier, outcome, evidence, review, and terminal reason.",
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
			schema.object({
				id: schema.describe(schema.string(), "live Branch id"),
				agentId: schema.describe(schema.string(), "revived agent id to bind"),
			}),
		defaultInactive: true,
		approval: "read",
		observerBlocked: true,
		workerOnly: false,
	},
	adopt: {
		description:
			"Bind an untracked agent to a live Branch, give it a fresh claim, and set it running. Done when the agent is on the ledger.",
		parameters: (schema) =>
			schema.object({
				id: schema.describe(schema.string(), "live Branch id"),
				agentId: schema.describe(schema.string(), "untracked agent id to bind"),
			}),
		defaultInactive: true,
		approval: "read",
		observerBlocked: true,
		workerOnly: false,
	},
	cancel: {
		description:
			"Stop one live Branch atomically: kill the worker, record a canceled Attempt with the reason, release the claim, clear the lease, and resolve its Intent. A failed kill leaves the Branch live. Done when the Branch is terminal or the failure is returned.",
		parameters: (schema) =>
			schema.object({
				id: schema.describe(schema.string(), "live Branch id"),
				reason: schema.describe(schema.string(), "why the Branch is stopped"),
			}),
		defaultInactive: true,
		approval: "read",
		observerBlocked: true,
		workerOnly: false,
	},
	correct: {
		description:
			"Send one compact correction to a live Branch's worker inside its existing objective and boundary, and append a correction note. A different scope or angle becomes a new Intent. Done when the worker checkpoints or reports.",
		parameters: (schema) =>
			schema.object({
				id: schema.describe(schema.string(), "live Branch id"),
				text: schema.describe(schema.string(), "the drift to correct; kept inside the brief"),
			}),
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
				id: schema.describe(schema.string(), "interrupted Branch id"),
				newId: schema.describe(
					schema.optional(schema.string()),
					"new Branch id; defaults to a generated id",
				),
				checkpointPath: schema.describe(
					schema.optional(schema.string()),
					"path to checkpoint evidence to add to the canceled Attempt",
				),
				reason: schema.describe(
					schema.optional(schema.string()),
					"why the Branch was interrupted; defaults to resumed from checkpoint",
				),
			}),
		defaultInactive: true,
		approval: "read",
		observerBlocked: true,
		workerOnly: false,
	},
	record_decision: {
		description:
			"Record one crosscheck or chair decision for the campaign audit trail. Writes one decision note with optional Branch, Intent, or Coverage key references; it changes no coverage, claim, or verdict.",
		parameters: (schema) =>
			schema.object({
				text: schema.describe(schema.string(), "the decision; one paragraph"),
				branchId: schema.describe(
					schema.optional(schema.string()),
					"Branch id the decision concerns; omit when none",
				),
				intentId: schema.describe(
					schema.optional(schema.string()),
					"Intent id the decision concerns; omit when none",
				),
				keyId: schema.describe(
					schema.optional(schema.string()),
					"Coverage key id the decision concerns; omit when none",
				),
			}),
		defaultInactive: true,
		approval: "read",
		observerBlocked: true,
		workerOnly: false,
	},
	seal: {
		description:
			"Run the seal and return a short verdict plus the report path: proven, closed_with_gaps, or incomplete.",
		parameters: (schema) =>
			schema.object({
				summary: schema.describe(
					schema.optional(schema.string()),
					"optional summary carried into the seal report",
				),
			}),
		defaultInactive: true,
		approval: "read",
		observerBlocked: false,
		workerOnly: false,
	},
	suggest: {
		description:
			"Worker tool: record an advisory Intent suggestion for the director under the current Branch. It never writes an Intent, Branch, or Attempt. Send a scope, an angle, and optional evidence; the director promotes, marks duplicate, or ignores it.",
		parameters: (schema) =>
			schema.object({
				id: schema.describe(schema.string(), "Branch id making the suggestion"),
				scope: schema.describe(schema.string(), "suggested area of work"),
				angle: schema.describe(schema.string(), "suggested distinct approach"),
				evidence: schema.describe(
					schema.optional(schema.array(schema.string())),
					"optional evidence supporting the suggestion",
				),
			}),
		defaultInactive: false,
		approval: "read",
		observerBlocked: false,
		workerOnly: true,
	},
};

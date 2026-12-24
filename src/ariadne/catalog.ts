import type { AriadneSchemaBuilder } from "./host";
import { REPORT_FIELD_DESCRIPTIONS } from "./report-contract";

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
	| "recall"
	| "record"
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
	"recall",
	"record",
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
			"Fix the campaign frame: one falsifiable goal, coverage keys (each may declare a parallel bound), constraints, optional budget. Call it before the first branch. To change an existing Contract pass revise: true and send the complete key set; the goal is immutable. Additive revisions run beside live work; removing or changing a key, tightening constraints, or lowering the budget needs no live work, and retiring a required key needs a reason.",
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
			"Promote observed items into Intents in one batch, retire Intents or observed items with a reason, or declare a validated wait. Each Intent names a scope, an optional coverage key, an angle, and provenance. Never opens a Branch.",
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
			"Claim one Intent and open its Branch; when intentId is absent, scope and angle are required, and the call creates and claims the Intent from them and the Coverage key. It opens a Branch and records no Attempt. One live Branch per Intent, one Intent per angle. Returns the brief and the next call shape.",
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
			"Open one branch for one coverage key and one angle. It creates and claims an Intent, so several Intents may serve one key with distinct angles up to the coverage key's parallel bound. Returns a self-contained brief and the next call shape.",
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
			"Open several one-angle branches as one Wave in a single atomic call. Intents may share a coverage key with distinct angles up to the coverage key's parallel bound; the whole Wave is validated before anything is recorded. Returns every brief and one Wave call shape.",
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
			"Record one Attempt for a Branch. Accept the worker's structured Worker report fields status, summary, facts, debrief, entities, evidence, and candidateIntents; a Debrief records falsified claims and observed deltas, and Entities merge non-secret target props by normalized type and key. A covered Attempt needs path or manifest evidence; a refuted Attempt needs evidence and its summary names the falsifier. Set acceptDraft to record the delivered Report draft without retyping its fields. A progress outcome records a Checkpoint, renews the claim, and is not an outcome. A terminal outcome sets the disposition and resolves its Intent; a recon Attempt records candidate Intents as observed items. A terminal outcome records even at a budget cap. A paused outcome is Director-only and requires killing the Worker first.",
		parameters: (schema) =>
			schema.object({
				id: schema.describe(schema.string(), "Branch id"),
				outcome: schema.describe(
					schema.optional(schema.string()),
					`${REPORT_FIELD_DESCRIPTIONS.status} Paused is Director-only and requires killing the Worker first; omit when acceptDraft is true.`,
				),
				summary: schema.describe(
					schema.optional(schema.string()),
					REPORT_FIELD_DESCRIPTIONS.summary,
				),
				acceptDraft: schema.describe(
					schema.optional(schema.boolean()),
					"record the Branch's delivered Report draft; omit outcome and summary",
				),
				facts: schema.describe(
					schema.optional(
						schema.array(
							schema.object({
								text: schema.describe(schema.string(), REPORT_FIELD_DESCRIPTIONS.factText),
								kind: schema.describe(
									schema.optional(schema.string()),
									REPORT_FIELD_DESCRIPTIONS.factKind,
								),
								tags: schema.describe(
									schema.optional(schema.array(schema.string())),
									REPORT_FIELD_DESCRIPTIONS.factTags,
								),
								entityRefs: schema.describe(
									schema.optional(schema.array(schema.string())),
									REPORT_FIELD_DESCRIPTIONS.factEntityRefs,
								),
								evidence: schema.describe(
									schema.optional(schema.array(schema.string())),
									REPORT_FIELD_DESCRIPTIONS.factEvidence,
								),
							}),
						),
					),
					REPORT_FIELD_DESCRIPTIONS.facts,
				),
				debrief: schema.describe(
					schema.optional(
						schema.object({
							falsifiedClaims: schema.describe(
								schema.optional(
									schema.array(
										schema.object({
											text: schema.describe(
												schema.string(),
												REPORT_FIELD_DESCRIPTIONS.debriefItemText,
											),
											evidence: schema.describe(
												schema.optional(schema.array(schema.string())),
												REPORT_FIELD_DESCRIPTIONS.debriefItemEvidence,
											),
										}),
									),
								),
								REPORT_FIELD_DESCRIPTIONS.debriefFalsifiedClaims,
							),
							observedDeltas: schema.describe(
								schema.optional(
									schema.array(
										schema.object({
											text: schema.describe(
												schema.string(),
												REPORT_FIELD_DESCRIPTIONS.debriefItemText,
											),
											evidence: schema.describe(
												schema.optional(schema.array(schema.string())),
												REPORT_FIELD_DESCRIPTIONS.debriefItemEvidence,
											),
										}),
									),
								),
								REPORT_FIELD_DESCRIPTIONS.debriefObservedDeltas,
							),
						}),
					),
					REPORT_FIELD_DESCRIPTIONS.debrief,
				),
				entities: schema.describe(
					schema.optional(
						schema.array(
							schema.object({
								type: schema.describe(schema.string(), REPORT_FIELD_DESCRIPTIONS.entityType),
								key: schema.describe(schema.string(), REPORT_FIELD_DESCRIPTIONS.entityKey),
								props: schema.describe(
									schema.record === undefined ? schema.object({}) : schema.record(),
									REPORT_FIELD_DESCRIPTIONS.entityProps,
								),
								evidence: schema.describe(
									schema.optional(schema.array(schema.string())),
									REPORT_FIELD_DESCRIPTIONS.entityEvidence,
								),
							}),
						),
					),
					REPORT_FIELD_DESCRIPTIONS.entities,
				),
				evidence: schema.describe(
					schema.optional(schema.array(schema.string())),
					REPORT_FIELD_DESCRIPTIONS.evidence,
				),
				candidateIntents: schema.describe(
					schema.optional(schema.array(schema.string())),
					REPORT_FIELD_DESCRIPTIONS.candidateIntents,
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
	recall: {
		description:
			"Read-only normalized recall over Facts, Negative results, Observed deltas, Entities, Decisions, and Hints across the Campaign. Filter by kind, status, Coverage key, Entity, Branch, or case-insensitive substring over text, tags, entity props, and entityRefs; return newest-first entries with summary or full detail, keyset paging, and superseded or retired entries hidden unless requested.",
		parameters: (schema) =>
			schema.object({
				kind: schema.describe(
					schema.optional(schema.array(schema.string())),
					"fact | negative | delta | entity | decision | hint; omit for all",
				),
				status: schema.describe(
					schema.optional(schema.array(schema.string())),
					"observed | inferred | verified | refuted | superseded | retired; omit for all active statuses",
				),
				key: schema.describe(
					schema.optional(schema.string()),
					"Coverage key id to match",
				),
				entity: schema.describe(
					schema.optional(schema.string()),
					"Entity reference as type or type:key",
				),
				branch: schema.describe(
					schema.optional(schema.string()),
					"Branch id from entry provenance",
				),
				q: schema.describe(
					schema.optional(schema.string()),
					"case-insensitive substring over text, tags, entity props, and entityRefs",
				),
				includeInactive: schema.describe(
					schema.optional(schema.boolean()),
					"include superseded and retired entries; default false",
				),
				before: schema.describe(
					schema.optional(schema.string()),
					"keyset cursor returned as nextBefore by a previous page",
				),
				limit: schema.describe(
					schema.optional(schema.number()),
					"page size; default 20, max 100",
				),
				detail: schema.describe(
					schema.optional(schema.string()),
					"summary | full; summary truncates text and omits evidenceDetails",
				),
			}),
		defaultInactive: true,
		approval: "read",
		observerBlocked: false,
		workerOnly: false,
	},
	record: {
		description:
			"Director-only record tool for Facts, Negative results, Observed deltas, and Entities, plus supersede and retire lifecycle transitions. It appends one Ledger event and cannot edit text or delete entries; creation accepts observed, inferred, or refuted only, evidence-less entries must declare inferred, refuted needs evidence, verified is rejected, and supersede/retire mark Recall-visible entries through a status overlay without rewriting the original text or evidence. The parameter schema and result details carry the structured fields.",
		parameters: (schema) =>
			schema.object({
				items: schema.describe(
					schema.optional(
						schema.array(
							schema.object({
								kind: schema.describe(
									schema.string(),
									"fact | negative | delta | entity; selects the item shape",
								),
								text: schema.describe(
									schema.optional(schema.string()),
									"entry text for fact, negative, or delta",
								),
								evidence: schema.describe(
									schema.optional(schema.array(schema.string())),
									'path:<file>, manifest:<file>, or cmd:<command> => {"expect":{...},"observed":{...}} lines; evidence-bearing entries default observed',
								),
								status: schema.describe(
									schema.optional(schema.string()),
									"observed | inferred | refuted; evidence-less entries must declare inferred, refuted needs evidence, verified is rejected",
								),
								keyId: schema.describe(
									schema.optional(schema.string()),
									"Coverage key id from the Contract or its retired keys",
								),
								entityRefs: schema.describe(
									schema.optional(schema.array(schema.string())),
									"Entity refs as type or type:key; each must resolve to an existing or same-call Entity",
								),
								tags: schema.describe(
									schema.optional(schema.array(schema.string())),
									"entry tags, normalized lowercase",
								),
								branchId: schema.describe(
									schema.optional(schema.string()),
									"optional Branch id recorded in provenance",
								),
								intentId: schema.describe(
									schema.optional(schema.string()),
									"optional Intent id recorded in provenance",
								),
								entity: schema.describe(
									schema.optional(
										schema.object({
											type: schema.describe(
												schema.string(),
												"Entity type, normalized trimmed lowercase",
											),
											key: schema.describe(
												schema.string(),
												"Entity key, trimmed with internal whitespace collapsed and case preserved",
											),
											props: schema.describe(
												schema.record === undefined ? schema.object({}) : schema.record(),
												"non-secret Entity properties; fill-only scalar merge and array union",
											),
											evidence: schema.describe(
												schema.optional(schema.array(schema.string())),
												"optional path:, manifest:, or cmd: evidence lines",
											),
										}),
									),
									"for kind entity: {type, key, props, evidence?}",
								),
							}),
						),
					),
					"Fact, Negative result, Observed delta, or Entity items; each item requires kind",
				),
				supersede: schema.describe(
					schema.optional(
						schema.array(
							schema.object({
								id: schema.describe(schema.string(), "Recall entry id to mark superseded"),
								byId: schema.describe(
									schema.optional(schema.string()),
									"superseding Recall entry id; at least one of byId or reason is required",
								),
								reason: schema.describe(
									schema.optional(schema.string()),
									"why the entry is superseded",
								),
							}),
						),
					),
					"lifecycle transitions marked superseded without rewriting the entry; at least one of byId or reason per entry",
				),
				retire: schema.describe(
					schema.optional(
						schema.array(
							schema.object({
								id: schema.describe(schema.string(), "Recall entry id to mark retired"),
								reason: schema.describe(schema.string(), "why the entry is retired"),
							}),
						),
					),
					"lifecycle transitions marked retired without rewriting the entry; reason is required",
				),
			}),
		defaultInactive: true,
		approval: "read",
		observerBlocked: true,
		workerOnly: false,
	},
	attach: {
		description:
			"Bind a revived idle or parked agent to its live Branch, refresh the claim, and set it running. Refuses a different live owner.",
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
			"Bind an untracked agent to a live Branch, give it a fresh claim, and set it running.",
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
			"Stop one live Branch atomically: kill the worker, record a canceled Attempt with the reason, release the claim, clear the lease, and resolve its Intent. A failed kill leaves the Branch live.",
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
			"Send one compact correction to a live Branch's worker inside its existing objective and boundary, and append a correction note. A different scope or angle becomes a new Intent.",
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
			"Close an interrupted Branch as canceled with its Checkpoint as evidence, then open a new Branch for the same Intent with a fresh claim and a brief that continues from the checkpoint.",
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

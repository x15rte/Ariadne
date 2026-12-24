export const REPORT_FIELD_DESCRIPTIONS = {
	status: "covered records a covering Attempt; refuted disproves the hypothesis; blocked names an external technical or access blocker; exhausted finds no further angle; progress checkpoints the Branch.",
	summary: "One paragraph; a refuted summary names the falsifier and its evidence.",
	facts: "Incremental observed items; each fact inherits the report evidence when it carries none.",
	factText: "One observed fact.",
	factKind: "fact | negative | delta; defaults to fact.",
	factTags: "Optional tags; normalized to trimmed lowercase unique values.",
	factEntityRefs: "Optional Entity references as type or type:key; trimmed and deduplicated.",
	factEvidence: "path:, manifest:, or cmd: locators for this fact; omit to inherit the report evidence.",
	evidence:
		'path:<file>, manifest:<file>, or cmd:<command> => {"expect":{...},"observed":{...}}; a covered report needs a path or manifest entry.',
	debrief:
		"Optional Debrief with falsified claims and observed deltas; evidence omitted on an entry inherits the report evidence, and an evidence-less entry is recorded as inferred.",
	debriefFalsifiedClaims: "Claims this report falsified; each becomes a Negative result entry.",
	debriefObservedDeltas: "Changed observations from this report; each becomes an Observed delta entry.",
	debriefItemText: "One falsified claim or observed delta.",
	debriefItemEvidence:
		"path:, manifest:, or cmd: locators for this entry; omit to inherit the report evidence.",
	candidateIntents: "Advisory directions for the Director; never an Intent write.",
} as const;

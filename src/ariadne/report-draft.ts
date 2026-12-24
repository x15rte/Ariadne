import type {
	AttemptOutcome,
	FactKind,
	ReportDraft,
	ReportDraftDebrief,
	ReportDraftDebriefItem,
	ReportDraftEntity,
	ReportDraftFact,
} from "./ledger";
import { AriadneError, FACT_KINDS } from "./ledger";
import { parseEntityFields, type ParsedEntityFields } from "./entities";

const DRAFT_OUTCOMES: Record<string, true> = {
	progress: true,
	covered: true,
	refuted: true,
	blocked: true,
	exhausted: true,
};

export interface ReportDraftInput {
	structuredOutput?: unknown;
	at: number;
}

export interface ReportDraftSource {
	structuredOutput?: unknown;
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function textValue(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function stringItems(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const items: string[] = [];
	for (const item of value) {
		const text = textValue(item);
		if (text !== undefined) items.push(text);
	}
	return items;
}

/** Evidence lines carry a ` => <key output>` suffix; the draft keeps only the locator. */
function stripEvidenceSuffix(line: string): string {
	const index = line.indexOf("=>");
	return (index === -1 ? line : line.slice(0, index)).trim();
}

function evidenceLocator(line: string): string | undefined {
	const trimmed = line.trim();
	const locator = stripEvidenceSuffix(trimmed);
	if (locator.startsWith("path:")) {
		return locator.slice("path:".length).trim() === "" ? undefined : locator;
	}
	if (locator.startsWith("manifest:")) {
		return locator.slice("manifest:".length).trim() === "" ? undefined : locator;
	}
	if (locator.startsWith("cmd:") || locator.startsWith("command:")) {
		if (locator.slice(locator.indexOf(":") + 1).trim() === "") return undefined;
		const separator = trimmed.indexOf("=>");
		if (separator === -1) return locator;
		const assertion = trimmed.slice(separator + 2).trim();
		return assertion.startsWith("{") ? trimmed : locator;
	}
	return undefined;
}

function evidenceItems(value: unknown): string[] | undefined {
	const items: string[] = [];
	for (const item of stringItems(value)) {
		const locator = evidenceLocator(item);
		if (locator === undefined) return undefined;
		items.push(locator);
	}
	return items;
}

function draftOutcome(value: unknown): AttemptOutcome | undefined {
	return typeof value === "string" && DRAFT_OUTCOMES[value] === true ? (value as AttemptOutcome) : undefined;
}

function draftMetadataList(value: unknown): string[] | null | undefined {
	if (value === undefined) return undefined;
	if (!Array.isArray(value)) return null;
	const items: string[] = [];
	for (const item of value) {
		if (typeof item !== "string" || item.trim() === "") return null;
		items.push(item.trim());
	}
	return items.length === 0 ? undefined : items;
}

function parseStructuredFacts(
	value: unknown,
	reportEvidence: readonly string[],
): ReportDraftFact[] | undefined {
	if (!Array.isArray(value)) return [];
	const facts: ReportDraftFact[] = [];
	for (const item of value) {
		if (typeof item === "string") {
			const text = textValue(item);
			if (text === undefined) continue;
			if (reportEvidence.length === 0) return undefined;
			facts.push({ text, evidence: [...reportEvidence] });
			continue;
		}
		const fact = objectValue(item);
		if (fact === undefined) continue;
		const text = textValue(fact["text"]);
		if (text === undefined) continue;
		const own = evidenceItems(fact["evidence"]);
		if (own === undefined) return undefined;
		const evidence = own.length > 0 ? own : [...reportEvidence];
		if (evidence.length === 0) return undefined;
		const rawKind = fact["kind"];
		let kind: FactKind | undefined;
		if (rawKind !== undefined) {
			const trimmed = textValue(rawKind);
			if (trimmed === undefined || !(FACT_KINDS as readonly string[]).includes(trimmed)) return undefined;
			kind = trimmed as FactKind;
		}
		const tags = draftMetadataList(fact["tags"]);
		if (tags === null) return undefined;
		const entityRefs = draftMetadataList(fact["entityRefs"]);
		if (entityRefs === null) return undefined;
		facts.push({
			text,
			evidence,
			...(kind === undefined ? {} : { kind }),
			...(tags === undefined ? {} : { tags }),
			...(entityRefs === undefined ? {} : { entityRefs }),
		});
	}
	return facts;
}

function parseDebriefItems(
	value: unknown,
	reportEvidence: readonly string[],
): ReportDraftDebriefItem[] | undefined {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value)) return undefined;
	const items: ReportDraftDebriefItem[] = [];
	for (const raw of value) {
		if (typeof raw === "string") {
			const text = textValue(raw);
			if (text === undefined) return undefined;
			items.push({ text, evidence: [...reportEvidence] });
			continue;
		}
		const item = objectValue(raw);
		if (item === undefined) return undefined;
		const text = textValue(item["text"]);
		if (text === undefined) return undefined;
		const own = evidenceItems(item["evidence"]);
		if (own === undefined) return undefined;
		const evidence = own.length > 0 ? own : [...reportEvidence];
		items.push({ text, evidence });
	}
	return items;
}

/** Undefined means no debrief, null means a malformed debrief. */
function parseDebrief(value: unknown, reportEvidence: readonly string[]): ReportDraftDebrief | null | undefined {
	if (value === undefined || value === null) return undefined;
	const record = objectValue(value);
	if (record === undefined) return null;
	const falsifiedClaims = parseDebriefItems(record["falsifiedClaims"], reportEvidence);
	if (falsifiedClaims === undefined) return null;
	const observedDeltas = parseDebriefItems(record["observedDeltas"], reportEvidence);
	if (observedDeltas === undefined) return null;
	return { falsifiedClaims, observedDeltas };
}

/** Undefined means a malformed entity list; null items are rejected as malformed. */
function parseDraftEntities(
	value: unknown,
	reportEvidence: readonly string[],
): ReportDraftEntity[] | undefined {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value)) return undefined;
	const entities: ReportDraftEntity[] = [];
	for (const raw of value) {
		if (raw === undefined || raw === null) return undefined;
		let parsed: ParsedEntityFields;
		try {
			parsed = parseEntityFields(raw, "entities");
		} catch (error) {
			if (error instanceof AriadneError) return undefined;
			throw error;
		}
		const record = objectValue(raw);
		if (record === undefined) return undefined;
		const own = evidenceItems(record["evidence"]);
		if (own === undefined) return undefined;
		const evidence = own.length > 0 ? own : [...reportEvidence];
		entities.push({
			type: parsed.type,
			key: parsed.key,
			props: parsed.props,
			...(evidence.length === 0 ? {} : { evidence }),
		});
	}
	return entities;
}

function parseStructured(input: ReportDraftInput, payload: Record<string, unknown>): ReportDraft | undefined {
	const outcome = draftOutcome(payload["status"]);
	if (outcome === undefined) return undefined;
	const summary = textValue(payload["summary"]);
	if (summary === undefined) return undefined;
	const evidence = evidenceItems(payload["evidence"]);
	if (evidence === undefined) return undefined;
	const facts = parseStructuredFacts(payload["facts"], evidence);
	if (facts === undefined) return undefined;
	const debrief = parseDebrief(payload["debrief"], evidence);
	if (debrief === null) return undefined;
	const entities = parseDraftEntities(payload["entities"], evidence);
	if (entities === undefined) return undefined;
	return {
		at: input.at,
		outcome,
		summary,
		evidence,
		facts,
		candidateIntents: stringItems(payload["candidateIntents"]),
		...(debrief === undefined ? {} : { debrief }),
		...(entities.length === 0 ? {} : { entities }),
	};
}

function parseStructuredOutput(input: ReportDraftInput, value: unknown): ReportDraft | undefined {
	const outer = objectValue(value);
	if (outer === undefined) return undefined;
	const data = objectValue(outer["data"]);
	return parseStructured(input, data ?? outer);
}

/**
 * Parses a report draft from a Worker's structured output. Free-form prose and
 * malformed input yield undefined.
 */
export function parseReportDraft(input: ReportDraftInput): ReportDraft | undefined {
	if (input.structuredOutput === undefined || input.structuredOutput === null) return undefined;
	return parseStructuredOutput(input, input.structuredOutput);
}

/** True when the task result carries structured output a report draft should be parsed from. */
export function hasReportDraftSource(input: ReportDraftSource): boolean {
	return input.structuredOutput !== undefined && input.structuredOutput !== null;
}

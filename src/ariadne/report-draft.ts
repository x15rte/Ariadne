import type { AttemptOutcome, ReportDraft } from "./ledger";

const DRAFT_OUTCOMES: Record<string, true> = {
	progress: true,
	covered: true,
	refuted: true,
	blocked: true,
	exhausted: true,
};

const ENVELOPE_KEY =
	/^(STATUS|SUMMARY|EVIDENCE|FACTS|SUGGESTED BRANCHES|COVERS|HYPOTHESIS|FALSIFIED_BY|OPEN QUESTIONS)\s*:\s*(.*)$/i;

const LIST_KEYS: Record<string, true> = {
	EVIDENCE: true,
	FACTS: true,
	"SUGGESTED BRANCHES": true,
};

export interface ReportDraftInput {
	structuredOutput?: unknown;
	output?: unknown;
	branchKey: string;
	at: number;
}

export interface ReportDraftSource {
	structuredOutput?: unknown;
	output?: unknown;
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

function parseStructuredFacts(
	value: unknown,
	reportEvidence: readonly string[],
): { text: string; evidence: string[] }[] | undefined {
	if (!Array.isArray(value)) return [];
	const facts: { text: string; evidence: string[] }[] = [];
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
		facts.push({ text, evidence });
	}
	return facts;
}

function parseStructured(input: ReportDraftInput, payload: Record<string, unknown>): ReportDraft | undefined {
	const outcome = draftOutcome(payload["status"]);
	if (outcome === undefined) return undefined;
	const summary = textValue(payload["summary"]);
	if (summary === undefined) return undefined;
	const covers = textValue(payload["covers"]);
	if (covers !== undefined && covers !== input.branchKey) return undefined;
	const evidence = evidenceItems(payload["evidence"]);
	if (evidence === undefined) return undefined;
	const facts = parseStructuredFacts(payload["facts"], evidence);
	if (facts === undefined) return undefined;
	const suggested = stringItems(payload["suggestedBranches"]);
	const candidateIntents = suggested.length > 0 ? suggested : stringItems(payload["candidateIntents"]);
	return {
		at: input.at,
		outcome,
		summary,
		evidence,
		facts,
		candidateIntents,
		...(covers === undefined ? {} : { covers }),
		source: "structured",
	};
}

function parseStructuredOutput(input: ReportDraftInput, value: unknown): ReportDraft | undefined {
	const outer = objectValue(value);
	if (outer === undefined) return undefined;
	const data = objectValue(outer["data"]);
	return parseStructured(input, data ?? outer);
}

function stripBullet(line: string): string {
	return line.replace(/^\s*[-*]\s+/, "").trim();
}

function parseEnvelope(input: ReportDraftInput, output: unknown): ReportDraft | undefined {
	if (typeof output !== "string") return undefined;
	const statuses: string[] = [];
	const summaries: string[] = [];
	const covers: string[] = [];
	const lists: Record<string, string[]> = {
		EVIDENCE: [],
		FACTS: [],
		"SUGGESTED BRANCHES": [],
	};
	let current: string | undefined;
	for (const raw of output.split(/\r?\n/)) {
		const match = ENVELOPE_KEY.exec(raw.trim());
		if (match !== null) {
			const key = (match[1] ?? "").toUpperCase();
			const rest = (match[2] ?? "").trim();
			current = key;
			if (key === "STATUS") statuses.push(rest);
			else if (key === "SUMMARY") summaries.push(rest);
			else if (key === "COVERS") covers.push(rest);
			else if (LIST_KEYS[key] === true) {
				const list = lists[key] ?? [];
				if (rest !== "") list.push(rest);
				lists[key] = list;
			}
			continue;
		}
		if (current === undefined || LIST_KEYS[current] !== true) continue;
		if (raw.trim() === "" || /^#{1,6}\s/.test(raw.trim())) {
			current = undefined;
			continue;
		}
		if (!/^\s*[-*]\s+/.test(raw) && !/^\s{2,}/.test(raw) && !/^(path|cmd|command):/.test(raw.trim())) {
			current = undefined;
			continue;
		}
		lists[current]?.push(stripBullet(raw));
	}
	const outcome = draftOutcome(statuses.at(-1));
	if (outcome === undefined) return undefined;
	const summary = textValue(summaries.at(-1));
	if (summary === undefined) return undefined;
	const cover = covers.at(-1);
	if (cover !== undefined) {
		if (cover === "" || cover !== input.branchKey) return undefined;
	}
	const evidenceLines = lists["EVIDENCE"] ?? [];
	const factLines = lists["FACTS"] ?? [];
	const suggestedLines = lists["SUGGESTED BRANCHES"] ?? [];
	const evidence = evidenceItems(evidenceLines);
	if (evidence === undefined) return undefined;
	const facts: { text: string; evidence: string[] }[] = [];
	for (const line of factLines) {
		const text = stripBullet(line);
		if (text === "") continue;
		if (evidence.length === 0) return undefined;
		facts.push({ text, evidence: [...evidence] });
	}
	return {
		at: input.at,
		outcome,
		summary,
		evidence,
		facts,
		candidateIntents: suggestedLines.map(stripBullet).filter(item => item !== ""),
		...(cover === undefined ? {} : { covers: cover }),
		source: "envelope",
	};
}

/**
 * Parses a report draft from structured output first, then from an explicit
 * envelope in the task output. Free-form prose and malformed input yield undefined.
 */
export function parseReportDraft(input: ReportDraftInput): ReportDraft | undefined {
	if (input.structuredOutput !== undefined && input.structuredOutput !== null) {
		return parseStructuredOutput(input, input.structuredOutput);
	}
	return parseEnvelope(input, input.output);
}

/** True when the task result carries something a report draft should be parsed from. */
export function hasReportDraftSource(input: ReportDraftSource): boolean {
	if (input.structuredOutput !== undefined && input.structuredOutput !== null) return true;
	if (typeof input.output !== "string") return false;
	return /(^|\n)\s*(?:REPORT_ENVELOPE\b|STATUS:)/i.test(input.output);
}

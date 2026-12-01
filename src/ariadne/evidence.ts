import { isAbsolute } from "node:path";
import type { AriadneHost } from "./host";
import { AriadneError } from "./ledger";
import type { EvidenceAssertion, EvidenceCheck } from "./ledger";

export type { EvidenceAssertion, EvidenceCheck } from "./ledger";

export interface ParsedEvidence {
	kind: "path" | "command" | "manifest";
	value: string;
	sha256?: string;
	note?: string;
	check?: EvidenceCheck;
}

export interface VerifyEvidenceOptions {
	/** Maximum size of one hashed regular file. */
	maxBytes?: number;
}

export interface OversizedEvidence {
	path: string;
	size: number;
	maxBytes: number;
}

export interface VerifyEvidenceResult {
	verified: boolean;
	evidence: ParsedEvidence[];
	oversized?: OversizedEvidence;
}

interface HashResult {
	evidence: ParsedEvidence;
	oversized?: OversizedEvidence;
}

interface ExpandResult {
	evidence: ParsedEvidence[];
	oversized?: OversizedEvidence;
}

function assertionRecord(value: unknown, field: string): EvidenceAssertion {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new AriadneError("INVALID_EVIDENCE", `${field} must be an object.`);
	}
	const record = value as Record<string, unknown>;
	const result: EvidenceAssertion = {};
	for (const key of ["exitCode", "stdout", "stderr"] as const) {
		const item = record[key];
		if (item === undefined) continue;
		if (key === "exitCode") {
			if (typeof item !== "number" || !Number.isInteger(item)) {
				throw new AriadneError("INVALID_EVIDENCE", `${field}.exitCode must be an integer.`);
			}
			result.exitCode = item;
		} else {
			if (typeof item !== "string") {
				throw new AriadneError("INVALID_EVIDENCE", `${field}.${key} must be a string.`);
			}
			result[key] = item;
		}
	}
	return result;
}

function parseCheck(text: string, field: string): EvidenceCheck | undefined {
	if (text === "") return undefined;
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		throw new AriadneError("INVALID_EVIDENCE", `${field} has an invalid assertion JSON.`);
	}
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		throw new AriadneError("INVALID_EVIDENCE", `${field} assertion must be an object.`);
	}
	const record = raw as Record<string, unknown>;
	if (record["expect"] === undefined || record["observed"] === undefined) {
		throw new AriadneError("INVALID_EVIDENCE", `${field} assertion needs expect and observed.`);
	}
	return {
		expect: assertionRecord(record["expect"], `${field}.expect`),
		observed: assertionRecord(record["observed"], `${field}.observed`),
	};
}

/** Normalize one evidence line; a bare absolute path becomes `path:`. */
export function parseEvidenceLine(line: string, field: string): ParsedEvidence {
	const value = line.trim();
	if (value === "") throw new AriadneError("INVALID_EVIDENCE", `${field} is empty.`);
	if (value.startsWith("path:")) {
		const path = value.slice("path:".length).trim();
		if (path === "") throw new AriadneError("INVALID_EVIDENCE", `${field} has an empty path.`);
		return { kind: "path", value: path };
	}
	if (value.startsWith("manifest:")) {
		const path = value.slice("manifest:".length).trim();
		if (path === "") throw new AriadneError("INVALID_EVIDENCE", `${field} has an empty manifest.`);
		return { kind: "manifest", value: path };
	}
	if (value.startsWith("cmd:") || value.startsWith("command:")) {
		const separator = value.indexOf("=>");
		const command = (separator === -1
			? value.slice(value.indexOf(":") + 1)
			: value.slice(value.indexOf(":") + 1, separator)
		).trim();
		if (command === "") throw new AriadneError("INVALID_EVIDENCE", `${field} has an empty command.`);
		const tail = separator === -1 ? "" : value.slice(separator + 2).trim();
		const check = tail.startsWith("{") ? parseCheck(tail, field) : undefined;
		return { kind: "command", value: command, ...(check === undefined ? {} : { check }) };
	}
	if (isAbsolute(value)) return { kind: "path", value };
	throw new AriadneError(
		"INVALID_EVIDENCE",
		`${field} must be an absolute path, path:<...>, manifest:<...>, or cmd:<...> with an optional => assertion.`,
	);
}

function assertionPassed(check: EvidenceCheck): boolean {
	const { expect, observed } = check;
	if (expect.exitCode !== undefined && expect.exitCode !== observed.exitCode) return false;
	if (expect.stdout !== undefined && !(observed.stdout ?? "").includes(expect.stdout)) return false;
	if (expect.stderr !== undefined && !(observed.stderr ?? "").includes(expect.stderr)) return false;
	return true;
}

async function hashFile(
	host: AriadneHost,
	path: string,
	options: VerifyEvidenceOptions,
): Promise<HashResult> {
	const stat = host.fs.stat(path);
	if (!stat.exists) return { evidence: { kind: "path", value: path, note: "missing" } };
	if (!stat.isFile) return { evidence: { kind: "path", value: path, note: "not a file" } };
	if (options.maxBytes !== undefined && stat.size > options.maxBytes) {
		return {
			evidence: { kind: "path", value: path, note: "too large" },
			oversized: { path, size: stat.size, maxBytes: options.maxBytes },
		};
	}
	return { evidence: { kind: "path", value: path, sha256: await host.fs.hash(path) } };
}

async function expandDirectory(
	host: AriadneHost,
	path: string,
	options: VerifyEvidenceOptions,
): Promise<ExpandResult> {
	const entries = host.fs.list(path);
	const files = entries.filter(entry => host.fs.stat(entry).isFile);
	if (files.length === 0) {
		return { evidence: [{ kind: "path", value: path, note: "empty directory" }] };
	}
	const expanded: ParsedEvidence[] = [];
	let oversized: OversizedEvidence | undefined;
	for (const file of files) {
		const result = await hashFile(host, file, options);
		expanded.push(result.evidence);
		oversized ??= result.oversized;
	}
	return { evidence: expanded, ...(oversized === undefined ? {} : { oversized }) };
}

async function expandManifest(
	host: AriadneHost,
	path: string,
	options: VerifyEvidenceOptions,
): Promise<ExpandResult> {
	const stat = host.fs.stat(path);
	if (!stat.exists) return { evidence: [{ kind: "manifest", value: path, note: "missing" }] };
	if (!stat.isFile) return { evidence: [{ kind: "manifest", value: path, note: "not a file" }] };
	const content = await host.fs.read(path);
	const files = content
		.split(/\r?\n/)
		.map(line => line.trim())
		.filter(line => line !== "");
	if (files.length === 0) return { evidence: [{ kind: "manifest", value: path, note: "empty" }] };
	const expanded: ParsedEvidence[] = [];
	let oversized: OversizedEvidence | undefined;
	for (const file of files) {
		const result = await hashFile(host, file, options);
		expanded.push(result.evidence);
		oversized ??= result.oversized;
	}
	return { evidence: expanded, ...(oversized === undefined ? {} : { oversized }) };
}

/** Verify path/manifest evidence recursively and command assertions without executing. */
export async function verifyEvidence(
	host: AriadneHost,
	items: readonly ParsedEvidence[],
	options: VerifyEvidenceOptions = {},
): Promise<VerifyEvidenceResult> {
	const evidence: ParsedEvidence[] = [];
	let hashed = false;
	let missing = false;
	let assertionFailed = false;
	let oversized: OversizedEvidence | undefined;

	const collect = (expanded: ExpandResult): void => {
		evidence.push(...expanded.evidence);
		oversized ??= expanded.oversized;
		for (const entry of expanded.evidence) {
			if (entry.sha256 !== undefined) hashed = true;
			if (entry.note !== undefined && entry.note !== "too large") missing = true;
		}
	};

	for (const item of items) {
		if (item.kind === "command") {
			evidence.push(item);
			if (item.check !== undefined && !assertionPassed(item.check)) assertionFailed = true;
			continue;
		}
		if (item.kind === "manifest") {
			collect(await expandManifest(host, item.value, options));
			continue;
		}
		const stat = host.fs.stat(item.value);
		if (stat.exists && stat.isDirectory) {
			collect(await expandDirectory(host, item.value, options));
			continue;
		}
		const result = await hashFile(host, item.value, options);
		evidence.push(result.evidence);
		oversized ??= result.oversized;
		if (result.evidence.sha256 !== undefined) hashed = true;
		if (result.evidence.note !== undefined && result.evidence.note !== "too large") missing = true;
	}
	return {
		verified: hashed && !missing && !assertionFailed && oversized === undefined,
		evidence,
		...(oversized === undefined ? {} : { oversized }),
	};
}

import type { UsageRecord } from "./ledger";

export interface SettledTaskResult {
	agentId: string;
	usage?: UsageRecord;
	structuredOutput?: unknown;
	patchPath?: string;
	branchName?: string;
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function finiteNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function textValue(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function costTotal(value: unknown): number | undefined {
	const direct = finiteNumber(value);
	if (direct !== undefined) return direct;
	const record = objectValue(value);
	if (record === undefined) return undefined;
	const total = finiteNumber(record["total"]);
	if (total !== undefined) return total;
	const cost = objectValue(record["cost"]);
	return cost === undefined ? undefined : finiteNumber(cost["total"]);
}

export function normalizeSettledTaskResult(record: Record<string, unknown>): SettledTaskResult | undefined {
	const agentId = textValue(record["id"]);
	if (agentId === undefined) return undefined;
	const tokens = finiteNumber(record["tokens"]);
	const requests = finiteNumber(record["requests"]);
	const durationMs = finiteNumber(record["durationMs"]);
	const model = textValue(record["resolvedModel"]) ?? textValue(record["resolvedModelIdentity"]);
	const cost = costTotal(record["cost"]) ?? costTotal(record["usage"]);
	const usage: UsageRecord = {
		...(tokens === undefined ? {} : { tokens }),
		...(requests === undefined ? {} : { requests }),
		...(durationMs === undefined ? {} : { durationMs }),
		...(model === undefined ? {} : { model }),
		...(cost === undefined ? {} : { cost }),
	};
	const patchPath = textValue(record["patchPath"]);
	const branchName = textValue(record["branchName"]);
	return {
		agentId,
		...(Object.keys(usage).length === 0 ? {} : { usage }),
		structuredOutput: record["structuredOutput"],
		...(patchPath === undefined ? {} : { patchPath }),
		...(branchName === undefined ? {} : { branchName }),
	};
}

import type { Branch, UsageRecord } from "./ledger";

export interface UsageTotal {
	tokens?: number;
	requests?: number;
	durationMs?: number;
	cost?: number;
}

export function formatUsage(usage: UsageRecord | undefined): string {
	if (usage === undefined) return "unknown";
	const parts: string[] = [];
	if (usage.tokens !== undefined) parts.push(`tokens=${usage.tokens}`);
	if (usage.requests !== undefined) parts.push(`requests=${usage.requests}`);
	if (usage.durationMs !== undefined) parts.push(`durationMs=${usage.durationMs}`);
	if (usage.model !== undefined) parts.push(`model=${usage.model}`);
	if (usage.cost !== undefined) parts.push(`cost=$${usage.cost}`);
	return parts.length === 0 ? "unknown" : parts.join(" ");
}

export function formatUsageTotal(total: UsageTotal): string {
	const parts: string[] = [];
	if (total.tokens !== undefined) parts.push(`tokens=${total.tokens}`);
	if (total.requests !== undefined) parts.push(`requests=${total.requests}`);
	if (total.durationMs !== undefined) parts.push(`durationMs=${total.durationMs}`);
	if (total.cost !== undefined) parts.push(`cost=$${total.cost}`);
	return parts.length === 0 ? "none" : parts.join(" ");
}

/**
 * Sums one usage record per spawn. A branch without a spawn is a legacy branch,
 * so its attempt usages are counted instead of being dropped.
 */
export function campaignUsage(branches: readonly Branch[]): UsageTotal {
	const total: UsageTotal = {};
	const add = (usage: UsageRecord | undefined): void => {
		if (usage === undefined) return;
		if (usage.tokens !== undefined) total.tokens = (total.tokens ?? 0) + usage.tokens;
		if (usage.requests !== undefined) total.requests = (total.requests ?? 0) + usage.requests;
		if (usage.durationMs !== undefined) total.durationMs = (total.durationMs ?? 0) + usage.durationMs;
		if (usage.cost !== undefined) total.cost = (total.cost ?? 0) + usage.cost;
	};
	for (const branch of branches) {
		if (branch.spawn !== undefined) {
			add(branch.spawn.usage);
			continue;
		}
		for (const attempt of branch.attempts) add(attempt.usage);
	}
	return total;
}

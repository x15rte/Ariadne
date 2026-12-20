import type { Attempt, Branch, Budget, UsageRecord } from "./ledger";

export interface UsageTotal {
	tokens?: number;
	requests?: number;
	durationMs?: number;
	cost?: number;
	partial?: boolean;
}

export function formatCost(cost: number): string {
	const text = cost
		.toFixed(4)
		.replace(/0+$/u, "")
		.replace(/\.$/u, "");
	return `$${text === "" ? "0" : text}`;
}

export function formatUsage(usage: UsageRecord | undefined, includeModel = true): string {
	if (usage === undefined) return "unknown";
	const parts: string[] = [];
	if (usage.tokens !== undefined) parts.push(`tokens=${usage.tokens}`);
	if (usage.requests !== undefined) parts.push(`requests=${usage.requests}`);
	if (usage.durationMs !== undefined) parts.push(`durationMs=${usage.durationMs}`);
	if (includeModel && usage.model !== undefined) parts.push(`model=${usage.model}`);
	if (usage.cost !== undefined) parts.push(`cost=${formatCost(usage.cost)}`);
	return parts.length === 0 ? "unknown" : parts.join(" ");
}

export function formatUsageTotal(total: UsageTotal): string {
	const parts: string[] = [];
	if (total.tokens !== undefined) parts.push(`tokens=${total.tokens}`);
	if (total.requests !== undefined) parts.push(`requests=${total.requests}`);
	if (total.durationMs !== undefined) parts.push(`durationMs=${total.durationMs}`);
	if (total.cost !== undefined) parts.push(`cost=${formatCost(total.cost)}`);
	const text = parts.length === 0 ? "none" : parts.join(" ");
	return total.partial === true ? `${text} (partial)` : text;
}

export interface UsageBudgetOverrun {
	field: "maxTokens" | "maxCost";
	used: number;
	cap: number;
}

export function usageBudgetOverruns(
	budget: Pick<Budget, "maxTokens" | "maxCost">,
	usage: UsageTotal,
): UsageBudgetOverrun[] {
	const overruns: UsageBudgetOverrun[] = [];
	if (budget.maxTokens !== undefined && usage.tokens !== undefined && usage.tokens >= budget.maxTokens) {
		overruns.push({ field: "maxTokens", used: usage.tokens, cap: budget.maxTokens });
	}
	if (budget.maxCost !== undefined && usage.cost !== undefined && usage.cost >= budget.maxCost) {
		overruns.push({ field: "maxCost", used: usage.cost, cap: budget.maxCost });
	}
	return overruns;
}

export function hasAttemptUsage(branch: Branch): boolean {
	return branch.attempts.some(attempt => attempt.usage !== undefined);
}

/** Attaches a settled usage record to the attempt that existed at settlement. */
export function attachUsageToLastAttempt(branch: Branch, usage: UsageRecord): Attempt[] {
	if (branch.attempts.length === 0 || hasAttemptUsage(branch)) return branch.attempts;
	return branch.attempts.map((attempt, index) =>
		index === branch.attempts.length - 1
			? {
					...attempt,
					usage,
					...(attempt.model === undefined && usage.model !== undefined ? { model: usage.model } : {}),
				}
			: attempt,
	);
}

/** Sums one usage record per spawn, so copied Attempt usage never double-counts. */
export function campaignUsage(branches: readonly Branch[]): UsageTotal {
	const total: UsageTotal = {};
	let partial = false;
	for (const branch of branches) {
		if (branch.spawn === undefined) continue;
		const usage = branch.spawn.usage;
		if (usage === undefined) {
			partial = true;
			continue;
		}
		if (
			usage.tokens === undefined ||
			usage.requests === undefined ||
			usage.durationMs === undefined ||
			usage.cost === undefined
		) {
			partial = true;
		}
		if (usage.tokens !== undefined) total.tokens = (total.tokens ?? 0) + usage.tokens;
		if (usage.requests !== undefined) total.requests = (total.requests ?? 0) + usage.requests;
		if (usage.durationMs !== undefined) total.durationMs = (total.durationMs ?? 0) + usage.durationMs;
		if (usage.cost !== undefined) total.cost = (total.cost ?? 0) + usage.cost;
	}
	return partial ? { ...total, partial: true } : total;
}

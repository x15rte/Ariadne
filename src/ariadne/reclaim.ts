import type { Campaign } from "./campaign";
import { branchLiveness, isStale } from "./coverage";
import type { AriadneHost } from "./host";
import { isLive, type Branch } from "./ledger";
import { hasAttemptUsage } from "./usage";

export const RECLAIM_SUMMARY = "auto-reclaimed: lease expired";

const inFlight = new WeakMap<Campaign, Promise<void>>();

/** Closes a live branch as blocked, copying spawn model/tier and unclaimed usage. */
export function closeBlockedBranch(branch: Branch, now: number, disposition: string): Branch {
	const spawn = branch.spawn;
	return {
		...branch,
		status: "blocked",
		disposition,
		updatedAt: now,
		leaseUntil: 0,
		attempts: [
			...branch.attempts,
			{
				at: now,
				angle: branch.angle,
				outcome: "blocked",
				summary: disposition,
				facts: [],
				evidence: [],
				candidateIntents: [],
				...(spawn?.model === undefined ? {} : { model: spawn.model }),
				...(spawn?.tier === undefined ? {} : { tier: spawn.tier }),
				...(spawn?.usage !== undefined && !hasAttemptUsage(branch) ? { usage: spawn.usage } : {}),
			},
		],
	};
}

async function reclaimOnce(host: AriadneHost, campaign: Campaign): Promise<void> {
	const config = campaign.config();
	if (!config.autoReclaim || config.staleAfterMs === undefined) return;
	const initial = campaign.state();
	if (!initial.mode) return;
	const staleIds = Object.values(initial.branches)
		.filter(isLive)
		.filter(branch => isStale(branch, host.now(), config.staleAfterMs))
		.map(branch => branch.id);

	for (const id of staleIds) {
		const before = campaign.state().branches[id];
		if (before === undefined || !isLive(before) || !isStale(before, host.now(), config.staleAfterMs)) {
			continue;
		}
		if (branchLiveness(before, host.agents.list()) === "active") {
			const agentId = before.spawn?.agentId;
			if (agentId === undefined) continue;
			try {
				await host.agents.kill(agentId);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				host.ui.notify(`Ariadne: could not reclaim ${before.id}: ${message}`, "warning");
				continue;
			}
			const afterKill = campaign.state().branches[id];
			if (afterKill === undefined || !isLive(afterKill) || !isStale(afterKill, host.now(), config.staleAfterMs)) {
				continue;
			}
			campaign.append({ type: "attempt", branch: closeBlockedBranch(afterKill, host.now(), RECLAIM_SUMMARY) });
			continue;
		}
		campaign.append({ type: "attempt", branch: closeBlockedBranch(before, host.now(), RECLAIM_SUMMARY) });
	}
}

/** Closes stale live branches when autoReclaim is enabled. Never opens a replacement. */
export function reclaimStale(host: AriadneHost, campaign: Campaign): Promise<void> {
	const pending = inFlight.get(campaign);
	if (pending !== undefined) return pending;
	const run = reclaimOnce(host, campaign).finally(() => {
		inFlight.delete(campaign);
	});
	inFlight.set(campaign, run);
	return run;
}

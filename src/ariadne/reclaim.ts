import type { Campaign } from "./campaign";
import { isStale } from "./coverage";
import type { AriadneHost } from "./host";
import { isLive, type Attempt, type Branch } from "./ledger";
import { hasAttemptUsage } from "./usage";

export const RECLAIM_SUMMARY = "auto-reclaimed: lease expired";

function isRunning(host: AriadneHost, branch: Branch): boolean {
	if (branch.spawn === undefined) return false;
	const agent = host.agents.list().find(item => item.id === branch.spawn?.agentId);
	return agent?.status === "running" && agent.running !== false;
}

function reclaimAttempt(branch: Branch, now: number): Attempt {
	const spawn = branch.spawn;
	return {
		at: now,
		angle: branch.angle,
		outcome: "blocked",
		summary: RECLAIM_SUMMARY,
		facts: [],
		evidence: [],
		candidateIntents: [],
		...(spawn?.model === undefined ? {} : { model: spawn.model }),
		...(spawn?.tier === undefined ? {} : { tier: spawn.tier }),
		...(spawn?.usage !== undefined && !hasAttemptUsage(branch) ? { usage: spawn.usage } : {}),
	};
}

function reclaimedBranch(branch: Branch, now: number): Branch {
	return {
		...branch,
		status: "blocked",
		disposition: RECLAIM_SUMMARY,
		updatedAt: now,
		leaseUntil: 0,
		attempts: [...branch.attempts, reclaimAttempt(branch, now)],
	};
}

/** Closes stale live branches when autoReclaim is enabled. Never opens a replacement. */
export async function reclaimStale(host: AriadneHost, campaign: Campaign): Promise<void> {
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
		if (isRunning(host, before)) {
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
			campaign.append({ type: "attempt", branch: reclaimedBranch(afterKill, host.now()) });
			continue;
		}
		campaign.append({ type: "attempt", branch: reclaimedBranch(before, host.now()) });
	}
}

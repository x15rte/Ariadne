import type { Campaign } from "./campaign";
import type { AriadneHost } from "./host";
import { isClaimExpired, isLive, lostClaim } from "./ledger";

const inFlight = new WeakMap<Campaign, Promise<void>>();

async function reclaimOnce(host: AriadneHost, campaign: Campaign): Promise<void> {
	const config = campaign.config();
	if (!config.autoReclaim) return;
	const initial = campaign.state();
	if (!initial.mode) return;
	const now = host.now();
	const expiredIds = Object.values(initial.branches)
		.filter(isLive)
		.filter(branch => branch.claim !== undefined && isClaimExpired(branch.claim, now))
		.map(branch => branch.id);

	for (const id of expiredIds) {
		const before = campaign.state().branches[id];
		if (before === undefined || !isLive(before) || before.claim === undefined) continue;
		if (!isClaimExpired(before.claim, now)) continue;
		const claim = lostClaim(before.claim, now, "claim expired");
		const branch = { ...before, claim, leaseUntil: 0, updatedAt: now };
		campaign.append({ type: "claim", branch, claim });
	}
}

/** Marks expired claims lost when autoReclaim is enabled. Never kills a worker or opens a replacement. */
export function reclaimStale(host: AriadneHost, campaign: Campaign): Promise<void> {
	const pending = inFlight.get(campaign);
	if (pending !== undefined) return pending;
	const run = reclaimOnce(host, campaign).finally(() => {
		inFlight.delete(campaign);
	});
	inFlight.set(campaign, run);
	return run;
}

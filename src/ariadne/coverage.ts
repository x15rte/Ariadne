import type {
	Attempt,
	AriadneState,
	Branch,
	CoverageKey,
} from "./ledger";
import type { AgentLiveness } from "./types";
import { isLive, isVerified } from "./ledger";

export type LivenessState = "none" | "running" | "orphaned" | "quiet";

export interface CoverageCell {
	key: CoverageKey;
	required: boolean;
	state: "covered" | "live" | "frontier";
	branchId?: string;
	superseded: string[];
	marker?: "untried" | "retry";
	priorBranches: string[];
	attempts: number;
	independentAttempts: number;
	unverifiedCover?: string;
}

export interface CoverageCounts {
	covered: number;
	required: number;
	live: number;
	frontier: number;
	/** Claimed branches not counted as running, orphaned, or quiet: open or checkpointed. */
	owned: number;
	/** Claimed branches with a running worker. */
	running: number;
	orphaned: number;
	quiet: number;
}

export interface CoverageProjection {
	cells: CoverageCell[];
	counts: CoverageCounts;
}

export function branchLiveness(
	branch: Branch,
	agents: readonly AgentLiveness[],
): LivenessState {
	if (!isLive(branch)) return "none";
	if (branch.status === "open" || branch.status === "checkpointed") return "none";
	if (branch.spawn === undefined) return "orphaned";
	const agent = agents.find(item => item.id === branch.spawn?.agentId);
	if (agent === undefined || agent.status === "aborted") return "orphaned";
	if (agent.status === "running" && agent.running === false) return "orphaned";
	if (agent.status === "running") return "running";
	if (agent.status === "idle" || agent.status === "parked") return "quiet";
	return "none";
}

export function isStale(branch: Branch, now: number, staleAfterMs: number | undefined): boolean {
	return staleAfterMs !== undefined && branch.leaseUntil > 0 && now > branch.leaseUntil;
}

export function attemptsForKey(state: AriadneState, keyId: string): Attempt[] {
	return Object.values(state.branches)
		.filter(branch => branch.covers === keyId)
		.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
		.flatMap(branch => branch.attempts);
}

export function independentAttemptCount(attempts: readonly Attempt[]): number {
	const seen = new Set<string>();
	for (const attempt of attempts) seen.add(attempt.angle.trim().toLowerCase());
	return seen.size;
}

/** Delivered outcomes only: a progress checkpoint is not an attempt. */
export function deliveredAttempts(attempts: readonly Attempt[]): Attempt[] {
	return attempts.filter(attempt => attempt.outcome !== "progress" && attempt.outcome !== "paused");
}

export function duplicateAngles(attempts: readonly Attempt[]): string[] {
	const seen = new Set<string>();
	const duplicates = new Set<string>();
	for (const attempt of attempts) {
		const angle = attempt.angle.trim().toLowerCase();
		if (seen.has(angle)) duplicates.add(angle);
		else seen.add(angle);
	}
	return [...duplicates];
}

export function projectCoverage(state: AriadneState, agents: readonly AgentLiveness[]): CoverageProjection {
	const keys = state.contract?.covers ?? [];
	const cells: CoverageCell[] = [];
	let covered = 0;
	let live = 0;
	let frontier = 0;
	for (const key of keys) {
		const branches = Object.values(state.branches)
			.filter(branch => branch.covers === key.id)
			.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
		const verified = branches.filter(isVerified);
		const liveOwners = branches.filter(isLive);
		const unverified = branches.filter(branch => branch.status === "covered" && !branch.verified);
		const attempts = branches.flatMap(branch => branch.attempts);
		const independent = independentAttemptCount(attempts);
		const terminal = branches.filter(branch => !isLive(branch)).map(branch => branch.id);
		if (verified.length > 0) {
			covered += 1;
			cells.push({
				key,
				required: key.required,
				state: "covered",
				...(verified[0] === undefined ? {} : { branchId: verified[0].id }),
				superseded: verified.slice(1).map(branch => branch.id),
				priorBranches: terminal,
				attempts: attempts.length,
				independentAttempts: independent,
			});
			continue;
		}
		if (liveOwners.length > 0) {
			live += 1;
			cells.push({
				key,
				required: key.required,
				state: "live",
				...(liveOwners[0] === undefined ? {} : { branchId: liveOwners[0].id }),
				superseded: [],
				priorBranches: terminal,
				attempts: attempts.length,
				independentAttempts: independent,
				...(unverified[0] === undefined ? {} : { unverifiedCover: unverified[0].id }),
			});
			continue;
		}
		frontier += 1;
		cells.push({
			key,
			required: key.required,
			state: "frontier",
			superseded: [],
			marker: attempts.length === 0 ? "untried" : "retry",
			priorBranches: terminal,
			attempts: attempts.length,
			independentAttempts: independent,
			...(unverified[0] === undefined ? {} : { unverifiedCover: unverified[0].id }),
		});
	}

	const liveBranches = Object.values(state.branches).filter(isLive);
	let owned = 0;
	let running = 0;
	let orphaned = 0;
	let quiet = 0;
	for (const branch of liveBranches) {
		const liveness = branchLiveness(branch, agents);
		if (liveness === "none") owned += 1;
		if (liveness === "running") running += 1;
		if (liveness === "orphaned") orphaned += 1;
		if (liveness === "quiet") quiet += 1;
	}
	return {
		cells,
		counts: {
			covered,
			required: keys.filter(key => key.required).length,
			live,
			frontier,
			owned,
			running,
			orphaned,
			quiet,
		},
	};
}

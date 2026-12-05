import type { AriadneConfig } from "./config";
import type { CoverageCell, CoverageProjection } from "./coverage";
import {
	attemptsForKey,
	branchLiveness,
	deliveredAttempts,
	duplicateAngles,
	independentAttemptCount,
	projectCoverage,
} from "./coverage";
import type { AriadneState, Branch, CoverageKey } from "./ledger";
import { effectiveBudget, effectiveMinAttempts, isLive, isVerified } from "./ledger";
import { repeatedModelWarnings } from "./models";
import type { AgentLiveness } from "./types";

export interface SealFinding {
	code: string;
	message: string;
	key?: string;
	branchId?: string;
}

export type FindingSeverity = "blocker" | "warning";

/** Structured payload the Board uses to format its attention line. */
export interface FindingData {
	model?: string;
	overruns?: readonly string[];
	limit?: { used: number; cap: number };
	note?: string;
}

export interface HealthFinding extends SealFinding {
	severity: FindingSeverity;
	/** Board-only findings are projected to attention lines but excluded from the Seal. */
	sealed: boolean;
	data?: FindingData;
}

export interface FindingCollector<T extends SealFinding = SealFinding> {
	readonly findings: T[];
	add(finding: T): void;
}

/** Collects findings in insertion order, dropping exact duplicates. */
export function createFindingCollector<T extends SealFinding = SealFinding>(): FindingCollector<T> {
	const findings: T[] = [];
	const seen = new Set<string>();
	return {
		findings,
		add(finding: T): void {
			const id = `${finding.code}\u0000${finding.key ?? ""}\u0000${finding.branchId ?? ""}\u0000${finding.message}`;
			if (seen.has(id)) return;
			seen.add(id);
			findings.push(finding);
		},
	};
}

export function toSealFinding(finding: HealthFinding): SealFinding {
	return {
		code: finding.code,
		message: finding.message,
		...(finding.key === undefined ? {} : { key: finding.key }),
		...(finding.branchId === undefined ? {} : { branchId: finding.branchId }),
	};
}

export interface AttemptsSummary {
	attempts: number;
	independentAttempts: number;
}

export interface FindingScan {
	coverage: CoverageProjection;
	branches: Branch[];
	attemptsByKey: Record<string, AttemptsSummary>;
	retiredRequired: ReadonlyMap<string, CoverageKey>;
	requiredVerified: boolean;
	requiredSatisfied: boolean;
	retiredUnproven: number;
	findings: HealthFinding[];
}

export interface FindingScanInput {
	state: AriadneState;
	config: AriadneConfig;
	agents: readonly AgentLiveness[];
	now: number;
	extraWarnings?: readonly SealFinding[];
}

/**
 * Milliseconds a live branch has shown no visible progress past the stall threshold.
 * Undefined when the branch is not running or the threshold is not configured.
 */
export function stalledForMs(
	branch: Branch,
	agents: readonly AgentLiveness[],
	now: number,
	staleAfterMs: number | undefined,
): number | undefined {
	if (staleAfterMs === undefined) return undefined;
	if (branchLiveness(branch, agents) !== "running") return undefined;
	const last = branch.checkpoint?.stageChangedAt ?? branch.updatedAt;
	const idle = now - last;
	return idle > staleAfterMs ? idle : undefined;
}

export function budgetOverruns(
	state: AriadneState,
	config: AriadneConfig,
	now: number,
): string[] {
	const budget = effectiveBudget(state, config);
	const branches = Object.values(state.branches);
	const overruns: string[] = [];
	if (budget.maxBranches !== undefined && branches.length > budget.maxBranches) {
		overruns.push(`branches ${branches.length} > ${budget.maxBranches}`);
	}
	if (budget.maxAttemptsPerKey !== undefined) {
		const cap = budget.maxAttemptsPerKey;
		const keyIds = new Set<string>();
		for (const key of state.contract?.covers ?? []) keyIds.add(key.id);
		for (const entry of state.retired) keyIds.add(entry.key.id);
		for (const branch of branches) keyIds.add(branch.covers);
		for (const intent of Object.values(state.intents)) {
			if (intent.key !== undefined) keyIds.add(intent.key);
		}
		const reached: string[] = [];
		for (const keyId of [...keyIds].sort((a, b) => a.localeCompare(b))) {
			if (keyId === "") continue;
			const count = deliveredAttempts(attemptsForKey(state, keyId)).length;
			if (count >= cap) reached.push(`${keyId} ${count}`);
		}
		if (reached.length > 0) {
			overruns.push(`delivered attempts per key (${reached.join(", ")}) >= ${cap}`);
		}
	}
	if (budget.maxWallClockMs !== undefined) {
		const elapsed = now - (state.contractStartedAt ?? state.createdAt);
		if (elapsed > budget.maxWallClockMs) {
			overruns.push(`wall clock ${elapsed}ms > ${budget.maxWallClockMs}ms`);
		}
	}
	if (config.maxActiveBranches !== undefined) {
		const liveCount = branches.filter(isLive).length;
		if (liveCount > config.maxActiveBranches) {
			overruns.push(`live branches ${liveCount} > ${config.maxActiveBranches}`);
		}
	}
	return overruns;
}

const ATTENTION_ORDER = [
	"UNVERIFIED_COVER",
	"ORPHANED_BRANCH",
	"QUIET_BRANCH",
	"CLAIM_LOST",
	"CROSSCHECK_CONFLICT",
	"STALLED_BRANCH",
	"MISSING_DISPOSITION",
	"DUPLICATE_ANGLE",
	"REPEATED_MODEL",
	"COVER_AND_LIVE",
	"EVIDENCE_TOO_LARGE",
	"CHAIR_ATTENTION",
	"ACTIVE_BRANCH_LIMIT",
	"BUDGET_OVERRUN",
	"CORRUPTION",
	"REPLAY_WARNING",
] as const;

function attentionLine(finding: HealthFinding): string | undefined {
	switch (finding.code) {
		case "UNVERIFIED_COVER":
			if (finding.key === undefined || finding.branchId === undefined) return undefined;
			return `UNVERIFIED_COVER key=${finding.key} branch=${finding.branchId}`;
		case "ORPHANED_BRANCH":
			return finding.branchId === undefined ? undefined : `ORPHANED_BRANCH branch=${finding.branchId}`;
		case "QUIET_BRANCH":
			return finding.branchId === undefined ? undefined : `QUIET_BRANCH branch=${finding.branchId}`;
		case "CLAIM_LOST":
			return finding.branchId === undefined ? undefined : `CLAIM_LOST branch=${finding.branchId}`;
		case "CROSSCHECK_CONFLICT":
			return finding.branchId === undefined
				? undefined
				: `CROSSCHECK_CONFLICT branch=${finding.branchId}`;
		case "STALLED_BRANCH":
			return finding.branchId === undefined ? undefined : `STALLED_BRANCH branch=${finding.branchId}`;
		case "MISSING_DISPOSITION":
			return finding.branchId === undefined
				? undefined
				: `MISSING_DISPOSITION branch=${finding.branchId}`;
		case "DUPLICATE_ANGLE":
			return finding.key === undefined ? undefined : `DUPLICATE_ANGLE key=${finding.key}`;
		case "REPEATED_MODEL": {
			const model = finding.data?.model;
			if (finding.key === undefined || model === undefined) return undefined;
			return `REPEATED_MODEL key=${finding.key} model=${model}`;
		}
		case "COVER_AND_LIVE":
			if (finding.key === undefined || finding.branchId === undefined) return undefined;
			return `COVER_AND_LIVE key=${finding.key} branch=${finding.branchId}`;
		case "EVIDENCE_TOO_LARGE":
			return finding.data?.note;
		case "CHAIR_ATTENTION":
			return finding.data?.note;
		case "ACTIVE_BRANCH_LIMIT": {
			const limit = finding.data?.limit;
			if (limit === undefined) return undefined;
			return `ACTIVE_BRANCH_LIMIT ${limit.used} > ${limit.cap}`;
		}
		case "BUDGET_OVERRUN": {
			const overruns = finding.data?.overruns;
			if (overruns === undefined || overruns.length === 0) return undefined;
			return `BUDGET_OVERRUN ${overruns.join("; ")}`;
		}
		case "CORRUPTION":
			return `CORRUPTION ${finding.message}`;
		case "REPLAY_WARNING":
			return `REPLAY_WARNING ${finding.message}`;
		default:
			return undefined;
	}
}

/** Board attention lines in the Board's order, with duplicate lines removed. */
export function attentionLines(findings: readonly HealthFinding[]): string[] {
	const lines: string[] = [];
	for (const code of ATTENTION_ORDER) {
		for (const finding of findings) {
			if (finding.code !== code) continue;
			const line = attentionLine(finding);
			if (line !== undefined) lines.push(line);
		}
	}
	return [...new Set(lines)];
}

export function scanFindings(input: FindingScanInput): FindingScan {
	const { state, config, agents, now } = input;
	const contract = state.contract;
	const keys = contract?.covers ?? [];
	const requiredKeys = keys.filter(key => key.required);
	const coverage = projectCoverage(state, agents);
	const branches = Object.values(state.branches).sort(
		(a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
	);

	const agentsById = new Map<string, AgentLiveness>();
	for (const agent of agents) agentsById.set(agent.id, agent);

	const retiredIds = new Set(state.retiredKeys);
	const retiredRequired = new Map<string, CoverageKey>();
	for (const entry of state.retired) {
		if (entry.key.required) retiredRequired.set(entry.key.id, entry.key);
	}
	for (const key of requiredKeys) {
		if (retiredIds.has(key.id) && !retiredRequired.has(key.id)) {
			retiredRequired.set(key.id, key);
		}
	}

	const attemptsByKey: Record<string, AttemptsSummary> = {};
	for (const key of keys) {
		const attempts = attemptsForKey(state, key.id);
		attemptsByKey[key.id] = {
			attempts: attempts.length,
			independentAttempts: independentAttemptCount(attempts),
		};
	}

	const blockers = createFindingCollector<HealthFinding>();
	const warnings = createFindingCollector<HealthFinding>();
	const boardOnly: HealthFinding[] = [];
	const block = (finding: SealFinding, data?: FindingData): void => {
		blockers.add({
			...finding,
			severity: "blocker",
			sealed: true,
			...(data === undefined ? {} : { data }),
		});
	};
	const warn = (finding: SealFinding, data?: FindingData): void => {
		warnings.add({
			...finding,
			severity: "warning",
			sealed: true,
			...(data === undefined ? {} : { data }),
		});
	};
	const board = (finding: SealFinding, data?: FindingData): void => {
		boardOnly.push({
			...finding,
			severity: "warning",
			sealed: false,
			...(data === undefined ? {} : { data }),
		});
	};

	if (state.corruption !== undefined) {
		block({ code: "CORRUPTION", message: state.corruption });
	}
	if (contract === undefined) {
		block({ code: "NO_CONTRACT", message: "No contract exists for this campaign." });
	} else {
		if (keys.length === 0) {
			block({ code: "NO_KEYS", message: "The contract declares no coverage keys." });
		}
		if (requiredKeys.length === 0) {
			block({ code: "NO_REQUIRED", message: "The contract declares no required coverage keys." });
		}
	}

	const orderedIntents = Object.values(state.intents).sort(
		(a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
	);
	for (const intent of orderedIntents) {
		const key = intent.key === undefined ? {} : { key: intent.key };
		if (intent.status === "open") {
			block({
				code: "OPEN_INTENT",
				message: `Intent "${intent.id}" is open with no live Branch.`,
				...key,
			});
		} else if (intent.status === "claimed") {
			block({
				code: "ACTIVE_INTENT",
				message: `Intent "${intent.id}" is claimed by live Branch "${intent.branchId ?? "unknown"}".`,
				...key,
				...(intent.branchId === undefined ? {} : { branchId: intent.branchId }),
			});
		} else if (intent.status === "waiting") {
			block({
				code: "WAITING_INTENT",
				message: `Intent "${intent.id}" is waiting${intent.reason === undefined ? "" : `: ${intent.reason}`}${intent.revisit === undefined ? "" : `; revisit when ${intent.revisit}`}.`,
				...key,
			});
		}
	}
	for (const item of state.observations) {
		if (item.status !== "open") continue;
		block({
			code: "UNRECORDED_OBSERVATION",
			message: `Observed item "${item.id}" from Branch "${item.branchId}" is neither promoted nor retired: ${item.text}`,
			branchId: item.branchId,
		});
	}

	const cellByKey = new Map<string, CoverageCell>();
	for (const cell of coverage.cells) cellByKey.set(cell.key.id, cell);

	for (const cell of coverage.cells) {
		if (cell.unverifiedCover === undefined) continue;
		board({
			code: "UNVERIFIED_COVER",
			message: `Key "${cell.key.id}" has an unverified cover at branch "${cell.unverifiedCover}".`,
			key: cell.key.id,
			branchId: cell.unverifiedCover,
		});
	}
	for (const branch of branches) {
		if (branch.status !== "covered" || branch.verified) continue;
		board({
			code: "UNVERIFIED_COVER",
			message: `Branch "${branch.id}" has an unverified cover for key "${branch.covers}".`,
			key: branch.covers,
			branchId: branch.id,
		});
	}

	const handledLive = new Set<string>();
	for (const key of requiredKeys) {
		if (retiredRequired.has(key.id)) continue;
		const cell = cellByKey.get(key.id);
		if (cell === undefined) {
			block({
				code: "UNCOVERED_KEY",
				message: `Required key "${key.id}" has no coverage cell.`,
				key: key.id,
			});
			continue;
		}
		if (cell.state === "frontier") {
			if (cell.unverifiedCover !== undefined) {
				block({
					code: "UNVERIFIED_COVER",
					message: `Required key "${key.id}" has an unverified cover at branch "${cell.unverifiedCover}".`,
					key: key.id,
					branchId: cell.unverifiedCover,
				});
			} else {
				block({
					code: "UNCOVERED_KEY",
					message: `Required key "${key.id}" is on the frontier (${cell.marker ?? "untried"}; ${cell.attempts} attempts, ${cell.independentAttempts} independent angles).`,
					key: key.id,
				});
			}
			continue;
		}
		if (cell.state !== "live") continue;
		const branchId = cell.branchId;
		const branch = branchId === undefined ? undefined : state.branches[branchId];
		const liveness = branch === undefined ? "none" : branchLiveness(branch, agents);
		if (liveness === "orphaned") {
			block({
				code: "ORPHANED_BRANCH",
				message: `Required key "${key.id}" has an orphaned live branch${branchId === undefined ? "" : ` "${branchId}"`}.`,
				key: key.id,
				...(branchId === undefined ? {} : { branchId }),
			});
		} else if (liveness === "quiet") {
			warn({
				code: "QUIET_BRANCH",
				message: `Required key "${key.id}" has quiet live work${branchId === undefined ? "" : ` at branch "${branchId}"`}.`,
				key: key.id,
				...(branchId === undefined ? {} : { branchId }),
			});
			block({
				code: "ACTIVE_BRANCH",
				message: `Required key "${key.id}" still has live work${branchId === undefined ? "" : ` at branch "${branchId}"`}.`,
				key: key.id,
				...(branchId === undefined ? {} : { branchId }),
			});
		} else {
			const code = branch?.status === "open" ? "OPEN_BRANCH" : "ACTIVE_BRANCH";
			block({
				code,
				message: `Required key "${key.id}" has ${code === "OPEN_BRANCH" ? "an open" : "live"} branch${branchId === undefined ? "" : ` "${branchId}"`}.`,
				key: key.id,
				...(branchId === undefined ? {} : { branchId }),
			});
		}
		if (branchId !== undefined) handledLive.add(branchId);
	}

	for (const branch of branches) {
		if (!isLive(branch) || handledLive.has(branch.id)) continue;
		const liveness = branchLiveness(branch, agents);
		if (liveness === "orphaned") {
			block({
				code: "ORPHANED_BRANCH",
				message: `Live branch "${branch.id}" for key "${branch.covers}" is orphaned.`,
				key: branch.covers,
				branchId: branch.id,
			});
			continue;
		}
		if (liveness === "quiet") {
			warn({
				code: "QUIET_BRANCH",
				message: `Live branch "${branch.id}" for key "${branch.covers}" is quiet.`,
				key: branch.covers,
				branchId: branch.id,
			});
			block({
				code: "ACTIVE_BRANCH",
				message: `Quiet branch "${branch.id}" for key "${branch.covers}" is still live work.`,
				key: branch.covers,
				branchId: branch.id,
			});
			continue;
		}
		const code = branch.status === "open" ? "OPEN_BRANCH" : "ACTIVE_BRANCH";
		block({
			code,
			message: `Tracked branch "${branch.id}" for key "${branch.covers}" is still ${branch.status}.`,
			key: branch.covers,
			branchId: branch.id,
		});
	}

	for (const branch of branches) {
		if (isLive(branch)) continue;
		if (branch.disposition === undefined || branch.disposition.trim() === "") {
			block({
				code: "MISSING_DISPOSITION",
				message: `Terminal branch "${branch.id}" for key "${branch.covers}" has no disposition.`,
				key: branch.covers,
				branchId: branch.id,
			});
		}
	}

	for (const branch of branches) {
		if (isLive(branch)) continue;
		const agentId = branch.spawn?.agentId;
		if (agentId === undefined) continue;
		const agent = agentsById.get(agentId);
		if (agent?.status === "running") {
			block({
				code: "RUNNING_TERMINAL_WORKER",
				message: `Terminal branch "${branch.id}" still has a running worker "${agentId}".`,
				key: branch.covers,
				branchId: branch.id,
			});
		}
	}

	const trackedAgentIds = new Set<string>();
	for (const branch of branches) {
		if (branch.spawn !== undefined) trackedAgentIds.add(branch.spawn.agentId);
	}
	const sortedAgents = [...agents].sort((a, b) => a.id.localeCompare(b.id));
	for (const agent of sortedAgents) {
		if (agent.kind !== "sub" || trackedAgentIds.has(agent.id)) continue;
		const topLevel = agent.parentId === state.directorAgentId || agent.parentId === "Main";
		const finding: SealFinding = {
			code: "UNTRACKED_AGENT",
			message: `${topLevel ? "Top-level" : "Nested"} agent "${agent.id}" (${agent.name}) is not tracked by any branch spawn.`,
		};
		if (topLevel) block(finding);
		else warn(finding);
	}

	for (const branch of branches) {
		if (isLive(branch)) continue;
		const agentId = branch.spawn?.agentId;
		if (agentId === undefined) continue;
		const agent = agentsById.get(agentId);
		if (agent === undefined) continue;
		if (agent.status === "idle" || agent.status === "parked") {
			warn({
				code: "IDLE_TERMINAL_WORKER",
				message: `Terminal branch "${branch.id}" worker "${agentId}" is ${agent.status}.`,
				key: branch.covers,
				branchId: branch.id,
			});
		}
	}

	const verifiedKeyIds = new Set<string>();
	for (const branch of branches) {
		if (isVerified(branch)) verifiedKeyIds.add(branch.covers);
	}

	for (const key of retiredRequired.values()) {
		const attempts = attemptsForKey(state, key.id);
		if (!verifiedKeyIds.has(key.id)) {
			warn({
				code: "RETIRED_UNPROVEN",
				message: `Required key "${key.id}" was retired without proof.`,
				key: key.id,
			});
		}
		const floor = effectiveMinAttempts(key, config);
		const independent = independentAttemptCount(attempts);
		if (floor !== undefined && independent < floor) {
			warn({
				code: "RETIRED_BEFORE_MIN_ATTEMPTS",
				message: `Retired key "${key.id}" has ${independent} independent attempts; the floor is ${floor}.`,
				key: key.id,
			});
		}
	}

	for (const key of requiredKeys) {
		if (retiredRequired.has(key.id)) continue;
		const cell = cellByKey.get(key.id);
		if (cell === undefined || cell.state !== "covered") continue;
		const floor = effectiveMinAttempts(key, config);
		if (floor === undefined) continue;
		if (cell.independentAttempts < floor) {
			warn({
				code: "THIN_PROOF",
				message: `Verified required key "${key.id}" has ${cell.independentAttempts} independent attempts; the floor is ${floor}.`,
				key: key.id,
			});
		}
	}

	const overruns = budgetOverruns(state, config, now);
	if (overruns.length > 0) {
		warn({ code: "BUDGET_OVERRUN", message: `Budget overrun: ${overruns.join("; ")}.` }, { overruns });
	}
	if (config.maxActiveBranches !== undefined) {
		const liveCount = branches.filter(isLive).length;
		if (liveCount > config.maxActiveBranches) {
			board(
				{
					code: "ACTIVE_BRANCH_LIMIT",
					message: `Live branches ${liveCount} exceed the ${config.maxActiveBranches} cap.`,
				},
				{ limit: { used: liveCount, cap: config.maxActiveBranches } },
			);
		}
	}

	for (const branch of branches) {
		if (branch.claim?.lostAt !== undefined) {
			warn({
				code: "CLAIM_LOST",
				message: `Branch "${branch.id}" lost its claim${branch.claim.reason === undefined ? "" : `: ${branch.claim.reason}`}.`,
				key: branch.covers,
				branchId: branch.id,
			});
		}
		if (branch.crosscheck?.agreement === "conflict") {
			warn({
				code: "CROSSCHECK_CONFLICT",
				message: `Branch "${branch.id}" conflicts with the verified cover${branch.crosscheck.siblingBranchId === undefined ? "" : ` at "${branch.crosscheck.siblingBranchId}"`}; the chair decides.`,
				key: branch.covers,
				branchId: branch.id,
			});
		}
	}
	for (const branch of branches) {
		const idle = stalledForMs(branch, agents, now, config.staleAfterMs);
		if (idle === undefined) continue;
		warn({
			code: "STALLED_BRANCH",
			message: `Branch "${branch.id}" has shown no progress for ${idle}ms; the stall threshold is ${config.staleAfterMs}ms.`,
			key: branch.covers,
			branchId: branch.id,
		});
	}
	for (const branch of branches) {
		const facts = [
			...branch.attempts.flatMap(attempt => attempt.facts),
			...(branch.checkpoint?.facts ?? []),
		];
		for (const fact of facts) {
			if (fact.provenance !== undefined) continue;
			warn({
				code: "PROVENANCE_UNVERIFIED",
				message: `Fact "${fact.text.replace(/\s+/g, " ").trim()}" on Branch "${branch.id}" has no recorded provenance; it is context, not proof.`,
				key: branch.covers,
				branchId: branch.id,
			});
		}
	}
	for (const note of state.notes) {
		if (!note.text.startsWith("CLAIM_LOST:")) continue;
		warn({ code: "CLAIM_LOST", message: note.text.slice("CLAIM_LOST:".length).trim() });
	}
	for (const note of state.notes) {
		if (!note.text.startsWith("CHAIR_ATTENTION:")) continue;
		warn({ code: "CHAIR_ATTENTION", message: note.text }, { note: note.text });
	}
	for (const note of state.notes) {
		if (!note.text.includes("CHAIR_ATTENTION")) continue;
		if (note.text.startsWith("CHAIR_ATTENTION:")) continue;
		board({ code: "CHAIR_ATTENTION", message: note.text }, { note: note.text });
	}
	for (const warning of state.replayWarnings) {
		warn({ code: "REPLAY_WARNING", message: warning });
	}

	for (const cell of coverage.cells) {
		if (cell.superseded.length > 0) {
			warn({
				code: "SUPERSEDED_COVER",
				message: `Key "${cell.key.id}" has superseded verified covers: ${cell.superseded.join(", ")}.`,
				key: cell.key.id,
			});
		}
		if (cell.state === "covered") {
			const live = branches.find(branch => branch.covers === cell.key.id && isLive(branch));
			if (live !== undefined) {
				warn({
					code: "COVER_AND_LIVE",
					message: `Key "${cell.key.id}" has a verified cover and live branch "${live.id}".`,
					key: cell.key.id,
					branchId: live.id,
				});
			}
		}
	}

	for (const cell of coverage.cells) {
		if (cell.required) continue;
		const live = cell.state === "live";
		if (!live && cell.unverifiedCover === undefined) continue;
		const parts: string[] = [];
		if (live) parts.push("live work");
		if (cell.unverifiedCover !== undefined) {
			parts.push(`an unverified cover at "${cell.unverifiedCover}"`);
		}
		const branchId = cell.branchId ?? cell.unverifiedCover;
		warn({
			code: "NON_REQUIRED_UNVERIFIED",
			message: `Non-required key "${cell.key.id}" has ${parts.join(" and ")}.`,
			key: cell.key.id,
			...(branchId === undefined ? {} : { branchId }),
		});
	}

	if (contract !== undefined) {
		for (const branch of branches) {
			if (branch.contractRev < contract.rev) {
				warn({
					code: "OLDER_REVISION",
					message: `Branch "${branch.id}" uses contract rev ${branch.contractRev}; the current rev is ${contract.rev}.`,
					key: branch.covers,
					branchId: branch.id,
				});
			}
		}
	}

	const selfNotes = state.notes.filter(note => note.kind === "self-operation");
	if (selfNotes.length > 0) {
		warn({
			code: "SELF_OPERATION",
			message: `The campaign records ${selfNotes.length} self-operation note(s).`,
		});
	}
	for (const note of state.notes) {
		if (!note.text.startsWith("EVIDENCE_TOO_LARGE:")) continue;
		warn(
			{
				code: "EVIDENCE_TOO_LARGE",
				message: note.text.slice("EVIDENCE_TOO_LARGE:".length).trim(),
			},
			{ note: note.text },
		);
	}

	const evidenceValues = new Map<string, string[]>();
	const evidenceFor = (keyId: string): string[] => {
		const cached = evidenceValues.get(keyId);
		if (cached !== undefined) return cached;
		const values: string[] = [];
		for (const branch of branches) {
			if (branch.covers !== keyId) continue;
			for (const evidence of branch.evidence) values.push(evidence.value);
			for (const attempt of branch.attempts) {
				for (const evidence of attempt.evidence) values.push(evidence.value);
				for (const fact of attempt.facts) {
					for (const evidence of fact.evidence) values.push(evidence.value);
				}
			}
		}
		evidenceValues.set(keyId, values);
		return values;
	};
	for (const key of keys) {
		if (key.evidenceHint === undefined) continue;
		const hint = key.evidenceHint.toLowerCase();
		const bareHint = hint.replace(/^(path|cmd|command):/, "");
		const present = evidenceFor(key.id).some(value => {
			const lower = value.toLowerCase();
			return lower.includes(hint) || (bareHint !== "" && lower.includes(bareHint));
		});
		if (!present) {
			warn({
				code: "EVIDENCE_HINT_MISSING",
				message: `Key "${key.id}" has no evidence value containing "${key.evidenceHint}".`,
				key: key.id,
			});
		}
	}

	for (const key of keys) {
		const duplicates = duplicateAngles(attemptsForKey(state, key.id));
		if (duplicates.length > 0) {
			warn({
				code: "DUPLICATE_ANGLE",
				message: `Key "${key.id}" repeats angle(s): ${duplicates.join(", ")}.`,
				key: key.id,
			});
		}
		for (const repeated of repeatedModelWarnings(key.id, attemptsForKey(state, key.id))) {
			warn(
				{
					code: "REPEATED_MODEL",
					message: `Key "${key.id}" reuses model "${repeated.model}" on consecutive attempts.`,
					key: key.id,
				},
				{ model: repeated.model },
			);
		}
	}

	const seenIntentAngles = new Map<string, Set<string>>();
	for (const intent of orderedIntents) {
		if (intent.status === "retired") continue;
		const keyId = intent.key ?? "";
		const seen = seenIntentAngles.get(keyId) ?? new Set<string>();
		const angle = (intent.angle ?? "").trim().toLowerCase();
		if (seen.has(angle)) {
			warn({
				code: "DUPLICATE_INTENT",
				message: `Key "${keyId === "" ? "(exploratory)" : keyId}" repeats Intent angle "${intent.angle}".`,
				...(intent.key === undefined ? {} : { key: intent.key }),
			});
		} else {
			seen.add(angle);
		}
		seenIntentAngles.set(keyId, seen);
	}
	for (const intent of orderedIntents) {
		if (intent.status === "resolved" || intent.status === "retired") continue;
		const angle = (intent.angle ?? "").trim().toLowerCase();
		const closed = branches.find(
			branch =>
				branch.covers === (intent.key ?? "") &&
				!isLive(branch) &&
				branch.id !== intent.branchId &&
				(branch.intentId ?? "") !== intent.id &&
				branch.attempts.some(attempt => attempt.angle.trim().toLowerCase() === angle),
		);
		if (closed !== undefined) {
			warn({
				code: "DUPLICATE_INTENT",
				message: `Intent "${intent.id}" repeats the closed angle "${intent.angle}" from Branch "${closed.id}".`,
				...(intent.key === undefined ? {} : { key: intent.key }),
			});
		}
	}

	for (const warning of input.extraWarnings ?? []) warn(warning);

	const requiredIds = new Set<string>();
	for (const key of requiredKeys) requiredIds.add(key.id);
	for (const keyId of retiredRequired.keys()) requiredIds.add(keyId);
	const requiredVerified = [...requiredIds].every(keyId => verifiedKeyIds.has(keyId));
	const requiredSatisfied = [...requiredIds].every(
		keyId => verifiedKeyIds.has(keyId) || retiredIds.has(keyId) || retiredRequired.has(keyId),
	);
	let retiredUnproven = 0;
	for (const keyId of retiredRequired.keys()) {
		if (!verifiedKeyIds.has(keyId)) retiredUnproven += 1;
	}

	return {
		coverage,
		branches,
		attemptsByKey,
		retiredRequired,
		requiredVerified,
		requiredSatisfied,
		retiredUnproven,
		findings: [...blockers.findings, ...warnings.findings, ...boardOnly],
	};
}

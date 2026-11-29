import type { AriadneConfig } from "./config";
import type { CoverageCell, CoverageProjection } from "./coverage";
import {
	attemptsForKey,
	branchLiveness,
	duplicateAngles,
	independentAttemptCount,
	projectCoverage,
} from "./coverage";
import type {
	AriadneState,
	Attempt,
	Branch,
	CoverageKey,
	Evidence,
	SealVerdict,
} from "./ledger";
import type { AgentLiveness } from "./types";
import {
	effectiveBudget,
	effectiveMinAttempts,
	isLive,
	isVerified,
} from "./ledger";
import { repeatedModelWarnings } from "./models";
import { campaignUsage, formatUsage, formatUsageTotal, type UsageTotal } from "./usage";

export interface SealFinding {
	code: string;
	message: string;
	key?: string;
	branchId?: string;
}

export interface SealDetails {
	passed: boolean;
	verdict: SealVerdict;
	generatedAt: number;
	contractRev: number;
	coverage: CoverageProjection;
	counts: Record<string, number>;
	attemptsByKey: Record<string, { attempts: number; independentAttempts: number }>;
	usage: UsageTotal;
	blockers: SealFinding[];
	warnings: SealFinding[];
	retiredKeys: string[];
	artifacts: string[];
	summaryAuthor: "director" | "chair" | "none";
}

export interface SealInput {
	state: AriadneState;
	config: AriadneConfig;
	agents: readonly AgentLiveness[];
	now: number;
	summary?: string;
	summaryAuthor: "director" | "chair" | "none";
	extraWarnings?: readonly SealFinding[];
}

export interface SealResult {
	passed: boolean;
	verdict: SealDetails["verdict"];
	details: SealDetails;
	report: string;
}

function addFinding(target: SealFinding[], seen: Set<string>, finding: SealFinding): void {
	const id = `${finding.code}\u0000${finding.key ?? ""}\u0000${finding.branchId ?? ""}\u0000${finding.message}`;
	if (seen.has(id)) return;
	seen.add(id);
	target.push(finding);
}

function inline(value: string): string {
	return value.replace(/\s+/g, " ").trim();
}

function renderFindings(items: readonly SealFinding[]): string {
	if (items.length === 0) return "None.";
	return items.map(item => `- \`${item.code}\`: ${item.message}`).join("\n");
}

function renderReport(
	details: SealDetails,
	input: SealInput,
	branches: readonly Branch[],
	unprovenRetired: number,
): string {
	const contract = input.state.contract;
	const verdictLabel = details.verdict === "closed_with_gaps" ? "closed with gaps" : details.verdict;
	const lines: string[] = [
		`# Seal: ${verdictLabel}`,
		"",
		`Verdict: ${verdictLabel}`,
		`Passed: ${details.passed ? "yes" : "no"}`,
		`Contract rev: ${details.contractRev}`,
		`Unproven retired: ${unprovenRetired}`,
		"",
		"## Contract",
		"",
	];

	if (contract === undefined) {
		lines.push("No contract.");
	} else {
		lines.push(`Goal: ${contract.goal}`);
		lines.push(
			`Constraints: ${contract.constraints.length === 0 ? "none" : contract.constraints.join("; ")}`,
		);
		const budget = contract.budget;
		const budgetParts: string[] = [];
		if (budget !== undefined) {
			if (budget.maxBranches !== undefined) budgetParts.push(`maxBranches=${budget.maxBranches}`);
			if (budget.maxAttemptsPerKey !== undefined) {
				budgetParts.push(`maxAttemptsPerKey=${budget.maxAttemptsPerKey}`);
			}
			if (budget.maxWallClockMs !== undefined) {
				budgetParts.push(`maxWallClockMs=${budget.maxWallClockMs}`);
			}
		}
		lines.push(`Budget: ${budgetParts.length === 0 ? "none" : budgetParts.join(", ")}`);
	}
	lines.push(
		`Retired: ${input.state.retiredKeys.length === 0 ? "none" : input.state.retiredKeys.join(", ")}`,
	);

	lines.push("", "## Coverage", "");
	if (details.coverage.cells.length === 0) {
		lines.push("None.");
	} else {
		lines.push("| Key | Required | State | Verified | Attempts | Independent |");
		lines.push("| --- | --- | --- | --- | --- | --- |");
		for (const cell of details.coverage.cells) {
			const verified = cell.state === "covered" ? "yes" : "no";
			lines.push(
				`| \`${cell.key.id}\` | ${cell.required ? "yes" : "no"} | ${cell.state} | ${verified} | ${cell.attempts} | ${cell.independentAttempts} |`,
			);
		}
	}

	lines.push("", "## Branches", "");
	if (branches.length === 0) {
		lines.push("None.");
	} else {
		for (const branch of branches) {
			const rawDisposition = branch.disposition;
			const disposition =
				rawDisposition === undefined || rawDisposition.trim() === ""
					? "none"
					: inline(rawDisposition);
			lines.push(
				`- id: \`${branch.id}\`; key: \`${branch.covers}\`; status: ${branch.status}; angle: ${inline(branch.angle)}; disposition: ${disposition}`,
			);
		}
	}

	const evidenceRows: { branchId: string; evidence: Evidence }[] = [];
	const seenEvidence = new Set<string>();
	for (const branch of branches) {
		const items: Evidence[] = [...branch.evidence];
		for (const attempt of branch.attempts) {
			items.push(...attempt.evidence);
			for (const fact of attempt.facts) items.push(...fact.evidence);
		}
		const byValue = new Map<string, Evidence>();
		for (const evidence of items) {
			const id = `${branch.id}\u0000${evidence.kind}\u0000${evidence.value}`;
			const previous = byValue.get(id);
			if (previous === undefined || (previous.sha256 === undefined && evidence.sha256 !== undefined)) {
				byValue.set(id, evidence);
			}
		}
		for (const evidence of byValue.values()) {
			const id = `${branch.id}\u0000${evidence.kind}\u0000${evidence.value}`;
			if (seenEvidence.has(id)) continue;
			seenEvidence.add(id);
			evidenceRows.push({ branchId: branch.id, evidence });
		}
	}
	lines.push("", "## Evidence", "");
	if (evidenceRows.length === 0) {
		lines.push("None.");
	} else {
		for (const row of evidenceRows) {
			const sha = row.evidence.sha256 === undefined ? "none" : `\`${row.evidence.sha256}\``;
			lines.push(
				`- branch \`${row.branchId}\`: ${row.evidence.kind} \`${inline(row.evidence.value)}\`; sha256: ${sha}`,
			);
		}
	}

	lines.push("", "## Usage", "");
	const usageRows = branches.flatMap(branch =>
		branch.attempts.map(attempt => ({ branch, attempt })),
	);
	if (usageRows.length === 0) {
		lines.push("None.");
	} else {
		for (const { branch, attempt } of usageRows) {
			lines.push(
				`- ${branch.id} · ${attempt.angle} · ${attempt.outcome} · usage=${formatUsage(attempt.usage)}`,
			);
		}
	}
	lines.push(`Campaign usage: ${formatUsageTotal(details.usage)}`);

	const failures: { branch: Branch; attempt: Attempt }[] = [];
	for (const branch of branches) {
		for (const attempt of branch.attempts) {
			if (
				attempt.outcome === "refuted" ||
				attempt.outcome === "blocked" ||
				attempt.outcome === "exhausted"
			) {
				failures.push({ branch, attempt });
			}
		}
	}
	lines.push("", "## Failures", "");
	if (failures.length === 0) {
		lines.push("None.");
	} else {
		for (const { branch, attempt } of failures) {
			lines.push(
				`- branch \`${branch.id}\`; key \`${branch.covers}\`; ${attempt.outcome}; angle: ${inline(attempt.angle)}; ${inline(attempt.summary)}`,
			);
		}
	}

	lines.push("", "## Chair note", "");
	lines.push("Narrative only; the computed verdict, counts, blockers, and warnings above are authoritative.");
	if (input.summaryAuthor === "none") {
		lines.push("None.");
	} else if (input.summary === undefined) {
		lines.push(`${input.summaryAuthor}: none`);
	} else {
		lines.push(`${input.summaryAuthor}: ${input.summary}`);
	}

	lines.push("", "## Blockers", "", renderFindings(details.blockers));
	lines.push("", "## Warnings", "", renderFindings(details.warnings));
	return lines.join("\n");
}

export function evaluateSeal(input: SealInput): SealResult {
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

	const attemptsByKey: Record<string, { attempts: number; independentAttempts: number }> = {};
	for (const key of keys) {
		const attempts = attemptsForKey(state, key.id);
		attemptsByKey[key.id] = {
			attempts: attempts.length,
			independentAttempts: independentAttemptCount(attempts),
		};
	}

	const blockers: SealFinding[] = [];
	const warnings: SealFinding[] = [];
	const seenBlockers = new Set<string>();
	const seenWarnings = new Set<string>();
	const block = (finding: SealFinding): void => addFinding(blockers, seenBlockers, finding);
	const warn = (finding: SealFinding): void => addFinding(warnings, seenWarnings, finding);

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

	const cellByKey = new Map<string, CoverageCell>();
	for (const cell of coverage.cells) cellByKey.set(cell.key.id, cell);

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

	const budget = effectiveBudget(state, config);
	const overruns: string[] = [];
	if (budget.maxBranches !== undefined && branches.length > budget.maxBranches) {
		overruns.push(`branches ${branches.length} > ${budget.maxBranches}`);
	}
	if (budget.maxAttemptsPerKey !== undefined) {
		const cap = budget.maxAttemptsPerKey;
		const keyIds = new Set<string>();
		for (const key of keys) keyIds.add(key.id);
		for (const entry of state.retired) keyIds.add(entry.key.id);
		for (const branch of branches) keyIds.add(branch.covers);
		const exceeded: string[] = [];
		for (const keyId of [...keyIds].sort((a, b) => a.localeCompare(b))) {
			const count = attemptsForKey(state, keyId).length;
			if (count > cap) exceeded.push(`${keyId} ${count}`);
		}
		if (exceeded.length > 0) {
			overruns.push(`attempts per key (${exceeded.join(", ")}) > ${cap}`);
		}
	}
	if (budget.maxWallClockMs !== undefined) {
		const elapsed = now - (state.contractStartedAt ?? state.createdAt);
		if (elapsed > budget.maxWallClockMs) {
			overruns.push(`wall clock ${elapsed}ms > ${budget.maxWallClockMs}ms`);
		}
	}
	if (config.maxActiveBranches !== undefined) {
		const active = branches.filter(isLive).length;
		if (active > config.maxActiveBranches) {
			overruns.push(`active branches ${active} > ${config.maxActiveBranches}`);
		}
	}
	if (overruns.length > 0) {
		warn({ code: "BUDGET_OVERRUN", message: `Budget overrun: ${overruns.join("; ")}.` });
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
	for (const warning of state.replayWarnings) {
		warn({ code: "REPLAY_WARNING", message: warning });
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
		warn({ code: "EVIDENCE_TOO_LARGE", message: note.text.slice("EVIDENCE_TOO_LARGE:".length).trim() });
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
			warn({
				code: "REPEATED_MODEL",
				message: `Key "${key.id}" reuses model "${repeated.model}" on consecutive attempts.`,
				key: key.id,
			});
		}
	}

	for (const warning of input.extraWarnings ?? []) warn(warning);

	const requiredIds = new Set<string>();
	for (const key of requiredKeys) requiredIds.add(key.id);
	for (const keyId of retiredRequired.keys()) requiredIds.add(keyId);
	const allRequiredVerified = [...requiredIds].every(keyId => verifiedKeyIds.has(keyId));
	const allSatisfied = [...requiredIds].every(
		keyId => verifiedKeyIds.has(keyId) || retiredIds.has(keyId) || retiredRequired.has(keyId),
	);
	let retiredUnproven = 0;
	for (const keyId of retiredRequired.keys()) {
		if (!verifiedKeyIds.has(keyId)) retiredUnproven += 1;
	}
	const verdict: SealDetails["verdict"] =
		blockers.length > 0
			? "incomplete"
			: allRequiredVerified
				? "proven"
				: allSatisfied && retiredUnproven > 0
					? "closed_with_gaps"
					: "incomplete";
	const passed = blockers.length === 0 && allSatisfied;

	const statuses = ["open", "active", "covered", "refuted", "blocked", "exhausted", "paused"] as const;
	const statusCounts: Record<string, number> = {};
	for (const status of statuses) statusCounts[status] = 0;
	for (const branch of branches) {
		statusCounts[branch.status] = (statusCounts[branch.status] ?? 0) + 1;
	}
	const counts: Record<string, number> = {
		branches: branches.length,
		open: statusCounts["open"] ?? 0,
		refuted: statusCounts["refuted"] ?? 0,
		blocked: statusCounts["blocked"] ?? 0,
		exhausted: statusCounts["exhausted"] ?? 0,
		paused: statusCounts["paused"] ?? 0,
		required: coverage.counts.required,
		covered: coverage.counts.covered,
		live: coverage.counts.live,
		frontier: coverage.counts.frontier,
		active: coverage.counts.activeBranches,
		activeBranches: coverage.counts.activeBranches,
		orphaned: coverage.counts.orphaned,
		quiet: coverage.counts.quiet,
	};
	for (const status of statuses) {
		counts[`branches.${status}`] = statusCounts[status] ?? 0;
	}

	const details: SealDetails = {
		passed,
		verdict,
		generatedAt: now,
		contractRev: contract?.rev ?? 0,
		coverage,
		counts,
		attemptsByKey,
		usage: campaignUsage(branches),
		blockers,
		warnings,
		retiredKeys: [...state.retiredKeys],
		artifacts: [],
		summaryAuthor: input.summaryAuthor,
	};
	const report = renderReport(details, input, branches, retiredUnproven);
	return { passed, verdict, details, report };
}

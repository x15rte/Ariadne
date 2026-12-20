import type { AriadneConfig } from "./config";
import type { CoverageProjection } from "./coverage";
import { scanFindings, toSealFinding, type SealFinding } from "./findings";
import {
	effectiveBudget,
	noteReferences,
	type AriadneState,
	type Attempt,
	type Branch,
	type Evidence,
	type SealVerdict,
} from "./ledger";
import type { AgentLiveness } from "./types";
import { campaignUsage, formatUsage, formatUsageTotal, type UsageTotal } from "./usage";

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
		const budget = effectiveBudget(input.state, input.config);
		const budgetParts: string[] = [];
		if (budget.maxBranches !== undefined) budgetParts.push(`maxBranches=${budget.maxBranches}`);
		if (budget.maxAttemptsPerKey !== undefined) {
			budgetParts.push(`maxAttemptsPerKey=${budget.maxAttemptsPerKey}`);
		}
		if (budget.maxWallClockMs !== undefined) {
			budgetParts.push(`maxWallClockMs=${budget.maxWallClockMs}`);
		}
		if (budget.maxActiveBranches !== undefined) {
			budgetParts.push(`maxActiveBranches=${budget.maxActiveBranches}`);
		}
		if (budget.maxTokens !== undefined) budgetParts.push(`maxTokens=${budget.maxTokens}`);
		if (budget.maxCost !== undefined) budgetParts.push(`maxCost=${budget.maxCost}`);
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

	const intents = Object.values(input.state.intents).sort(
		(a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
	);
	lines.push("", "## Intents", "");
	if (intents.length === 0) {
		lines.push("None.");
	} else {
		for (const intent of intents) {
			lines.push(
				`- id: \`${intent.id}\`; key: \`${intent.key ?? "(exploratory)"}\`; status: ${intent.status}; angle: ${inline(intent.angle)}; branch: \`${intent.branchId ?? "none"}\``,
			);
		}
	}

	lines.push("", "## Observed items", "");
	if (input.state.observations.length === 0) {
		lines.push("None.");
	} else {
		for (const item of input.state.observations) {
			lines.push(
				`- id: \`${item.id}\`; branch: \`${item.branchId}\`; status: ${item.status}; text: ${inline(item.text)}${item.reason === undefined ? "" : `; reason: ${inline(item.reason)}`}`,
			);
		}
	}

	lines.push("", "## Decisions", "");
	const decisions = input.state.notes.filter(note => note.kind === "decision");
	if (decisions.length === 0) {
		lines.push("None.");
	} else {
		for (const note of decisions) {
			const refs = noteReferences(note).map(ref => `${ref.kind}: \`${ref.id}\``);
			lines.push(
				`- at: ${note.at}; author: ${note.author}${refs.length === 0 ? "" : `; ${refs.join("; ")}`}; text: ${inline(note.text)}`,
			);
		}
	}

	const crosschecks = branches.filter(branch => branch.crosscheck !== undefined);
	lines.push("", "## Crosschecks", "");
	if (crosschecks.length === 0) {
		lines.push("None.");
	} else {
		for (const branch of crosschecks) {
			const crosscheck = branch.crosscheck;
			if (crosscheck === undefined) continue;
			const evidence = crosscheck.evidence.map(item => `${item.kind}:${inline(item.value)}`).join(", ");
			lines.push(
				`- branch: \`${branch.id}\`; agreement: ${crosscheck.agreement}${crosscheck.siblingBranchId === undefined ? "" : `; sibling: \`${crosscheck.siblingBranchId}\``}${evidence === "" ? "" : `; evidence: ${evidence}`}`,
			);
		}
	}

	const claimRows = branches.filter(
		branch => branch.claim !== undefined || branch.cancelReason !== undefined,
	);
	lines.push("", "## Claims", "");
	if (claimRows.length === 0) {
		lines.push("None.");
	} else {
		for (const branch of claimRows) {
			const claim = branch.claim;
			const parts = [`branch: \`${branch.id}\``];
			if (claim !== undefined) {
				parts.push(`token: \`${claim.token}\``);
				parts.push(`expires: ${claim.expiresAt}`);
				if (claim.lostAt !== undefined) parts.push(`lost: ${claim.lostAt}`);
			}
			if (branch.cancelReason !== undefined) parts.push(`canceled: ${inline(branch.cancelReason)}`);
			lines.push(`- ${parts.join("; ")}`);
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
	const scan = scanFindings({
		state,
		config,
		agents,
		now,
		...(input.extraWarnings === undefined ? {} : { extraWarnings: input.extraWarnings }),
	});
	const contract = state.contract;
	const coverage = scan.coverage;
	const branches = scan.branches;
	const blockers = scan.findings
		.filter(finding => finding.sealed && finding.severity === "blocker")
		.map(toSealFinding);
	const warnings = scan.findings
		.filter(finding => finding.sealed && finding.severity === "warning")
		.map(toSealFinding);
	const allRequiredVerified = scan.requiredVerified;
	const allSatisfied = scan.requiredSatisfied;
	const retiredUnproven = scan.retiredUnproven;

	const verdict: SealDetails["verdict"] =
		blockers.length > 0
			? "incomplete"
			: allRequiredVerified
				? "proven"
				: allSatisfied && retiredUnproven > 0
					? "closed_with_gaps"
					: "incomplete";
	const passed = blockers.length === 0 && allSatisfied;

	const statuses = [
		"open",
		"running",
		"checkpointed",
		"covered",
		"refuted",
		"blocked",
		"exhausted",
		"paused",
		"canceled",
		"crosscheck",
	] as const;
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
		owned: coverage.counts.owned,
		running: coverage.counts.running,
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
		attemptsByKey: scan.attemptsByKey,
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

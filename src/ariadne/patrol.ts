import type { Campaign } from "./campaign";
import type { AriadneConfig } from "./config";
import type { AriadneHost } from "./host";
import { branchLiveness, projectCoverage } from "./coverage";
import { budgetOverruns, stalledForMs } from "./findings";
import {
	effectiveBudget,
	isLive,
	isVerified,
	type AriadneState,
	type CoverageKey,
} from "./ledger";
import {
	renderChairAttentionMessage,
	renderChairAttentionNote,
	renderEffortWindowMessage,
	renderPatrolMessage,
	renderRecoveryMessage,
} from "./prompts";
import { listSuggestions } from "./suggestions";
import { formatCost } from "./usage";

interface RecoveryState {
	signature: string;
	rounds: number;
	nextAt: number;
	attention: boolean;
}

export interface Patrol {
	start(): void;
	stop(): void;
	tick(): Promise<void>;
	digest(): string;
}

function observationsFor(state: AriadneState, keyId: string): string[] {
	const branchIds = new Set(
		Object.values(state.branches)
			.filter(branch => branch.covers === keyId)
			.map(branch => branch.id),
	);
	return state.observations
		.filter(item => item.status === "open" && branchIds.has(item.branchId))
		.map(item => item.text);
}

function recoverySignature(state: AriadneState, keyId: string): string {
	const attempts = Object.values(state.branches)
		.filter(branch => branch.covers === keyId)
		.flatMap(branch => branch.attempts.map(attempt => `${attempt.angle}|${attempt.outcome}|${attempt.summary}`));
	const hints = state.hints.map(hint => `${hint.id}|${hint.text}`);
	const observations = observationsFor(state, keyId);
	return JSON.stringify({ attempts, hints, observations });
}

function emptyRequiredKeys(state: AriadneState): CoverageKey[] {
	if (state.contract === undefined) return [];
	const retired = new Set(state.retiredKeys);
	return state.contract.covers.filter(key => {
		if (!key.required || retired.has(key.id)) return false;
		const verified = Object.values(state.branches).some(
			branch => branch.covers === key.id && isVerified(branch),
		);
		if (verified) return false;
		return !Object.values(state.intents).some(
			intent =>
				intent.key === key.id &&
				(intent.status === "open" || intent.status === "claimed" || intent.status === "waiting"),
		);
	});
}

function stalledCount(state: AriadneState, host: AriadneHost, staleAfterMs: number | undefined): number {
	if (staleAfterMs === undefined) return 0;
	const now = host.now();
	const agents = host.agents.list();
	return Object.values(state.branches).filter(
		branch => stalledForMs(branch, agents, now, staleAfterMs) !== undefined,
	).length;
}

function budgetLine(state: AriadneState, config: AriadneConfig): string {
	const budget = effectiveBudget(state, config);
	const parts: string[] = [];
	if (budget.maxBranches !== undefined) parts.push(`branches<=${budget.maxBranches}`);
	if (budget.maxAttemptsPerKey !== undefined) parts.push(`delivered/key<=${budget.maxAttemptsPerKey}`);
	if (budget.maxWallClockMs !== undefined) parts.push(`wall<=${budget.maxWallClockMs}ms`);
	if (budget.maxActiveBranches !== undefined) {
		parts.push(`active<=${budget.maxActiveBranches}`);
	}
	if (budget.maxTokens !== undefined) parts.push(`tokens<=${budget.maxTokens}`);
	if (budget.maxCost !== undefined) parts.push(`cost<=${formatCost(budget.maxCost)}`);
	return parts.length === 0 ? "none" : parts.join(",");
}

function recentOutcomes(state: AriadneState): string[] {
	const rows: { at: number; line: string }[] = [];
	for (const branch of Object.values(state.branches)) {
		for (const attempt of branch.attempts) {
			if (attempt.outcome === "progress") continue;
			rows.push({ at: attempt.at, line: `${branch.id}:${attempt.angle}:${attempt.outcome}` });
		}
	}
	return rows.sort((a, b) => a.at - b.at).slice(-3).map(row => row.line);
}

function digestFor(host: AriadneHost, campaign: Campaign): string {
	const state = campaign.state();
	if (state.contract === undefined) return "Ariadne · no contract";
	const coverage = projectCoverage(state, host.agents.list());
	const intents = Object.values(state.intents);
	const open = intents.filter(intent => intent.status === "open").length;
	const claimed = intents.filter(intent => intent.status === "claimed").length;
	const waiting = intents.filter(intent => intent.status === "waiting").length;
	const observed = state.observations.filter(item => item.status === "open").length;
	const suggestions = listSuggestions(campaign).filter(item => item.status === "open").length;
	const frontier = coverage.cells.filter(cell => cell.state === "frontier").map(cell => cell.key.id);
	const recovery = emptyRequiredKeys(state).map(key => key.id);
	const attention = state.notes
		.filter(note => note.text.includes("CHAIR_ATTENTION"))
		.slice(-1)
		.map(note => note.text);
	const recent = recentOutcomes(state);
	const stalled = stalledCount(state, host, campaign.config().staleAfterMs);
	const rows = [
		`coverage=${coverage.counts.covered}/${coverage.counts.required}`,
		`frontier=${frontier.length === 0 ? "none" : frontier.join(",")}`,
		`Intent open=${open} claimed=${claimed} waiting=${waiting} observed=${observed} suggestions=${suggestions}`,
		`owned=${coverage.counts.owned} running=${coverage.counts.running} stalled=${stalled}`,
		`recent=${recent.length === 0 ? "none" : recent.join(",")}`,
		`budget=${budgetLine(state, campaign.config())}`,
		`recovery=${recovery.length === 0 ? "none" : recovery.join(",")}`,
		`attention=${attention.length === 0 ? "none" : attention.join("; ")}`,
	];
	return rows.join("\n");
}

function recoveryMessage(state: AriadneState, key: CoverageKey): string {
	const branches = Object.values(state.branches).filter(branch => branch.covers === key.id);
	const candidates = [
		...new Set(branches.flatMap(branch => branch.attempts.flatMap(attempt => attempt.candidateIntents))),
	];
	const closed = branches
		.flatMap(branch => branch.attempts)
		.filter(attempt => attempt.outcome === "refuted" || attempt.outcome === "exhausted" || attempt.outcome === "blocked")
		.map(attempt => `${attempt.angle}: ${attempt.summary}`);
	const openQuestions = [
		...new Set(
			branches.flatMap(branch =>
				branch.attempts.flatMap(attempt => (attempt.nextAngle === undefined ? [] : [attempt.nextAngle])),
			),
		),
	];
	return renderRecoveryMessage({
		keyId: key.id,
		priorAngles: [
			...new Set(branches.flatMap(branch => branch.attempts.map(attempt => attempt.angle))),
		],
		candidateIntents: candidates,
		unpromotedObservations: observationsFor(state, key.id),
		closedHypotheses: closed,
		openQuestions,
	});
}

export function createPatrol(host: AriadneHost, campaign: Campaign): Patrol {
	let timer: (() => void) | undefined;
	const recovery = new Map<string, RecoveryState>();
	const alertedEffort = new Set<string>();

	async function tick(): Promise<void> {
		if (host.getAgentIdentity().kind !== "main") return;
		const state = campaign.state();
		if (!state.mode || state.contract === undefined) return;
		if (!host.isIdle()) return;
		const config = campaign.config();
		const now = host.now();
		let effortAlerted = false;
		for (const branch of Object.values(state.branches)) {
			if (!isLive(branch) || branch.effortMs === undefined) continue;
			if (branch.spawn === undefined && branch.status !== "running") continue;
			const started = branch.spawn?.at ?? branch.createdAt;
			if (now - started < branch.effortMs || alertedEffort.has(branch.id)) continue;
			alertedEffort.add(branch.id);
			effortAlerted = true;
			host.ui.notify(
				`Ariadne: EFFORT_WINDOW Branch ${branch.id} passed its ${branch.effortMs}ms advisory window.`,
				"warning",
			);
			await host.sendUserMessage(
				renderEffortWindowMessage({ branchId: branch.id, effortMs: branch.effortMs }),
				{ attribution: "agent" },
			);
		}
		const agents = host.agents.list();
		const liveBranches = Object.values(state.branches).filter(isLive);
		const recoveryKeys = emptyRequiredKeys(state);
		const openIntent = Object.values(state.intents).some(
			intent =>
				intent.status === "open" &&
				!liveBranches.some(branch => branch.intentId === intent.id),
		);
		const observed = state.observations.some(item => item.status === "open");
		const suggestions = listSuggestions(campaign).some(item => item.status === "open");
		const branchAlert =
			effortAlerted ||
			liveBranches.some(branch => {
				const liveness = branchLiveness(branch, agents);
				return (
					liveness === "orphaned" ||
					liveness === "quiet" ||
					stalledForMs(branch, agents, now, config.staleAfterMs) !== undefined
				);
			});
		const budgetOverrun = budgetOverruns(state, config, now).length > 0;
		const otherActionable = openIntent || observed || suggestions || branchAlert || budgetOverrun;
		if (recoveryKeys.length === 0 && !otherActionable) return;
		const backedOff =
			recoveryKeys.length > 0 &&
			recoveryKeys.every(key => {
				const entry = recovery.get(key.id);
				return entry !== undefined && entry.attention && now < entry.nextAt;
			});
		if (backedOff && !otherActionable) return;
		await host.sendUserMessage(renderPatrolMessage({ digest: digestFor(host, campaign) }), {
			attribution: "agent",
		});
		for (const key of recoveryKeys) {
			const signature = recoverySignature(state, key.id);
			const previous = recovery.get(key.id);
			const current =
				previous === undefined || previous.signature !== signature
					? { signature, rounds: 0, nextAt: 0, attention: false }
					: previous;
			if (current.attention && now < current.nextAt) continue;
			current.rounds += 1;
			current.signature = signature;
			recovery.set(key.id, current);
			if (current.rounds >= 3 && !current.attention) {
				current.attention = true;
				current.nextAt = now + config.patrolIntervalMs * 4;
				campaign.append({
					type: "note",
					note: {
						at: now,
						kind: "chair",
						text: renderChairAttentionNote({ keyId: key.id, rounds: current.rounds }),
						author: "director",
					},
				});
				host.ui.notify(`Ariadne: CHAIR_ATTENTION recovery for ${key.id} is unchanged.`, "warning");
				await host.sendUserMessage(
					renderChairAttentionMessage({ keyId: key.id, rounds: current.rounds }),
					{ attribution: "agent" },
				);
				continue;
			}
			await host.sendUserMessage(recoveryMessage(state, key), { attribution: "agent" });
		}
	}

	return {
		start() {
			if (host.getAgentIdentity().kind !== "main") return;
			if (timer !== undefined) return;
			const interval = campaign.config().patrolIntervalMs;
			if (interval <= 0) return;
			timer = host.setInterval(async () => {
				try {
					await tick();
				} catch (error) {
					host.ui.notify(
						`Ariadne: patrol failed: ${error instanceof Error ? error.message : String(error)}`,
						"warning",
					);
				}
			}, interval);
		},
		stop() {
			timer?.();
			timer = undefined;
		},
		tick,
		digest: () => digestFor(host, campaign),
	};
}

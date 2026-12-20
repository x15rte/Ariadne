import { attemptsForKey } from "./coverage";
import type { AriadneHost } from "./host";
import type { AriadneState, Attempt } from "./ledger";

/**
 * Returns the reused model when `attempt` repeats the previous resolved model
 * for a Coverage key. A missing model breaks the sequence.
 */
export function repeatedModelFor(
	attempts: readonly Attempt[],
	attempt: Attempt,
): string | undefined {
	const ordered = [...attempts].sort((a, b) => a.at - b.at);
	const index = ordered.indexOf(attempt);
	if (index < 0) return undefined;
	const model = attempt.model ?? attempt.usage?.model;
	if (model === undefined) return undefined;
	const previous = ordered[index - 1];
	const next = ordered[index + 1];
	const previousModel = previous?.model ?? previous?.usage?.model;
	const nextModel = next?.model ?? next?.usage?.model;
	return previousModel === model || nextModel === model ? model : undefined;
}

export interface ModelReuseNoticer {
	notice(state: AriadneState, keyId: string, attempt: Attempt): void;
	reset(): void;
}

/**
 * One in-memory model-reuse warning per Coverage key per Campaign.
 * The set is not Ledger state, so replay or a new process may notify once again.
 */
export function createModelReuseNoticer(host: AriadneHost): ModelReuseNoticer {
	const notified = new Set<string>();
	return {
		notice(state, keyId, attempt) {
			if (keyId === "" || notified.has(keyId)) return;
			const model = repeatedModelFor(attemptsForKey(state, keyId), attempt);
			if (model === undefined) return;
			notified.add(keyId);
			host.ui.notify(
				`Ariadne: Coverage key ${keyId} reused model ${model} on consecutive Attempts.`,
				"warning",
			);
		},
		reset() {
			notified.clear();
		},
	};
}

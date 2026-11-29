import type { Attempt } from "./ledger";

export interface RepeatedModelWarning {
	key: string;
	model: string;
	attempt: Attempt;
}

/**
 * Advisory hints for reusing a model across consecutive Attempts for one key.
 * A missing model breaks the sequence; warnings never influence coverage or verdicts.
 */
export function repeatedModelWarnings(
	keyId: string,
	attempts: readonly Attempt[],
): RepeatedModelWarning[] {
	const warnings: RepeatedModelWarning[] = [];
	const ordered = [...attempts].sort((a, b) => a.at - b.at);
	let previous: string | undefined;
	for (const attempt of ordered) {
		const model = attempt.model ?? attempt.usage?.model;
		if (model === undefined) {
			previous = undefined;
			continue;
		}
		if (previous === model) warnings.push({ key: keyId, model, attempt });
		previous = model;
	}
	return warnings;
}

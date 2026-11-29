import type { Branch } from "./ledger";

/**
 * Advisory ranking of candidate intents across every recorded attempt.
 *
 * Identical candidate text is grouped. Groups rank by recurrence count
 * (descending), then latest attempt time (descending), then text
 * (ascending). The ranking is display-only: it never opens a branch or
 * coverage key and never affects coverage or the seal verdict.
 */
export interface CandidateRank {
	text: string;
	count: number;
	latestAt: number;
	keyIds: string[];
}

export function rankCandidates(branches: readonly Branch[]): CandidateRank[] {
	const grouped = new Map<string, { count: number; latestAt: number; keyIds: Set<string> }>();
	for (const branch of branches) {
		for (const attempt of branch.attempts) {
			for (const text of attempt.candidateIntents) {
				const existing = grouped.get(text);
				if (existing === undefined) {
					grouped.set(text, { count: 1, latestAt: attempt.at, keyIds: new Set([branch.covers]) });
					continue;
				}
				existing.count += 1;
				if (attempt.at > existing.latestAt) existing.latestAt = attempt.at;
				existing.keyIds.add(branch.covers);
			}
		}
	}
	return [...grouped.entries()]
		.map(([text, entry]) => ({
			text,
			count: entry.count,
			latestAt: entry.latestAt,
			keyIds: [...entry.keyIds].sort((a, b) => a.localeCompare(b)),
		}))
		.sort((a, b) => b.count - a.count || b.latestAt - a.latestAt || a.text.localeCompare(b.text));
}

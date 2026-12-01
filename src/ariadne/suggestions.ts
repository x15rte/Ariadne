import type { Campaign } from "./campaign";

export type SuggestionStatus = "open" | "promoted" | "duplicate" | "ignored";

export interface Suggestion {
	id: string;
	branchId: string;
	scope: string;
	angle: string;
	evidence: string[];
	at: number;
	status: SuggestionStatus;
	reason?: string;
}

const stores = new WeakMap<Campaign, Suggestion[]>();

function store(campaign: Campaign): Suggestion[] {
	const existing = stores.get(campaign);
	if (existing !== undefined) return existing;
	const created: Suggestion[] = [];
	stores.set(campaign, created);
	return created;
}

/** A worker suggestion is runtime-only: it never enters the ledger. */
export function addSuggestion(
	campaign: Campaign,
	input: Omit<Suggestion, "id" | "status"> & { id?: string },
): Suggestion {
	const suggestion: Suggestion = {
		...input,
		id: input.id ?? input.branchId,
		status: "open",
	};
	const current = store(campaign);
	const index = current.findIndex(item => item.id === suggestion.id);
	if (index === -1) current.push(suggestion);
	else current[index] = suggestion;
	return suggestion;
}

export function listSuggestions(campaign: Campaign): Suggestion[] {
	return [...store(campaign)];
}

export function resolveSuggestion(
	campaign: Campaign,
	id: string,
	status: Exclude<SuggestionStatus, "open">,
	reason?: string,
): Suggestion | undefined {
	const current = store(campaign);
	const suggestion = current.find(item => item.id === id);
	if (suggestion === undefined) return undefined;
	suggestion.status = status;
	if (reason !== undefined) suggestion.reason = reason;
	return suggestion;
}

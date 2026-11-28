import type { AriadneConfig } from "./config";
import type { AriadneHost } from "./host";
import {
	apply,
	EVENT_CUSTOM_TYPE,
	EVENT_VERSION,
	initialState,
	type AriadneEvent,
	type AriadneEventInput,
	type AriadneState,
} from "./ledger";

export interface Campaign {
	state(): AriadneState;
	config(): AriadneConfig;
	append(input: AriadneEventInput): AriadneState;
	subscribe(listener: (state: AriadneState) => void): () => void;
}

export function createCampaign(host: AriadneHost, config: AriadneConfig): Campaign {
	let current: AriadneState | undefined;
	const listeners = new Set<(state: AriadneState) => void>();

	function readState(): AriadneState {
		current ??= initialState({
			campaignId: "",
			sessionId: host.getSessionId(),
			directorAgentId: host.getAgentIdentity().id,
			autonomy: config.autonomy,
			now: host.now(),
		});
		return current;
	}

	function notify(state: AriadneState): void {
		for (const listener of listeners) listener(state);
	}

	return {
		state: readState,
		config: () => config,
		append(input) {
			const state = readState();
			const campaignId = state.campaignId === "" ? host.newId() : state.campaignId;
			const event: AriadneEvent = {
				v: EVENT_VERSION,
				campaignId,
				seq: state.seq + 1,
				at: host.now(),
				...input,
			};
			const next = apply(state, event);
			host.appendEntry(EVENT_CUSTOM_TYPE, event);
			current = next;
			notify(next);
			return next;
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
	};
}

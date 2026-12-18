import type { AriadneConfig, ConfigSources, ResolvedConfiguration } from "./config";
import type { AriadneHost } from "./host";
import {
	apply,
	EVENT_CUSTOM_TYPE,
	EVENT_VERSION,
	initialState,
	replayEvents,
	type AriadneEvent,
	type AriadneEventInput,
	type AriadneState,
	type ReplayResult,
} from "./ledger";

export interface Campaign {
	state(): AriadneState;
	config(): AriadneConfig;
	sources(): ConfigSources;
	/** Replace the session-effective configuration without touching campaign state. */
	swapConfiguration(configuration: ResolvedConfiguration): void;
	append(input: AriadneEventInput): AriadneState;
	replay(): ReplayResult;
	reset(): AriadneState;
	subscribe(listener: (state: AriadneState) => void): () => void;
}

export function createCampaign(host: AriadneHost, initial: ResolvedConfiguration): Campaign {
	let resolved = initial;
	let current: AriadneState | undefined;
	const listeners = new Set<(state: AriadneState) => void>();

	function readState(): AriadneState {
		current ??= initialState({
			campaignId: "",
			sessionId: host.getSessionId(),
			directorAgentId: host.getAgentIdentity().id,
			autonomy: resolved.config.autonomy,
			now: host.now(),
		});
		return current;
	}

	function notify(state: AriadneState): void {
		for (const listener of listeners) listener(state);
	}

	function replace(state: AriadneState): AriadneState {
		current = state;
		notify(state);
		return state;
	}

	return {
		state: readState,
		config: () => resolved.config,
		sources: () => resolved.sources,
		swapConfiguration(configuration) {
			resolved = configuration;
		},
		append(input) {
			const state = readState();
			const campaignId = state.campaignId === "" ? host.newId() : state.campaignId;
			const identity = host.getAgentIdentity();
			const sessionId = host.getSessionId();
			const event: AriadneEvent = {
				...input,
				v: EVENT_VERSION,
				campaignId,
				seq: state.seq + 1,
				at: host.now(),
				sessionId: sessionId === "" ? state.sessionId : sessionId,
				directorAgentId: identity.kind === "main" ? identity.id : state.directorAgentId,
			};
			const next = apply(state, event);
			host.appendEntry(EVENT_CUSTOM_TYPE, event);
			return replace(next);
		},
		replay() {
			const identity = host.getAgentIdentity();
			const result = replayEvents(host.getBranch(), {
				sessionId: host.getSessionId(),
				directorAgentId: identity.kind === "main" ? identity.id : "",
				autonomy: resolved.config.autonomy,
				now: host.now(),
				agents: host.agents.list(),
			});
			replace(result.state);
			return result;
		},
		reset() {
			const identity = host.getAgentIdentity();
			return replace(
				initialState({
					campaignId: "",
					sessionId: host.getSessionId(),
					directorAgentId: identity.id,
					autonomy: resolved.config.autonomy,
					now: host.now(),
				}),
			);
		},
		subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
	};
}

import type { Autonomy } from "./config";

export const EVENT_CUSTOM_TYPE = "dev.ariadne.event";
export const EVENT_VERSION = 2;

export interface AriadneState {
	v: 2;
	campaignId: string;
	sessionId: string;
	directorAgentId: string;
	mode: boolean;
	autonomy: Autonomy;
	seq: number;
	createdAt: number;
	updatedAt: number;
}

export interface ModeEvent {
	v: 2;
	campaignId: string;
	seq: number;
	at: number;
	type: "mode";
	mode: boolean;
	autonomy: Autonomy;
}

export type AriadneEvent = ModeEvent;
export type AriadneEventInput = Omit<ModeEvent, "v" | "campaignId" | "seq" | "at">;

export interface InitialStateInput {
	campaignId: string;
	sessionId: string;
	directorAgentId: string;
	autonomy: Autonomy;
	now: number;
}

export function initialState(input: InitialStateInput): AriadneState {
	return {
		v: EVENT_VERSION,
		campaignId: input.campaignId,
		sessionId: input.sessionId,
		directorAgentId: input.directorAgentId,
		mode: false,
		autonomy: input.autonomy,
		seq: 0,
		createdAt: input.now,
		updatedAt: input.now,
	};
}

export function apply(state: AriadneState, event: AriadneEvent): AriadneState {
	return {
		...state,
		v: EVENT_VERSION,
		campaignId: event.campaignId,
		mode: event.mode,
		autonomy: event.autonomy,
		seq: event.seq,
		updatedAt: event.at,
	};
}

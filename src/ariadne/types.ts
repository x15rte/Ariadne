export interface AgentIdentity {
	kind: "main" | "sub";
	id: string;
	name: string;
	depth: number;
	parentId?: string;
}

export interface AgentLiveness {
	id: string;
	name: string;
	kind: "main" | "sub" | "advisor";
	status: "running" | "idle" | "parked" | "aborted";
	running?: boolean;
	parentId?: string;
	/** Latest work item or tool the agent reported, when the host exposes it. */
	activity?: string;
	/** Host timestamp in milliseconds of the latest reported activity. */
	lastActivity?: number;
}

export interface SessionEntryLike {
	id?: string;
	type: string;
	customType?: string;
	data?: unknown;
	content?: string;
	display?: boolean;
}

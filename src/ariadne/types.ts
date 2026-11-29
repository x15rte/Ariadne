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
}

export interface SessionEntryLike {
	id?: string;
	type: string;
	customType?: string;
	data?: unknown;
}

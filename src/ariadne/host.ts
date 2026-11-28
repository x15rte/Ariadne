import type { AriadneConfig } from "./config";

export interface AgentIdentity {
	kind: "main" | "sub";
	id: string;
	name: string;
	depth: number;
	parentId?: string;
}

export interface SessionEntryLike {
	type: string;
	customType?: string;
	data?: unknown;
}

export interface ToolCallContext {
	agent: AgentIdentity;
	signal?: AbortSignal;
	toolCallId?: string;
}

export interface ToolResult {
	content: string;
	details?: unknown;
	isError?: boolean;
}

export interface AriadneTool {
	name: string;
	description: string;
	parameters: unknown;
	defaultInactive?: boolean;
	approval?: "read" | "write" | "exec";
	execute(params: Record<string, unknown>, call: ToolCallContext): Promise<ToolResult>;
}

export interface AriadneSchemaBuilder {
	object(shape: Record<string, unknown>): unknown;
	string(): unknown;
	number(): unknown;
	boolean(): unknown;
	array(item: unknown): unknown;
	optional(schema: unknown): unknown;
	describe(schema: unknown, text: string): unknown;
	default(schema: unknown, value: unknown): unknown;
}

export interface AriadneHostEventMap {
	before_agent_start: {
		agent: AgentIdentity;
		reason: "prompt" | "revive";
		systemPrompt: string[];
	};
}

export type AriadneEventName = keyof AriadneHostEventMap;
export type AriadneHostEvent<E extends AriadneEventName> = AriadneHostEventMap[E];

export interface AriadneHostResultMap {
	before_agent_start: { systemPrompt?: string[] } | void;
}

export type AriadneHostResult<E extends AriadneEventName> = AriadneHostResultMap[E];

export type AriadneEventHandler<E extends AriadneEventName> = (
	event: AriadneHostEvent<E>,
) => AriadneHostResult<E> | Promise<AriadneHostResult<E>>;

export interface AriadneHostUI {
	notify(text: string, level: "info" | "warning" | "error"): void;
	setStatus(key: string, text: string | undefined): void;
	setWidget(key: string, content: string[] | undefined): void;
}

export interface AriadneHost {
	registerCommand(name: string, description: string, handler: (args: string) => Promise<void> | void): void;
	registerTool(tool: AriadneTool): void;
	getAllTools(): string[];
	getActiveTools(): string[];
	setActiveTools(names: string[]): Promise<void>;

	on<E extends AriadneEventName>(event: E, handler: AriadneEventHandler<E>): void;

	appendEntry(customType: string, data: unknown): void;

	getAgentIdentity(): AgentIdentity;
	getSessionId(): string;
	getConfig(): Partial<AriadneConfig>;
	now(): number;
	newId(): string;
	schema: AriadneSchemaBuilder;
	ui: AriadneHostUI;
}

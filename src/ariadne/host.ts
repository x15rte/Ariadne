import type { AriadneConfig } from "./config";
import type { AgentIdentity, AgentLiveness, SessionEntryLike } from "./types";

export type { AgentIdentity, AgentLiveness, SessionEntryLike } from "./types";

export interface StatLike {
	exists: boolean;
	isFile: boolean;
	isDirectory: boolean;
	size: number;
	mtimeMs: number;
}

export interface SendUserMessageOptions {
	attribution?: "agent" | "user";
}

export interface SubagentProgressEvent {
	agent: AgentIdentity;
	branchId?: string;
	stage?: string;
	text?: string;
	at?: number;
}

export type SubagentLifecycleStatus =
	| "started"
	| "running"
	| "idle"
	| "parked"
	| "completed"
	| "failed"
	| "aborted";

export interface SubagentLifecycleEvent extends SubagentProgressEvent {
	status: SubagentLifecycleStatus;
}

export interface CommandContext {
	newSession(): Promise<boolean>;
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
	session_start: { agent: AgentIdentity };
	session_switch: { agent: AgentIdentity };
	session_branch: { agent: AgentIdentity };
	session_tree: { agent: AgentIdentity };
	before_agent_start: {
		agent: AgentIdentity;
		reason: "prompt" | "revive";
		systemPrompt: string[];
	};
	tool_call: {
		agent: AgentIdentity;
		toolName: string;
		input: Record<string, unknown>;
		toolCallId?: string;
	};
	tool_result: {
		agent: AgentIdentity;
		toolName: string;
		input: Record<string, unknown>;
		details: unknown;
		isError: boolean;
		toolCallId?: string;
	};
	subagent_progress: SubagentProgressEvent;
	subagent_lifecycle: SubagentLifecycleEvent;
	mode_changed: { state: { vibe: { status: "inactive" | "active" } } };
	session_clear: { agent: AgentIdentity };
	session_compacting: { agent: AgentIdentity };
	session_shutdown: { agent: AgentIdentity };
}

export type AriadneEventName = keyof AriadneHostEventMap;
export type AriadneHostEvent<E extends AriadneEventName> = AriadneHostEventMap[E];

export interface AriadneHostResultMap {
	session_start: void;
	session_switch: void;
	session_branch: void;
	session_tree: void;
	before_agent_start: { systemPrompt?: string[] } | void;
	tool_call: { block?: boolean; reason?: string } | void;
	tool_result: void;
	subagent_progress: void;
	subagent_lifecycle: void;
	mode_changed: void;
	session_clear: void;
	session_compacting: { context?: string[] } | void;
	session_shutdown: void;
}

export type AriadneHostResult<E extends AriadneEventName> = AriadneHostResultMap[E];

export type AriadneEventHandler<E extends AriadneEventName> = (
	event: AriadneHostEvent<E>,
) => AriadneHostResult<E> | Promise<AriadneHostResult<E>>;

export interface AriadneHostUI {
	notify(text: string, level: "info" | "warning" | "error"): void;
	setStatus(key: string, text: string | undefined): void;
	setWidget(key: string, content: string[] | undefined): void;
	confirm(message: string): Promise<boolean>;
	overlay(content: string): Promise<boolean>;
}

export interface AriadneHostAgents {
	list(): AgentLiveness[];
	kill(id: string): Promise<void>;
}

export interface AriadneHostFs {
	stat(path: string): StatLike;
	/** Recursively lists directories and regular files beneath path, cwd-relative and sorted. */
	list(path: string): string[];
	hash(path: string): Promise<string>;
	read(path: string): Promise<string>;
	write(path: string, content: string): Promise<void>;
	rename(from: string, to: string): Promise<void>;
	remove(path: string): Promise<void>;
}

export interface AriadneMessage {
	customType: string;
	content: string;
	display?: boolean;
}

export interface CommandCompletion {
	label: string;
	value: string;
	description?: string;
}

export type CommandCompletions = (args: string) => readonly CommandCompletion[] | null;

export interface AriadneHost {
	registerCommand(
		name: string,
		description: string,
		handler: (args: string, ctx: CommandContext) => Promise<void> | void,
		getArgumentCompletions?: CommandCompletions,
	): void;
	registerTool(tool: AriadneTool): void;
	getAllTools(): string[];
	/** Returns the declared approval of a tool known to the host; host built-ins may be unknown. */
	getToolApproval(name: string): "read" | "write" | "exec" | undefined;
	getPluginSettings(): Promise<Record<string, unknown>>;
	getActiveTools(): string[];
	setActiveTools(names: string[]): Promise<void>;

	on<E extends AriadneEventName>(event: E, handler: AriadneEventHandler<E>): void;

	appendEntry(customType: string, data: unknown): void;
	getBranch(): SessionEntryLike[];
	getSessionId(): string;

	getAgentIdentity(): AgentIdentity;
	getCwd(): string;
	getConfig(): Partial<AriadneConfig>;
	/** Logs a non-fatal configuration warning without touching the TUI. */
	warn(message: string): void;
	countTokens(text: string): number;
	lspReadOnlyActions: ReadonlySet<string>;
	now(): number;
	setInterval(callback: () => void, ms: number): () => void;
	newId(): string;
	schema: AriadneSchemaBuilder;
	sessionModes: { getState(): { vibe: { status: "inactive" | "active" } } } | undefined;

	ui: AriadneHostUI;
	agents: AriadneHostAgents;
	fs: AriadneHostFs;

	sendMessage(message: AriadneMessage): void;
	isIdle(): boolean;
	sendUserMessage(text: string, options?: SendUserMessageOptions): Promise<void>;
	sendToAgent(agentId: string, text: string): Promise<{ ok: boolean; message: string }>;
}

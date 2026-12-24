import { createHash, randomUUID } from "node:crypto";
import { createReadStream, readdirSync, statSync } from "node:fs";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";
import { Tokenizer } from "@oh-my-pi/pi-agent-core";

import { sanitizeConfig, type AriadneConfig } from "./config";
import type {
	AgentIdentity,
	AriadneEventHandler,
	AriadneHost,
	AriadneHostUI,
	AriadneSchemaBuilder,
	SessionEntryLike,
} from "./host";

interface OmpChainable {
	optional(): unknown;
	describe(text: string): unknown;
	default(value: unknown): unknown;
}

interface OmpZod {
	object(shape: Record<string, unknown>): unknown;
	string(): unknown;
	number(): unknown;
	boolean(): unknown;
	array(item: unknown): unknown;
}

interface OmpAgentIdentity {
	kind: "main" | "sub";
	id: string;
	name: string;
	depth: number;
	parentId?: string;
}

interface OmpSessionEntry {
	id: string;
	type: string;
	customType?: string;
	data?: unknown;
	content?: unknown;
}

interface OmpSessionManager {
	getSessionId(): string;
	getBranch(): OmpSessionEntry[];
}

interface OmpSessionModeState {
	vibe: { status: "inactive" | "active" };
}

interface OmpSessionModes {
	getState(): OmpSessionModeState;
}

interface OmpCustomRender {
	render(): string[];
	handleInput?(data: string): void;
}

type OmpCustomDone = (result: unknown) => void;

interface OmpUI {
	notify(message: string, type?: "info" | "warning" | "error"): void;
	setStatus(key: string, text: string | undefined): void;
	setWidget(key: string, content: string[] | undefined): void;
	confirm(title: string, message: string): Promise<boolean>;
	custom(
		factory: (
			ui: unknown,
			theme: unknown,
			keybindings: unknown,
			done: OmpCustomDone,
		) => OmpCustomRender,
		options: { overlay: boolean },
	): Promise<unknown>;
}

interface OmpModel {
	tokenizer?: string;
}

interface OmpExtensionContext {
	readonly agent: OmpAgentIdentity;
	readonly ui: OmpUI;
	readonly mode?: string;
	readonly cwd: string;
	readonly sessionManager: OmpSessionManager;
	readonly sessionModes?: OmpSessionModes;
	readonly model?: OmpModel;
	setInterval(callback: () => void, ms: number): unknown;
}

interface OmpCommandContext extends OmpExtensionContext {
	newSession(): Promise<{ cancelled: boolean }>;
}

interface OmpTextContent {
	type: "text";
	text: string;
}

interface OmpToolResult {
	content: OmpTextContent[];
	details?: unknown;
	isError?: boolean;
}

interface OmpToolDefinition {
	name: string;
	label: string;
	description: string;
	parameters: unknown;
	defaultInactive?: boolean;
	approval?: "read" | "write" | "exec";
	execute(
		toolCallId: string,
		params: unknown,
		signal: AbortSignal | undefined,
		onUpdate: unknown,
		ctx: OmpExtensionContext,
	): Promise<OmpToolResult>;
}

interface OmpCommandOptions {
	description: string;
	handler(args: string, ctx: OmpCommandContext): Promise<void>;
	getArgumentCompletions?(
		args: string,
	): readonly { label: string; value: string; description?: string }[] | null;
}

interface OmpToolInfo {
	name: string;
}

interface OmpAgentSessionHandle {
	dispose?(): Promise<void>;
	abort?(): Promise<void>;
	prompt?(text: string): Promise<boolean>;
	steer?(text: string): Promise<void>;
}

interface OmpAgentRef {
	id: string;
	displayName: string;
	kind: "main" | "sub" | "advisor";
	status: "running" | "idle" | "parked" | "aborted";
	parentId?: string;
	session: OmpAgentSessionHandle | null;
	activity?: string;
	lastActivity?: number;
}

interface OmpAgentRegistry {
	list(): OmpAgentRef[];
	get(id: string): OmpAgentRef | undefined;
	isRunning(ref: OmpAgentRef): boolean;
}

interface OmpBeforeAgentStartEvent {
	reason: "prompt" | "revive";
	systemPrompt: string[];
}

interface OmpToolCallEvent {
	toolCallId: string;
	toolName: string;
	input: Record<string, unknown>;
}

interface OmpToolResultEvent {
	toolCallId: string;
	toolName: string;
	input: Record<string, unknown>;
	isError: boolean;
	details?: unknown;
}

interface OmpModeChangedEvent {
	state: OmpSessionModeState;
}

interface OmpSessionSwitchEvent {
	reason: "new" | "resume" | "fork";
	previousSessionFile: string | undefined;
}

interface OmpSessionBranchEvent {
	reason: "branch" | "fork" | "btw";
	previousSessionFile: string | undefined;
}

interface OmpSessionTreeEvent {
	newLeafId: string | null;
	oldLeafId: string | null;
}

interface OmpSessionCompactingEvent {
	sessionId: string;
}

interface OmpSubagentEvent {
	agent?: OmpAgentIdentity;
	agentId?: string;
	branchId?: string;
	stage?: string;
	text?: string;
	at?: number;
}

interface OmpSubagentLifecycleEvent extends OmpSubagentEvent {
	status: "started" | "running" | "idle" | "parked" | "completed" | "failed" | "aborted";
}

interface OmpEventMap {
	session_start: unknown;
	session_switch: OmpSessionSwitchEvent;
	session_branch: OmpSessionBranchEvent;
	session_tree: OmpSessionTreeEvent;
	session_clear: unknown;
	session_shutdown: unknown;
	"session.compacting": OmpSessionCompactingEvent;
	before_agent_start: OmpBeforeAgentStartEvent;
	tool_call: OmpToolCallEvent;
	tool_result: OmpToolResultEvent;
	subagent_progress: OmpSubagentEvent;
	subagent_lifecycle: OmpSubagentLifecycleEvent;
	mode_changed: OmpModeChangedEvent;
}

interface OmpEventResultMap {
	session_start: void;
	session_switch: void;
	session_branch: void;
	session_tree: void;
	session_clear: void;
	session_shutdown: void;
	"session.compacting": { context?: string[] } | undefined;
	before_agent_start: { systemPrompt?: string[] } | undefined;
	tool_call: { block?: boolean; reason?: string } | undefined;
	tool_result: void;
	subagent_progress: void;
	subagent_lifecycle: void;
	mode_changed: void;
}

type OmpExtensionHandler<E extends keyof OmpEventMap> = (
	event: OmpEventMap[E],
	ctx: OmpExtensionContext,
) => OmpEventResultMap[E] | Promise<OmpEventResultMap[E]>;

export interface OmpExtensionApi {
	readonly zod: OmpZod;
	readonly pi: {
		readonly AgentRegistry: {
			global(): OmpAgentRegistry;
		};
		readonly LSP_READONLY_ACTIONS: ReadonlySet<string>;
	};
	readonly logger?: { warn?(message: string): void };
	setLabel(label: string): void;
	registerCommand(name: string, options: OmpCommandOptions): void;
	registerTool(tool: OmpToolDefinition): void;
	getAllTools(): OmpToolInfo[];
	getActiveTools(): string[];
	setActiveTools(names: string[]): Promise<void>;
	on<E extends keyof OmpEventMap>(event: E, handler: OmpExtensionHandler<E>): void;
	appendEntry(customType: string, data?: unknown): void;
	sendMessage(message: { customType: string; content: string; display?: boolean }): void;
	sendUserMessage(text: string, options?: { attribution?: "agent" | "user" }): Promise<void>;
}

function toAgent(agent: OmpAgentIdentity): AgentIdentity {
	return {
		kind: agent.kind,
		id: agent.id,
		name: agent.name,
		depth: agent.depth,
		...(agent.parentId === undefined ? {} : { parentId: agent.parentId }),
	};
}

function customMessageText(content: unknown): string | undefined {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return undefined;
	const parts: string[] = [];
	for (const part of content) {
		if (typeof part !== "object" || part === null) continue;
		const record = part as Record<string, unknown>;
		if (record["type"] === "text" && typeof record["text"] === "string") {
			parts.push(record["text"]);
		}
	}
	return parts.length === 0 ? undefined : parts.join("\n");
}

function toSessionEntryLike(entry: OmpSessionEntry): SessionEntryLike {
	const mapped: SessionEntryLike = { id: entry.id, type: entry.type };
	if (entry.type === "custom") {
		if (entry.customType !== undefined) mapped.customType = entry.customType;
		if (entry.data !== undefined) mapped.data = entry.data;
	} else if (entry.type === "custom_message") {
		if (entry.customType !== undefined) mapped.customType = entry.customType;
		const content = customMessageText(entry.content);
		if (content !== undefined) mapped.content = content;
	}
	return mapped;
}

export function createOmpHost(pi: OmpExtensionApi): AriadneHost {
	let lastContext: OmpExtensionContext | undefined;
	let tokenizer: Tokenizer | undefined;
	let tokenizerModel: OmpModel | undefined;

	const currentCwd = (): string => lastContext?.cwd ?? process.cwd();

	const logWarning = (message: string): void => {
		if (pi.logger?.warn !== undefined) pi.logger.warn(message);
		else console.warn(`[ariadne] ${message}`);
	};

	const subagentIdentity = (event: OmpSubagentEvent, ctx: OmpExtensionContext): AgentIdentity => {
		if (event.agent !== undefined) return toAgent(event.agent);
		if (event.agentId !== undefined) {
			const ref = pi.pi.AgentRegistry.global().get(event.agentId);
			if (ref !== undefined) {
				return {
					kind: ref.kind === "advisor" ? "sub" : ref.kind,
					id: ref.id,
					name: ref.displayName,
					depth: 1,
					...(ref.parentId === undefined ? {} : { parentId: ref.parentId }),
				};
			}
			return { kind: "sub", id: event.agentId, name: event.agentId, depth: 1 };
		}
		return toAgent(ctx.agent);
	};

	const subagentFields = (event: OmpSubagentEvent): {
		branchId?: string;
		stage?: string;
		text?: string;
		at?: number;
	} => ({
		...(event.branchId === undefined ? {} : { branchId: event.branchId }),
		...(event.stage === undefined ? {} : { stage: event.stage }),
		...(event.text === undefined ? {} : { text: event.text }),
		...(event.at === undefined ? {} : { at: event.at }),
	});

	const schema: AriadneSchemaBuilder = {
		object: (shape) => pi.zod.object(shape),
		string: () => pi.zod.string(),
		number: () => pi.zod.number(),
		boolean: () => pi.zod.boolean(),
		array: (item) => pi.zod.array(item),
		record: () => {
			const base = pi.zod.object({});
			const object = base as {
				passthrough?(): unknown;
				loose?(): unknown;
				catchall?(value: unknown): unknown;
			};
			if (typeof object.passthrough === "function") return object.passthrough();
			if (typeof object.loose === "function") return object.loose();
			const zod = pi.zod as OmpZod & { unknown?(): unknown };
			if (typeof object.catchall === "function" && typeof zod.unknown === "function") {
				return object.catchall(zod.unknown());
			}
			return base;
		},
		optional: (value) => (value as OmpChainable).optional(),
		describe: (value, text) => (value as OmpChainable).describe(text),
		default: (value, fallback) => (value as OmpChainable).default(fallback),
	};

	const ui: AriadneHostUI = {
		notify(text, level) {
			lastContext?.ui.notify(text, level);
		},
		setStatus(key, text) {
			lastContext?.ui.setStatus(key, text);
		},
		setWidget(key, content) {
			lastContext?.ui.setWidget(key, content);
		},
		async confirm(message) {
			const ctx = lastContext;
			return ctx === undefined ? false : ctx.ui.confirm("Ariadne", message);
		},
		async overlay(content) {
			const ctx = lastContext;
			if (ctx === undefined || ctx.mode !== "tui") return false;
			await ctx.ui.custom(
				(_ui, _theme, _keybindings, done) => ({
					render: () => content.split("\n"),
					handleInput(data) {
						if (data === "\x1b") done(undefined);
					},
				}),
				{ overlay: true },
			);
			return true;
		},
	};

	const host: AriadneHost = {
		registerCommand(name, description, handler, getArgumentCompletions) {
			pi.registerCommand(name, {
				description,
				...(getArgumentCompletions === undefined ? {} : { getArgumentCompletions }),
				handler: async (args, ctx) => {
					lastContext = ctx;
					await handler(args, {
						newSession: async () => {
							const result = await ctx.newSession();
							return !result.cancelled;
						},
					});
				},
			});
		},
		registerTool(tool) {
			const approval = tool.approval ?? "read";
			pi.registerTool({
				name: tool.name,
				label: tool.name,
				description: tool.description,
				parameters: tool.parameters,
				defaultInactive: tool.defaultInactive ?? true,
				approval,
				execute: async (toolCallId, params, signal, _onUpdate, ctx) => {
					lastContext = ctx;
					const result = await tool.execute(params as Record<string, unknown>, {
						agent: toAgent(ctx.agent),
						...(signal === undefined ? {} : { signal }),
						toolCallId,
					});
					return {
						content: [{ type: "text", text: result.content }],
						details: result.details,
						...(result.isError === true ? { isError: true } : {}),
					};
				},
			});
		},
		getAllTools() {
			return pi.getAllTools().map((tool) => tool.name);
		},
		getActiveTools() {
			return pi.getActiveTools();
		},
		setActiveTools(names) {
			return pi.setActiveTools(names);
		},
		on(event, handler) {
			switch (event) {
				case "session_start": {
					const fn = handler as unknown as AriadneEventHandler<"session_start">;
					pi.on("session_start", async (_event, ctx) => {
						lastContext = ctx;
						await fn({ agent: toAgent(ctx.agent) });
					});
					return;
				}
				case "session_switch": {
					const fn = handler as unknown as AriadneEventHandler<"session_switch">;
					pi.on("session_switch", async (_event, ctx) => {
						lastContext = ctx;
						await fn({ agent: toAgent(ctx.agent) });
					});
					return;
				}
				case "session_branch": {
					const fn = handler as unknown as AriadneEventHandler<"session_branch">;
					pi.on("session_branch", async (_event, ctx) => {
						lastContext = ctx;
						await fn({ agent: toAgent(ctx.agent) });
					});
					return;
				}
				case "session_tree": {
					const fn = handler as unknown as AriadneEventHandler<"session_tree">;
					pi.on("session_tree", async (_event, ctx) => {
						lastContext = ctx;
						await fn({ agent: toAgent(ctx.agent) });
					});
					return;
				}
				case "session_clear": {
					const fn = handler as unknown as AriadneEventHandler<"session_clear">;
					pi.on("session_clear", async (_event, ctx) => {
						lastContext = ctx;
						await fn({ agent: toAgent(ctx.agent) });
					});
					return;
				}
				case "session_shutdown": {
					const fn = handler as unknown as AriadneEventHandler<"session_shutdown">;
					pi.on("session_shutdown", async (_event, ctx) => {
						lastContext = ctx;
						await fn({ agent: toAgent(ctx.agent) });
					});
					return;
				}
				case "session_compacting": {
					const fn = handler as unknown as AriadneEventHandler<"session_compacting">;
					pi.on("session.compacting", async (_event, ctx) => {
						lastContext = ctx;
						const result = (await fn({ agent: toAgent(ctx.agent) })) as
							| { context?: string[] }
							| undefined;
						if (result === undefined || result.context === undefined) return undefined;
						return { context: result.context };
					});
					return;
				}
				case "before_agent_start": {
					const fn = handler as unknown as AriadneEventHandler<"before_agent_start">;
					pi.on("before_agent_start", async (ompEvent, ctx) => {
						lastContext = ctx;
						const result = (await fn({
							agent: toAgent(ctx.agent),
							reason: ompEvent.reason,
							systemPrompt: ompEvent.systemPrompt,
						})) as { systemPrompt?: string[] } | undefined;
						if (result?.systemPrompt === undefined) return undefined;
						return { systemPrompt: result.systemPrompt };
					});
					return;
				}
				case "tool_call": {
					const fn = handler as unknown as AriadneEventHandler<"tool_call">;
					pi.on("tool_call", async (ompEvent, ctx) => {
						lastContext = ctx;
						const result = (await fn({
							agent: toAgent(ctx.agent),
							toolName: ompEvent.toolName,
							input: ompEvent.input,
							toolCallId: ompEvent.toolCallId,
						})) as { block?: boolean; reason?: string } | undefined;
						if (result === undefined) return undefined;
						return {
							...(result.block === undefined ? {} : { block: result.block }),
							...(result.reason === undefined ? {} : { reason: result.reason }),
						};
					});
					return;
				}
				case "tool_result": {
					const fn = handler as unknown as AriadneEventHandler<"tool_result">;
					pi.on("tool_result", async (ompEvent, ctx) => {
						lastContext = ctx;
						await fn({
							agent: toAgent(ctx.agent),
							toolName: ompEvent.toolName,
							input: ompEvent.input,
							details: ompEvent.details,
							isError: ompEvent.isError,
							toolCallId: ompEvent.toolCallId,
						});
					});
					return;
				}
				case "subagent_progress": {
					const fn = handler as unknown as AriadneEventHandler<"subagent_progress">;
					pi.on("subagent_progress", async (ompEvent, ctx) => {
						lastContext = ctx;
						await fn({
							agent: subagentIdentity(ompEvent, ctx),
							...subagentFields(ompEvent),
						});
					});
					return;
				}
				case "subagent_lifecycle": {
					const fn = handler as unknown as AriadneEventHandler<"subagent_lifecycle">;
					pi.on("subagent_lifecycle", async (ompEvent, ctx) => {
						lastContext = ctx;
						await fn({
							agent: subagentIdentity(ompEvent, ctx),
							status: ompEvent.status,
							...subagentFields(ompEvent),
						});
					});
					return;
				}
				case "mode_changed": {
					const fn = handler as unknown as AriadneEventHandler<"mode_changed">;
					pi.on("mode_changed", async (ompEvent, ctx) => {
						lastContext = ctx;
						await fn({ state: { vibe: { status: ompEvent.state.vibe.status } } });
					});
					return;
				}
			}
		},
		appendEntry(customType, data) {
			pi.appendEntry(customType, data);
		},
		getBranch() {
			const entries = lastContext?.sessionManager.getBranch() ?? [];
			return entries.map(toSessionEntryLike);
		},
		getSessionId() {
			return lastContext?.sessionManager.getSessionId() ?? "";
		},
		getAgentIdentity() {
			return lastContext === undefined
				? { kind: "main", id: "Main", name: "main", depth: 0 }
				: toAgent(lastContext.agent);
		},
		getCwd() {
			return currentCwd();
		},
		async getPluginSettings(): Promise<Record<string, unknown>> {
			try {
				// Dynamic import: older omp builds lack this subpath, and extension load must survive.
				const module: { getPluginSettings?: unknown } = await import(
					"@oh-my-pi/pi-coding-agent/extensibility/plugins"
				);
				const readSettings = module.getPluginSettings;
				if (typeof readSettings !== "function") {
					logWarning("@oh-my-pi/pi-coding-agent/extensibility/plugins does not export getPluginSettings; using ARIADNE_CONFIG and defaults.");
					return {};
				}
				return await (
					readSettings as (pluginName: string, cwd: string) => Promise<Record<string, unknown>>
				)("ariadne", currentCwd());
			} catch (error) {
				logWarning(
					`Could not read Ariadne plugin settings (${error instanceof Error ? error.message : String(error)}); using ARIADNE_CONFIG and defaults.`,
				);
				return {};
			}
		},
		warn: logWarning,
		getConfig(): Partial<AriadneConfig> {
			// Optional JSON overrides; invalid data falls back to the built-in defaults.
			const raw = process.env["ARIADNE_CONFIG"];
			if (raw === undefined || raw.trim() === "") return {};
			try {
				return sanitizeConfig(JSON.parse(raw), logWarning);
			} catch (error) {
				logWarning(
					`Could not parse ARIADNE_CONFIG (${error instanceof Error ? error.message : String(error)}); using plugin settings and defaults.`,
				);
				return {};
			}
		},
		countTokens(text) {
			const model = lastContext?.model;
			if (tokenizer === undefined || tokenizerModel !== model) {
				tokenizer = new Tokenizer(model);
				tokenizerModel = model;
			}
			return tokenizer.countTokens(text);
		},
		now() {
			return Date.now();
		},
		setInterval(callback, ms) {
			const ctx = lastContext;
			if (ctx === undefined) return () => {};
			const timer = ctx.setInterval(callback, ms) as NodeJS.Timeout;
			return () => {
				clearInterval(timer);
			};
		},
		isIdle() {
			const registry = pi.pi.AgentRegistry.global();
			const main = registry.list().find((ref) => ref.kind === "main");
			return main === undefined || !registry.isRunning(main);
		},
		newId() {
			return randomUUID();
		},
		schema,
		get sessionModes() {
			return lastContext?.sessionModes;
		},
		ui,
		agents: {
			list() {
				const registry = pi.pi.AgentRegistry.global();
				return registry.list().map((ref) => ({
					id: ref.id,
					name: ref.displayName,
					kind: ref.kind,
					status: ref.status,
					running: registry.isRunning(ref),
					...(ref.parentId === undefined ? {} : { parentId: ref.parentId }),
					...(ref.activity === undefined ? {} : { activity: ref.activity }),
					...(ref.lastActivity === undefined ? {} : { lastActivity: ref.lastActivity }),
				}));
			},
			async kill(id) {
				const session = pi.pi.AgentRegistry.global().get(id)?.session;
				if (session === undefined || session === null) return;
				if (typeof session.dispose === "function") {
					await session.dispose();
					return;
				}
				if (typeof session.abort === "function") {
					await session.abort();
				}
			},
		},
		fs: {
			stat(path) {
				const info = statSync(resolve(currentCwd(), path), { throwIfNoEntry: false });
				if (info === undefined) {
					return { exists: false, isFile: false, isDirectory: false, size: 0, mtimeMs: 0 };
				}
				return {
					exists: true,
					isFile: info.isFile(),
					isDirectory: info.isDirectory(),
					size: info.size,
					mtimeMs: info.mtimeMs,
				};
			},
			list(path) {
				const cwd = currentCwd();
				const root = resolve(cwd, path);
				const info = statSync(root, { throwIfNoEntry: false });
				if (info === undefined || !info.isDirectory()) return [];
				const found: string[] = [];
				const walk = (directory: string): void => {
					const entries = readdirSync(directory, { withFileTypes: true });
					for (const entry of entries) {
						const absolute = resolve(directory, entry.name);
						if (entry.isDirectory()) {
							found.push(relative(cwd, absolute).replaceAll("\\", "/"));
							walk(absolute);
						} else if (entry.isFile()) {
							found.push(relative(cwd, absolute).replaceAll("\\", "/"));
						}
					}
				};
				walk(root);
				return found.sort((a, b) => a.localeCompare(b));
			},
			async hash(path) {
				const digest = createHash("sha256");
				const stream = createReadStream(resolve(currentCwd(), path));
				const { promise, resolve: resolveStream, reject: rejectStream } =
					Promise.withResolvers<void>();
				stream.on("data", (chunk: Buffer) => {
					digest.update(chunk);
				});
				stream.on("end", () => resolveStream());
				stream.on("error", error => rejectStream(error));
				await promise;
				return digest.digest("hex");
			},
			async read(path) {
				return readFile(resolve(currentCwd(), path), "utf8");
			},
			async write(path, content) {
				const target = resolve(currentCwd(), path);
				await mkdir(dirname(target), { recursive: true });
				await writeFile(target, content, "utf8");
			},
			async rename(from, to) {
				await rename(resolve(currentCwd(), from), resolve(currentCwd(), to));
			},
			async remove(path) {
				await unlink(resolve(currentCwd(), path));
			},
		},
		sendMessage(message) {
			pi.sendMessage({
				customType: message.customType,
				content: message.content,
				display: message.display ?? true,
			});
		},
		sendUserMessage(text, options) {
			return pi.sendUserMessage(text, options);
		},
		async sendToAgent(agentId, text) {
			const session = pi.pi.AgentRegistry.global().get(agentId)?.session;
			if (session === undefined || session === null) {
				return { ok: false, message: `${agentId} has no live session.` };
			}
			if (typeof session.steer === "function") {
				await session.steer(text);
				return { ok: true, message: `Queued for ${agentId}.` };
			}
			if (typeof session.prompt === "function") {
				const accepted = await session.prompt(text);
				return {
					ok: accepted,
					message: accepted ? `Delivered to ${agentId}.` : `${agentId} did not accept the message.`,
				};
			}
			return { ok: false, message: `${agentId} cannot receive messages.` };
		},
	};

	return host;
}

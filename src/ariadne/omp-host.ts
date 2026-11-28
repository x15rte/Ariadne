import type {
	AgentIdentity,
	AriadneEventHandler,
	AriadneHost,
	AriadneHostUI,
	AriadneSchemaBuilder,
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

interface OmpSessionManager {
	getSessionId(): string;
}

interface OmpUI {
	notify(message: string, level?: "info" | "warning" | "error"): void;
	setStatus(key: string, text: string | undefined): void;
	setWidget(key: string, content: string[] | undefined): void;
}

interface OmpExtensionContext {
	readonly agent: OmpAgentIdentity;
	readonly ui: OmpUI;
	readonly sessionManager: OmpSessionManager;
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
	handler(args: string, ctx: OmpExtensionContext): Promise<void>;
}

interface OmpToolInfo {
	name: string;
}

interface OmpBeforeAgentStartEvent {
	reason: "prompt" | "revive";
	systemPrompt: string[];
}

type OmpBeforeAgentStartResult = { systemPrompt?: string[] } | undefined;

export interface OmpExtensionApi {
	readonly zod: OmpZod;
	registerCommand(name: string, options: OmpCommandOptions): void;
	registerTool(tool: OmpToolDefinition): void;
	getAllTools(): OmpToolInfo[];
	getActiveTools(): string[];
	setActiveTools(names: string[]): Promise<void>;
	on(
		event: "before_agent_start",
		handler: (
			event: OmpBeforeAgentStartEvent,
			ctx: OmpExtensionContext,
		) => OmpBeforeAgentStartResult | Promise<OmpBeforeAgentStartResult>,
	): void;
	appendEntry(customType: string, data: unknown): void;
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

export function createOmpHost(pi: OmpExtensionApi): AriadneHost {
	let lastContext: OmpExtensionContext | undefined;

	const schema: AriadneSchemaBuilder = {
		object: (shape) => pi.zod.object(shape),
		string: () => pi.zod.string(),
		number: () => pi.zod.number(),
		boolean: () => pi.zod.boolean(),
		array: (item) => pi.zod.array(item),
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
	};

	return {
		registerCommand(name, description, handler) {
			pi.registerCommand(name, {
				description,
				handler: async (args, ctx) => {
					lastContext = ctx;
					await handler(args);
				},
			});
		},
		registerTool(tool) {
			pi.registerTool({
				name: tool.name,
				label: tool.name,
				description: tool.description,
				parameters: tool.parameters,
				defaultInactive: tool.defaultInactive ?? true,
				approval: tool.approval ?? "read",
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
						...(result.isError ? { isError: true } : {}),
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
			if (event !== "before_agent_start") return;
			const beforeAgentStart = handler as unknown as AriadneEventHandler<"before_agent_start">;
			pi.on("before_agent_start", async (ompEvent, ctx) => {
				lastContext = ctx;
				const handlerResult = (await beforeAgentStart({
					agent: toAgent(ctx.agent),
					reason: ompEvent.reason,
					systemPrompt: ompEvent.systemPrompt,
				})) as unknown as { systemPrompt?: string[] } | undefined;
				if (handlerResult?.systemPrompt === undefined) return undefined;
				return { systemPrompt: handlerResult.systemPrompt };
			});
		},
		appendEntry(customType, data) {
			pi.appendEntry(customType, data);
		},
		getAgentIdentity() {
			return lastContext === undefined
				? { kind: "main", id: "Main", name: "main", depth: 0 }
				: toAgent(lastContext.agent);
		},
		getSessionId() {
			return lastContext?.sessionManager.getSessionId() ?? "";
		},
		getConfig() {
			return {};
		},
		now() {
			return Date.now();
		},
		newId() {
			return crypto.randomUUID();
		},
		schema,
		ui,
	};
}

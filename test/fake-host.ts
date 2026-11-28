import type { AriadneConfig } from "../src/ariadne/config";
import type {
	AgentIdentity,
	AriadneEventHandler,
	AriadneEventName,
	AriadneHost,
	AriadneHostEvent,
	AriadneHostResult,
	AriadneSchemaBuilder,
	AriadneTool,
	ToolResult,
} from "../src/ariadne/host";

export interface FakeEntry {
	customType: string;
	data: unknown;
}

export interface FakeNotification {
	text: string;
	level: "info" | "warning" | "error";
}

export interface FakeCommand {
	description: string;
	handler: (args: string) => Promise<void> | void;
}

const MAIN_AGENT: AgentIdentity = { kind: "main", id: "Main", name: "main", depth: 0 };

const fakeSchema: AriadneSchemaBuilder = {
	object: shape => shape,
	string: () => "string",
	number: () => "number",
	boolean: () => "boolean",
	array: item => [item],
	optional: value => value,
	describe: value => value,
	default: value => value,
};

export class FakeHost implements AriadneHost {
	readonly commands = new Map<string, FakeCommand>();
	readonly tools = new Map<string, AriadneTool>();
	readonly entries: FakeEntry[] = [];
	readonly notifications: FakeNotification[] = [];
	readonly status = new Map<string, string>();
	readonly widgets = new Map<string, string[]>();
	readonly schema = fakeSchema;

	#activeTools: string[];
	#allTools: Set<string>;
	#beforeAgentStart: AriadneEventHandler<"before_agent_start"> | undefined;
	#now = 1_700_000_000_000;
	#nextId = 1;

	constructor(activeTools: string[] = [], config: Partial<AriadneConfig> = {}) {
		this.#activeTools = [...activeTools];
		this.#allTools = new Set(activeTools);
		this.config = config;
	}

	config: Partial<AriadneConfig>;

	readonly ui = {
		notify: (text: string, level: "info" | "warning" | "error") => {
			this.notifications.push({ text, level });
		},
		setStatus: (key: string, text: string | undefined) => {
			if (text === undefined) this.status.delete(key);
			else this.status.set(key, text);
		},
		setWidget: (key: string, content: string[] | undefined) => {
			if (content === undefined) this.widgets.delete(key);
			else this.widgets.set(key, content);
		},
	};

	registerCommand(name: string, description: string, handler: FakeCommand["handler"]): void {
		this.commands.set(name, { description, handler });
	}

	registerTool(tool: AriadneTool): void {
		this.tools.set(tool.name, tool);
		this.#allTools.add(tool.name);
	}

	getAllTools(): string[] {
		return [...this.#allTools];
	}

	getActiveTools(): string[] {
		return [...this.#activeTools];
	}

	async setActiveTools(names: string[]): Promise<void> {
		this.#activeTools = [...new Set(names)];
	}

	on<E extends AriadneEventName>(event: E, handler: AriadneEventHandler<E>): void {
		if (event === "before_agent_start") {
			this.#beforeAgentStart = handler as unknown as AriadneEventHandler<"before_agent_start">;
		}
	}

	appendEntry(customType: string, data: unknown): void {
		this.entries.push({ customType, data });
	}

	getAgentIdentity(): AgentIdentity {
		return MAIN_AGENT;
	}

	getSessionId(): string {
		return "session-1";
	}

	getConfig(): Partial<AriadneConfig> {
		return this.config;
	}

	now(): number {
		return this.#now++;
	}

	newId(): string {
		return `id-${this.#nextId++}`;
	}

	async runCommand(name: string, args = ""): Promise<void> {
		const command = this.commands.get(name);
		if (!command) throw new Error(`Unknown command: ${name}`);
		await command.handler(args);
	}

	async fire(
		_event: "before_agent_start",
		payload: AriadneHostEvent<"before_agent_start">,
	): Promise<AriadneHostResult<"before_agent_start"> | undefined> {
		const handler = this.#beforeAgentStart;
		if (!handler) return undefined;
		return handler(payload);
	}

	async runTool(name: string, params: Record<string, unknown>, agent = MAIN_AGENT): Promise<ToolResult> {
		const tool = this.tools.get(name);
		if (!tool) throw new Error(`Unknown tool: ${name}`);
		return tool.execute(params, { agent });
	}
}

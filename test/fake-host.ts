import { createHash } from "node:crypto";
import { createReadStream, statSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { AriadneConfig } from "../src/ariadne/config";
import type {
	AgentIdentity,
	AgentLiveness,
	AriadneEventHandler,
	AriadneEventName,
	AriadneHost,
	AriadneHostAgents,
	AriadneHostEvent,
	AriadneHostFs,
	AriadneHostResult,
	AriadneHostUI,
	AriadneMessage,
	AriadneSchemaBuilder,
	AriadneTool,
	CommandContext,
	SessionEntryLike,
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
	handler: (args: string, ctx: CommandContext) => Promise<void> | void;
}

export interface FakeHostOptions {
	activeTools?: string[];
	config?: Partial<AriadneConfig>;
	cwd?: string;
}

const MAIN_AGENT: AgentIdentity = { kind: "main", id: "Main", name: "main", depth: 0 };

const fakeSchema: AriadneSchemaBuilder = {
	object: shape => shape,
	string: () => "string",
	number: () => "number",
	boolean: () => "boolean",
	array: item => [item],
	optional: value => value,
	describe: (value, _text) => value,
	default: (value, _fallback) => value,
};

export class FakeHost implements AriadneHost {
	readonly commands = new Map<string, FakeCommand>();
	readonly tools = new Map<string, AriadneTool>();
	readonly entries: FakeEntry[] = [];
	readonly branchEntries: SessionEntryLike[] = [];
	readonly notifications: FakeNotification[] = [];
	readonly status = new Map<string, string>();
	readonly widgets = new Map<string, string[]>();
	readonly sentUserMessages: string[] = [];
	readonly sentMessages: AriadneMessage[] = [];
	readonly kills: string[] = [];
	readonly confirmMessages: string[] = [];
	readonly schema = fakeSchema;
	readonly lspReadOnlyActions = new Set([
		"diagnostics",
		"definition",
		"type_definition",
		"implementation",
		"references",
		"hover",
		"symbols",
		"status",
		"capabilities",
	]);

	config: Partial<AriadneConfig>;
	sessionModes: AriadneHost["sessionModes"] = undefined;

	readonly ui: AriadneHostUI;
	readonly agents: AriadneHostAgents;
	readonly fs: AriadneHostFs;

	#cwd: string;
	#activeTools: string[];
	#allTools: Set<string>;
	#handlers = new Map<AriadneEventName, AriadneEventHandler<AriadneEventName>>();
	#identity: AgentIdentity = MAIN_AGENT;
	#sessionId = "session-1";
	#sessionNumber = 1;
	#now = 1_700_000_000_000;
	#nextId = 1;
	#agents: AgentLiveness[] = [];
	#intervals = new Set<{ callback: () => void; ms: number }>();
	#killFailure: string | undefined;
	#confirmResult = true;
	cancelNextNewSession = false;

	constructor(options?: FakeHostOptions);
	constructor(activeTools?: string[], config?: Partial<AriadneConfig>);
	constructor(optionsOrTools: FakeHostOptions | string[] = {}, config: Partial<AriadneConfig> = {}) {
		const options: FakeHostOptions = Array.isArray(optionsOrTools)
			? { activeTools: optionsOrTools, config }
			: optionsOrTools;
		const activeTools = options.activeTools ?? [];
		this.#activeTools = [...activeTools];
		this.#allTools = new Set(activeTools);
		this.#cwd = resolve(options.cwd ?? process.cwd());
		this.config = options.config ?? {};

		this.ui = {
			notify: (text, level) => {
				this.notifications.push({ text, level });
			},
			setStatus: (key, text) => {
				if (text === undefined) this.status.delete(key);
				else this.status.set(key, text);
			},
			setWidget: (key, content) => {
				if (content === undefined) this.widgets.delete(key);
				else this.widgets.set(key, content);
			},
			confirm: async message => {
				this.confirmMessages.push(message);
				return this.#confirmResult;
			},
		};

		this.agents = {
			list: () => [...this.#agents],
			kill: async id => {
				if (this.#killFailure !== undefined) throw new Error(this.#killFailure);
				this.kills.push(id);
				const agent = this.#agents.find(item => item.id === id);
				if (agent !== undefined) agent.status = "aborted";
			},
		};

		this.fs = {
			stat: path => {
				const stats = statSync(this.#resolvePath(path), { throwIfNoEntry: false });
				if (stats === undefined) return { exists: false, isFile: false, size: 0 };
				return { exists: true, isFile: stats.isFile(), size: stats.size };
			},
			hash: async path => {
				const digest = createHash("sha256");
				const stream = createReadStream(this.#resolvePath(path));
				const { promise, resolve: resolveStream, reject: rejectStream } = Promise.withResolvers<void>();
				stream.on("data", (chunk: Buffer) => {
					digest.update(chunk);
				});
				stream.on("end", () => resolveStream());
				stream.on("error", error => rejectStream(error));
				await promise;
				return digest.digest("hex");
			},
			write: async (path, content) => {
				const target = this.#resolvePath(path);
				await mkdir(dirname(target), { recursive: true });
				await writeFile(target, content, "utf8");
			},
		};
	}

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
		this.#handlers.set(event, handler as unknown as AriadneEventHandler<AriadneEventName>);
	}

	appendEntry(customType: string, data: unknown): void {
		this.entries.push({ customType, data });
		this.branchEntries.push({ type: "custom", customType, data });
	}

	getBranch(): SessionEntryLike[] {
		return this.branchEntries;
	}

	getSessionId(): string {
		return this.#sessionId;
	}

	setSessionId(id: string): void {
		this.#sessionId = id;
	}

	getAgentIdentity(): AgentIdentity {
		return this.#identity;
	}

	setIdentity(identity: AgentIdentity): void {
		this.#identity = identity;
	}

	getCwd(): string {
		return this.#cwd;
	}

	getConfig(): Partial<AriadneConfig> {
		return this.config;
	}

	countTokens(text: string): number {
		return Math.ceil(text.length / 4);
	}

	now(): number {
		return this.#now;
	}

	setInterval(callback: () => void, ms: number): () => void {
		const entry = { callback, ms };
		this.#intervals.add(entry);
		return () => {
			this.#intervals.delete(entry);
		};
	}

	intervalCount(): number {
		return this.#intervals.size;
	}

	async tick(): Promise<void> {
		for (const entry of [...this.#intervals]) {
			await (entry.callback as () => unknown)();
		}
	}

	advance(ms: number): void {
		this.#now += ms;
	}

	newId(): string {
		return `id-${this.#nextId++}`;
	}

	seedBranch(entries: SessionEntryLike[]): void {
		this.branchEntries.splice(0, this.branchEntries.length, ...entries);
	}

	setAgents(agents: AgentLiveness[]): void {
		this.#agents = [...agents];
	}

	/** Persistent: the given result is returned by every subsequent ui.confirm call. */
	setConfirm(result: boolean): void {
		this.#confirmResult = result;
	}

	/** Persistent: while set, every agents.kill call rejects with this message. */
	setKillFailure(message: string | undefined): void {
		this.#killFailure = message;
	}

	newSession(): void {
		this.entries.length = 0;
		this.branchEntries.length = 0;
		this.#sessionNumber += 1;
		this.#sessionId = `session-${this.#sessionNumber}`;
	}

	async runCommand(name: string, args = ""): Promise<void> {
		const command = this.commands.get(name);
		if (command === undefined) throw new Error(`Unknown command: ${name}`);
		await command.handler(args, {
			newSession: async () => {
				if (this.cancelNextNewSession) {
					this.cancelNextNewSession = false;
					return false;
				}
				this.newSession();
				return true;
			},
		});
	}

	async runTool(
		name: string,
		params: Record<string, unknown> = {},
		agent: AgentIdentity = this.#identity,
	): Promise<ToolResult> {
		const tool = this.tools.get(name);
		if (tool === undefined) throw new Error(`Unknown tool: ${name}`);
		return tool.execute(params, { agent });
	}

	async fire<E extends AriadneEventName>(
		event: E,
		payload: AriadneHostEvent<E>,
	): Promise<AriadneHostResult<E> | undefined> {
		const handler = this.#handlers.get(event);
		if (handler === undefined) return undefined;
		const typed = handler as unknown as AriadneEventHandler<E>;
		return typed(payload);
	}

	sendMessage(message: AriadneMessage): void {
		this.sentMessages.push(message);
	}

	async sendUserMessage(text: string): Promise<void> {
		this.sentUserMessages.push(text);
	}

	#resolvePath(path: string): string {
		return resolve(this.#cwd, path);
	}
}

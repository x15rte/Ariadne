import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAriadne } from "../src/ariadne/app";
import type { AriadneConfig } from "../src/ariadne/config";
import type { CommandCompletion } from "../src/ariadne/host";
import { FakeHost, type FakeEntry } from "./fake-host";

const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function makeHost(options: { config?: Partial<AriadneConfig>; activeTools?: string[] } = {}): Promise<FakeHost> {
	const cwd = mkdtempSync(join(tmpdir(), "ariadne-command-surface-"));
	dirs.push(cwd);
	const host = new FakeHost({ activeTools: options.activeTools ?? ["read"], cwd, ...(options.config === undefined ? {} : { config: options.config }) });
	await createAriadne(host);
	return host;
}

async function run(host: FakeHost, args = ""): Promise<void> {
	await host.runCommand("ariadne", args);
}

function complete(host: FakeHost, args: string): readonly CommandCompletion[] | null {
	const command = host.commands.get("ariadne");
	if (command?.getArgumentCompletions === undefined) throw new Error("ariadne has no argument completions");
	return command.getArgumentCompletions(args);
}

function values(result: readonly CommandCompletion[] | null): string[] {
	return result?.map(candidate => candidate.value) ?? [];
}

function item(host: FakeHost, args: string, label: string): CommandCompletion {
	const result = complete(host, args) ?? [];
	const found = result.find(candidate => candidate.label === label);
	if (found === undefined) {
		throw new Error(`No completion ${label} for ${JSON.stringify(args)}; got ${JSON.stringify(result)}`);
	}
	return found;
}

function entriesOf(host: FakeHost): FakeEntry[] {
	return structuredClone(host.entries);
}

function lastWarning(host: FakeHost) {
	return [...host.notifications].reverse().find(item => item.level === "warning");
}

async function setContract(host: FakeHost, goal = "Test campaign"): Promise<void> {
	const result = await host.runTool("contract", {
		goal,
		covers: [{ id: "a", description: "Property a", required: true }],
	});
	if (result.isError === true) throw new Error(result.content);
}

async function openBranch(host: FakeHost, id = "b1", covers = "a"): Promise<void> {
	const result = await host.runTool("open_branch_for_intent", {
		id,
		role: "explore",
		scope: `Probe ${id}`,
		covers,
		angle: `angle-${id}`,
	});
	if (result.isError === true) throw new Error(result.content);
}

async function bindWorker(host: FakeHost, branchId: string, agentId = branchId): Promise<void> {
	await host.fire("subagent_lifecycle", {
		agent: { kind: "sub", id: agentId, name: branchId, depth: 1, parentId: "Main" },
		status: "started",
	});
}

function steerEvents(host: FakeHost): unknown[] {
	return host.branchEntries.flatMap(entry => {
		const data = entry.data;
		if (typeof data !== "object" || data === null || Array.isArray(data)) return [];
		const record = data as Record<string, unknown>;
		return record["type"] === "steer" ? [record["steer"]] : [];
	});
}

function hintEvents(host: FakeHost): unknown[] {
	return host.branchEntries.flatMap(entry => {
		const data = entry.data;
		if (typeof data !== "object" || data === null || Array.isArray(data)) return [];
		const record = data as Record<string, unknown>;
		return record["type"] === "hint" ? [record["hint"]] : [];
	});
}

function cancelEvents(host: FakeHost): unknown[] {
	return host.branchEntries.flatMap(entry => {
		const data = entry.data;
		if (typeof data !== "object" || data === null || Array.isArray(data)) return [];
		const record = data as Record<string, unknown>;
		return record["type"] === "cancel" ? [record["cancel"]] : [];
	});
}

describe("strict command tree", () => {
	test("registered description is driven by the command specification", async () => {
		const host = await makeHost();
		const description = host.commands.get("ariadne")?.description ?? "";
		expect(description).toContain("strict");
		expect(description).toContain("/ariadne help");
	});

	test("root completions list the strict top-level commands", async () => {
		const host = await makeHost();
		const labels = (complete(host, "") ?? []).map(candidate => candidate.label);
		expect(labels).toEqual([
			"on",
			"off",
			"help",
			"config",
			"board",
			"retro",
			"export",
			"hint",
			"steer",
			"cancel",
			"seal",
			"new",
			"autonomy",
		]);
		for (const label of labels) {
			expect(item(host, "", label).description?.length ?? 0).toBeGreaterThan(0);
		}
	});

	test("unknown subcommands at the root warn with suggestions and no side effects", async () => {
		const host = await makeHost();
		const entries = entriesOf(host);
		const tools = host.getActiveTools();
		const sent = host.sentMessages.length;

		await run(host, "of");
		const warning = lastWarning(host);
		expect(warning?.text.startsWith("UNKNOWN_COMMAND:")).toBe(true);
		expect(warning?.text).toContain('"off"');
		expect(host.entries).toEqual(entries);
		expect(host.sentMessages).toHaveLength(sent);
		expect(host.sentUserMessages).toEqual([]);
		expect(host.getActiveTools()).toEqual(tools);
		expect(host.status.has("ariadne")).toBe(false);

		await run(host, "zz");
		const noGuess = lastWarning(host);
		expect(noGuess?.text.startsWith("UNKNOWN_COMMAND:")).toBe(true);
		expect(noGuess?.text).not.toContain("Did you mean");
		expect(host.entries).toEqual(entries);
	});

	test("unknown nested subcommands report UNKNOWN_COMMAND with sibling suggestions only", async () => {
		const host = await makeHost();
		const entries = entriesOf(host);

		await run(host, "config rset");
		const warning = lastWarning(host);
		expect(warning?.text.startsWith("UNKNOWN_COMMAND:")).toBe(true);
		expect(warning?.text).toContain('"reset"');
		expect(host.entries).toEqual(entries);
		expect(host.sentMessages).toEqual([]);

		await run(host, "config bogus");
		const generic = lastWarning(host);
		expect(generic?.text.startsWith("UNKNOWN_COMMAND:")).toBe(true);
		expect(generic?.text).not.toContain("Did you mean");
		expect(host.entries).toEqual(entries);
	});

	test("unknown root arguments report UNKNOWN_COMMAND without sending a directive", async () => {
		const off = await makeHost();
		await run(off, "Start the campaign now.");
		expect(lastWarning(off)?.text.startsWith("UNKNOWN_COMMAND:")).toBe(true);
		expect(off.sentUserMessages).toEqual([]);
		expect(off.entries).toEqual([]);
		expect(off.status.has("ariadne")).toBe(false);

		const on = await makeHost();
		await run(on, "on");
		const entries = entriesOf(on);
		const userMessages = [...on.sentUserMessages];
		await run(on, "some stray directive");
		expect(lastWarning(on)?.text.startsWith("UNKNOWN_COMMAND:")).toBe(true);
		expect(on.entries).toEqual(entries);
		expect(on.sentUserMessages).toEqual(userMessages);
	});

	test("wrong arity, unknown flags, and extra arguments report BAD_USAGE with usage and help hint", async () => {
		const host = await makeHost();
		const cases: { args: string; usage: string; path: string }[] = [
			{ args: "off now", usage: "/ariadne off", path: "/ariadne help off" },
			{ args: "config reset extra", usage: "/ariadne config reset", path: "/ariadne help config reset" },
			{ args: "config --bogus", usage: "/ariadne config", path: "/ariadne help config" },
			{ args: "on --bogus", usage: "/ariadne on [directive]", path: "/ariadne help on" },
			{ args: "board --bogus", usage: "/ariadne board [--overlay]", path: "/ariadne help board" },
			{ args: "board overlay", usage: "/ariadne board [--overlay]", path: "/ariadne help board" },
			{ args: "retro extra", usage: "/ariadne retro", path: "/ariadne help retro" },
			{ args: "export bogus", usage: "/ariadne export <board|retro|seal>", path: "/ariadne help export" },
		];
		for (const value of cases) {
			const entries = entriesOf(host);
			await run(host, value.args);
			const warning = lastWarning(host);
			expect(warning?.text.startsWith("BAD_USAGE:")).toBe(true);
			expect(warning?.text).toContain(value.usage);
			expect(warning?.text).toContain(value.path);
			expect(host.entries).toEqual(entries);
			expect(host.sentMessages).toEqual([]);
			expect(host.sentUserMessages).toEqual([]);
		}
	});

	test("root --help renders the index like /ariadne help", async () => {
		const host = await makeHost();
		await run(host, "help");
		const index = host.sentMessages.at(-1);
		expect(index?.customType).toBe("ariadne.help");
		expect(index?.display).toBe(true);
		host.sentMessages.length = 0;

		await run(host, "--help");
		const flagIndex = host.sentMessages.at(-1);
		expect(flagIndex?.customType).toBe("ariadne.help");
		expect(flagIndex?.content).toBe(index?.content);
		expect(host.entries).toEqual([]);
	});
});

describe("mode entry and leave commands", () => {
	test("bare /ariadne enters mode without a directive", async () => {
		const host = await makeHost();
		await run(host);
		expect(host.status.get("ariadne")).toContain("ARIADNE");
		expect(host.sentUserMessages).toEqual([]);
		expect(host.entries.map(entry => (entry.data as { type?: string }).type)).toEqual(["mode"]);
	});

	test("on [directive] enters and sends a non-blank directive after the mode message", async () => {
		const host = await makeHost();
		await run(host, "on   Start   the campaign.  ");
		expect(host.sentUserMessages).toEqual(["Start   the campaign."]);
		expect(host.outbound.map(item => item.kind)).toEqual(["message", "user"]);
		expect(host.entries.map(entry => (entry.data as { type?: string; mode?: boolean }).type)).toEqual(["mode"]);
		expect((host.entries[0]?.data as { mode?: boolean }).mode).toBe(true);
		expect(host.notifications.at(-1)?.level).toBe("info");
	});

	test("on with a whitespace-only directive treats it as absent", async () => {
		const host = await makeHost();
		await run(host, "on    ");
		expect(host.sentUserMessages).toEqual([]);
		expect(host.entries).toHaveLength(1);
		expect((host.entries[0]?.data as { type?: string }).type).toBe("mode");
	});

	test("on while active reports MODE_ALREADY_ACTIVE and sends no directive or Ledger write", async () => {
		const host = await makeHost();
		await run(host);
		const entries = entriesOf(host);
		const messages = host.sentMessages.length;
		const userMessages = host.sentUserMessages.length;

		await run(host, "on Start anyway.");

		const warning = lastWarning(host);
		expect(warning?.level).toBe("warning");
		expect(warning?.text.startsWith("MODE_ALREADY_ACTIVE:")).toBe(true);
		expect(host.entries).toEqual(entries);
		expect(host.sentMessages).toHaveLength(messages);
		expect(host.sentUserMessages).toHaveLength(userMessages);
	});

	test("off leaves Workers alive, keeps tools active, and is an info no-op when already off", async () => {
		const host = await makeHost();
		await run(host, "on");
		const active = host.getActiveTools();
		expect(active).toContain("contract");

		await run(host, "off");
		expect(host.kills).toEqual([]);
		expect(host.getActiveTools()).toEqual(active);
		expect(host.status.has("ariadne")).toBe(false);
		expect((host.entries.at(-1)?.data as { type?: string; mode?: boolean }).type).toBe("mode");
		expect((host.entries.at(-1)?.data as { mode?: boolean }).mode).toBe(false);
		expect(host.notifications.at(-1)?.level).toBe("info");

		const entriesAfter = entriesOf(host);
		const messages = host.sentMessages.length;
		await run(host, "off");
		expect(host.entries).toEqual(entriesAfter);
		expect(host.sentMessages).toHaveLength(messages);
		expect(host.notifications.at(-1)?.level).toBe("info");
		expect(host.notifications.at(-1)?.text.length ?? 0).toBeGreaterThan(0);
	});

	test("entry while Vibe is active is refused at warning level without side effects", async () => {
		const host = await makeHost();
		host.sessionModes = { getState: () => ({ vibe: { status: "active" } }) };
		const tools = host.getActiveTools();

		await run(host, "on Begin.");

		const warning = lastWarning(host);
		expect(warning?.level).toBe("warning");
		expect(warning?.text).toContain("VIBE_ACTIVE");
		expect(warning?.text.toLowerCase()).toContain("vibe");
		expect(host.entries).toEqual([]);
		expect(host.sentMessages).toEqual([]);
		expect(host.sentUserMessages).toEqual([]);
		expect(host.getActiveTools()).toEqual(tools);
	});

	test("observer Autonomy seeding and observer-without-Contract fallback stay intact", async () => {
		const host = await makeHost({ config: { autonomy: "observer" } });
		await run(host, "on");
		expect(host.entries).toHaveLength(1);
		const mode = host.entries[0]?.data as { type?: string; autonomy?: string };
		expect(mode.type).toBe("mode");
		expect(mode.autonomy).toBe("autopilot");
		expect(host.notifications.some(notif => notif.text.toLowerCase().includes("observer needs a contract"))).toBe(true);
	});
});

describe("help pages", () => {
	const DETAIL_SECTIONS = ["Usage", "Arguments", "Flags", "Preconditions", "Effects", "Error codes", "Examples"];

	test("help index lists command usages and reference sections", async () => {
		const host = await makeHost();
		await run(host, "help");
		const content = host.sentMessages[0]?.content ?? "";

		for (const usage of [
			"/ariadne",
			"/ariadne on [directive]",
			"/ariadne off",
			"/ariadne help [path...]",
			"/ariadne config",
			"/ariadne config reset",
			"/ariadne board [--overlay]",
			"/ariadne retro",
			"/ariadne export <board|retro|seal>",
			"/ariadne hint <text>",
			"/ariadne steer <branch> <text>",
			"/ariadne cancel",
			"/ariadne seal [note]",
			"/ariadne new [--template <name>]",
			"/ariadne autonomy <chair|autopilot|observer> [directive]",
		]) {
			expect(content).toContain(usage);
		}
		expect(content).not.toContain("/ariadne done");
		expect(content).toContain("/ariadne hint <text>");
		expect(content).toContain("/ariadne steer <branch> <text>");
		expect(content).toContain("/ariadne cancel");
		expect(content).not.toContain("/ariadne tell");
		expect(content).not.toContain("/ariadne stop");
		expect(content).not.toContain("/ariadne [<goal>]");
		expect(content).not.toContain("/ariadne [<goal>]".replace("<", ""));
		for (const section of ["Autonomy", "Policy", "Notices", "Director tools", "Worker-only tool", "Configuration", "Artifacts"]) {
			expect(content).toContain(section);
		}
		expect(content).not.toContain("tell, kill");
		expect(content).toContain("Steer and cancel of live Branches are also refused.");
		expect(host.sentMessages).toHaveLength(1);
	});

	test("help <path> and <path> --help render the same detailed page for each command node", async () => {
		const host = await makeHost();
		for (const path of ["on", "off", "help", "config", "config reset"]) {
			host.sentMessages.length = 0;
			await run(host, `help ${path}`);
			const viaHelp = host.sentMessages[0];
			expect(viaHelp?.customType).toBe("ariadne.help");
			expect(viaHelp?.display).toBe(true);
			const content = viaHelp?.content ?? "";
			expect(content).toContain("/ariadne");
			for (const section of DETAIL_SECTIONS) expect(content).toContain(section);

			host.sentMessages.length = 0;
			await run(host, `${path} --help`);
			const viaFlag = host.sentMessages[0];
			expect(viaFlag?.customType).toBe("ariadne.help");
			expect(viaFlag?.content).toBe(content);
		}
		expect(host.entries).toEqual([]);
	});

	test("detailed help pages carry each command's contract", async () => {
		const host = await makeHost();
		await run(host, "help on");
		const on = host.sentMessages.at(-1)?.content ?? "";
		expect(on).toContain("/ariadne on [directive]");
		expect(on).toContain("MODE_ALREADY_ACTIVE");
		expect(on).toContain("VIBE_ACTIVE");
		expect(on).toContain("Ledger");
		expect(on).toContain("short on-mode status message");
		expect(on).toContain("system prompt");
		expect(on).not.toContain("on-mode Director prompt");

		host.sentMessages.length = 0;
		await run(host, "help off");
		const off = host.sentMessages.at(-1)?.content ?? "";
		expect(off).toContain("/ariadne off");
		expect(off).toContain("Workers stay alive");
		expect(off).toContain("Ledger");
		expect(off).toContain("short off-mode status message");

		host.sentMessages.length = 0;
		await run(host, "config reset --help");
		const reset = host.sentMessages.at(-1)?.content ?? "";
		expect(reset).toContain("/ariadne config reset");
		expect(reset).toContain("session-only");
		expect(reset).toContain("ARIADNE_CONFIG");
		expect(reset).toContain("plugin settings");

		host.sentMessages.length = 0;
		await run(host, "help help");
		const help = host.sentMessages.at(-1)?.content ?? "";
		expect(help).toContain("/ariadne help [path...]");
		expect(help).toContain("UNKNOWN_COMMAND");
	});

	test("/ariadne done reports UNKNOWN_COMMAND with seal suggested and no side effects", async () => {
		const host = await makeHost();
		await run(host, "on");
		const entries = entriesOf(host);
		const messages = host.sentMessages.length;

		await run(host, "done Chair accepts the proof.");

		const warning = lastWarning(host);
		expect(warning?.level).toBe("warning");
		expect(warning?.text.startsWith("UNKNOWN_COMMAND:")).toBe(true);
		expect(warning?.text).toContain('"seal"');
		expect(host.entries).toEqual(entries);
		expect(host.sentMessages).toHaveLength(messages);
	});

	test("seal, new, and autonomy detailed help pages document their full contract", async () => {
		const host = await makeHost();
		const sections = ["Usage", "Arguments", "Flags", "Preconditions", "Effects", "Error codes", "Examples"];
		const expectations: Record<string, readonly string[]> = {
			seal: ["/ariadne seal [note]", "MODE_NOT_ACTIVE", "BAD_USAGE", "Chair", "Ledger", "incomplete"],
			new: [
				"/ariadne new [--template <name>]",
				"--template",
				"BAD_USAGE",
				"TEMPLATE_MISSING",
				"TEMPLATE_JSON_INVALID",
				"Contract",
				"Ledger",
				"short on-mode status message",
				"system prompt",
			],
			autonomy: [
				"/ariadne autonomy <chair|autopilot|observer> [directive]",
				"OBSERVER_NEEDS_CONTRACT",
				"BAD_USAGE",
				"mode event",
				"directive",
				"short on-mode status message",
				"system prompt",
			],
		};
		for (const [path, expected] of Object.entries(expectations)) {
			host.sentMessages.length = 0;
			await run(host, `help ${path}`);
			const viaHelp = host.sentMessages[0];
			expect(viaHelp?.customType).toBe("ariadne.help");
			expect(viaHelp?.display).toBe(true);
			const content = viaHelp?.content ?? "";
			for (const section of sections) expect(content).toContain(section);
			for (const text of expected) expect(content).toContain(text);
			expect(content).not.toContain("on-mode Director prompt");

			host.sentMessages.length = 0;
			await run(host, `${path} --help`);
			const viaFlag = host.sentMessages[0];
			expect(viaFlag?.customType).toBe("ariadne.help");
			expect(viaFlag?.content).toBe(content);
		}
		expect(host.entries).toEqual([]);
	});

	test("board, retro, and export detailed help pages document their full contract", async () => {
		const host = await makeHost();
		for (const path of ["board", "retro", "export"]) {
			host.sentMessages.length = 0;
			await run(host, `help ${path}`);
			const viaHelp = host.sentMessages[0];
			expect(viaHelp?.customType).toBe("ariadne.help");
			expect(viaHelp?.display).toBe(true);
			const content = viaHelp?.content ?? "";
			expect(content).toContain(`/ariadne ${path}`);
			for (const section of DETAIL_SECTIONS) expect(content).toContain(section);

			host.sentMessages.length = 0;
			await run(host, `${path} --help`);
			const viaFlag = host.sentMessages[0];
			expect(viaFlag?.customType).toBe("ariadne.help");
			expect(viaFlag?.content).toBe(content);
		}
		expect(host.entries).toEqual([]);

		await run(host, "help board");
		const board = host.sentMessages.at(-1)?.content ?? "";
		expect(board).toContain("/ariadne board [--overlay]");
		expect(board).toContain("--overlay");
		expect(board).toContain("MODE_NOT_ACTIVE");
		expect(board).toContain("BAD_USAGE");
		expect(board).toContain("boardSnapshot");

		host.sentMessages.length = 0;
		await run(host, "help retro");
		const retro = host.sentMessages.at(-1)?.content ?? "";
		expect(retro).toContain("/ariadne retro");
		expect(retro).toContain("MODE_NOT_ACTIVE");
		expect(retro).toContain("BAD_USAGE");
		expect(retro).toContain("Coverage key");

		host.sentMessages.length = 0;
		await run(host, "help export");
		const exportHelp = host.sentMessages.at(-1)?.content ?? "";
		expect(exportHelp).toContain("/ariadne export <board|retro|seal>");
		expect(exportHelp).toContain("NO_CAMPAIGN");
		expect(exportHelp).toContain("NO_SEAL_RECEIPT");
		expect(exportHelp).toContain("MODE_NOT_ACTIVE");
		expect(exportHelp).toContain("BAD_USAGE");
		expect(exportHelp).toContain("exports/");
	});

	test("unknown help paths report UNKNOWN_COMMAND and send no help message", async () => {
		const host = await makeHost();
		for (const args of ["help bogus", "help config bogus", "help on extra"]) {
			await run(host, args);
			expect(lastWarning(host)?.text.startsWith("UNKNOWN_COMMAND:")).toBe(true);
			expect(host.sentMessages).toEqual([]);
		}
		expect(host.entries).toEqual([]);
	});
});

describe("inspection and export commands", () => {
	test("board renders the digest and refuses while Ariadne mode is off with MODE_NOT_ACTIVE", async () => {
		const host = await makeHost();
		await run(host, "board");
		const warning = lastWarning(host);
		expect(warning?.level).toBe("warning");
		expect(warning?.text.startsWith("MODE_NOT_ACTIVE:")).toBe(true);
		expect(host.entries).toEqual([]);
		expect(host.sentMessages).toEqual([]);
		expect(host.overlayContents).toEqual([]);

		await run(host, "on");
		await setContract(host);
		host.sentMessages.length = 0;
		await run(host, "board");
		const board = host.sentMessages.at(-1);
		expect(board?.customType).toBe("ariadne.board");
		expect(board?.display).toBe(true);
		expect(board?.content).toContain("Test campaign");
	});

	test("board --overlay opens the overlay, falls back to the transcript, and rejects positional, unknown, or extra arguments", async () => {
		const host = await makeHost();
		await run(host, "on");
		await setContract(host);
		await openBranch(host);
		const entries = entriesOf(host);
		const messages = host.sentMessages.length;
		const files = host.fs.list(".omp/ariadne");

		for (const args of ["board overlay", "board --bogus", "board --overlay extra"]) {
			await run(host, args);
			const warning = lastWarning(host);
			expect(warning?.level).toBe("warning");
			expect(warning?.text.startsWith("BAD_USAGE:")).toBe(true);
			expect(warning?.text).toContain("/ariadne board [--overlay]");
			expect(warning?.text).toContain("--overlay");
			expect(host.entries).toEqual(entries);
			expect(host.sentMessages).toHaveLength(messages);
			expect(host.overlayContents).toEqual([]);
			expect(host.fs.list(".omp/ariadne")).toEqual(files);
			expect(host.renames).toEqual([]);
		}

		await run(host, "board --overlay");
		expect(host.overlayContents).toHaveLength(1);
		expect(host.overlayContents.at(-1)).toContain("Test campaign");
		expect(host.sentMessages).toHaveLength(messages);

		host.setOverlayAvailable(false);
		await run(host, "board --overlay");
		expect(host.overlayContents).toHaveLength(1);
		expect(host.sentMessages.at(-1)?.customType).toBe("ariadne.board");
		expect(host.sentMessages.at(-1)?.content).toContain("Test campaign");
	});

	test("board overlay also refuses while Ariadne mode is off without opening the overlay", async () => {
		const host = await makeHost();
		await run(host, "board --overlay");
		const warning = lastWarning(host);
		expect(warning?.level).toBe("warning");
		expect(warning?.text.startsWith("MODE_NOT_ACTIVE:")).toBe(true);
		expect(host.overlayContents).toEqual([]);
		expect(host.sentMessages).toEqual([]);
		expect(host.entries).toEqual([]);
	});

	test("retro renders Attempts by Coverage key, requires mode on, and rejects extra arguments", async () => {
		const host = await makeHost();
		await run(host, "retro");
		const offWarning = lastWarning(host);
		expect(offWarning?.level).toBe("warning");
		expect(offWarning?.text.startsWith("MODE_NOT_ACTIVE:")).toBe(true);
		expect(host.sentMessages).toEqual([]);
		expect(host.entries).toEqual([]);

		await run(host, "on");
		await setContract(host);
		await openBranch(host);
		const report = await host.runTool("report", {
			id: "b1",
			outcome: "progress",
			summary: "progress b1",
			review: "solid",
		});
		expect(report.isError).not.toBe(true);
		const entries = entriesOf(host);
		host.sentMessages.length = 0;

		await run(host, "retro");
		const retro = host.sentMessages.at(-1);
		expect(retro?.customType).toBe("ariadne.retro");
		expect(retro?.display).toBe(true);
		expect(retro?.content).toContain("angle-b1");
		expect(retro?.content).toContain("review=solid");
		expect(retro?.content).toContain("## a");

		await run(host, "retro extra");
		const usageWarning = lastWarning(host);
		expect(usageWarning?.level).toBe("warning");
		expect(usageWarning?.text.startsWith("BAD_USAGE:")).toBe(true);
		expect(usageWarning?.text).toContain("/ariadne retro");
		expect(host.entries).toEqual(entries);
		expect(host.sentMessages).toHaveLength(1);
	});

	test("export enforces Campaign, mode, and Seal receipt preconditions with warning codes", async () => {
		const host = await makeHost();
		await run(host, "export board");
		let warning = lastWarning(host);
		expect(warning?.level).toBe("warning");
		expect(warning?.text.startsWith("NO_CAMPAIGN:")).toBe(true);
		expect(host.entries).toEqual([]);
		expect(host.sentMessages).toEqual([]);
		expect(host.fs.list(".omp/ariadne")).toEqual([]);

		await run(host, "export seal");
		warning = lastWarning(host);
		expect(warning?.level).toBe("warning");
		expect(warning?.text.startsWith("NO_CAMPAIGN:")).toBe(true);
		expect(host.entries).toEqual([]);

		await run(host, "on");
		await setContract(host);
		await run(host, "off");
		const entries = entriesOf(host);
		host.sentMessages.length = 0;

		for (const source of ["board", "retro"]) {
			await run(host, `export ${source}`);
			warning = lastWarning(host);
			expect(warning?.level).toBe("warning");
			expect(warning?.text.startsWith("MODE_NOT_ACTIVE:")).toBe(true);
		}
		expect(host.entries).toEqual(entries);
		expect(host.sentMessages).toEqual([]);
		expect(host.fs.list(".omp/ariadne")).toEqual([]);

		await run(host, "export seal");
		warning = lastWarning(host);
		expect(warning?.level).toBe("warning");
		expect(warning?.text.startsWith("NO_SEAL_RECEIPT:")).toBe(true);
		expect(warning?.text).toContain("no seal receipt");
		expect(host.fs.list(".omp/ariadne")).toEqual([]);
		expect(host.sentMessages).toEqual([]);
	});

	test("export writes board and retro Markdown and JSON with the existing formats", async () => {
		const host = await makeHost();
		await run(host, "on");
		await setContract(host);
		await openBranch(host);
		await host.runTool("report", {
			id: "b1",
			outcome: "progress",
			summary: "progress b1",
			candidateIntents: ["candidate intent"],
			review: "solid",
		});
		const expectedBoard = await host.runTool("board", { detail: "full", readOnly: true });
		const expectedRetro = await host.runTool("retro", {});
		const entries = entriesOf(host);
		const id = (host.entries[0]?.data as { campaignId?: string } | undefined)?.campaignId ?? "";
		expect(id.length).toBeGreaterThan(0);
		host.sentMessages.length = 0;

		await run(host, "export board");
		const boardMarkdown = await host.fs.read(`.omp/ariadne/${id}/exports/board.md`);
		const boardJson = JSON.parse(await host.fs.read(`.omp/ariadne/${id}/exports/board.json`)) as {
			campaignId: string;
			receipt: unknown;
		};
		expect(boardMarkdown).toBe(expectedBoard.content);
		expect(boardJson).toEqual(JSON.parse(JSON.stringify(expectedBoard.details)));
		expect(boardJson.campaignId).toBe(id);
		expect(boardJson.receipt).toBeNull();
		expect(host.notifications.at(-1)?.level).toBe("info");
		expect(host.notifications.at(-1)?.text).toContain("exported board");

		await run(host, "export retro");
		const retroMarkdown = await host.fs.read(`.omp/ariadne/${id}/exports/retro.md`);
		const retroJson = JSON.parse(await host.fs.read(`.omp/ariadne/${id}/exports/retro.json`)) as {
			contract: { goal: string };
		};
		expect(retroMarkdown).toBe(expectedRetro.content);
		expect(retroJson).toEqual(JSON.parse(JSON.stringify(expectedRetro.details)));
		expect(retroJson.contract.goal).toBe("Test campaign");
		expect(host.notifications.at(-1)?.text).toContain("exported retro");
		expect(host.entries).toEqual(entries);
		expect(host.sentMessages).toEqual([]);
	});

	test("export rejects missing and invalid sources with BAD_USAGE and no side effects", async () => {
		const host = await makeHost();
		for (const args of ["export", "export bogus", "export --bogus", "export board extra", "export seal extra"]) {
			await run(host, args);
			const warning = lastWarning(host);
			expect(warning?.level).toBe("warning");
			expect(warning?.text.startsWith("BAD_USAGE:")).toBe(true);
			expect(warning?.text).toContain("/ariadne export <board|retro|seal>");
			expect(host.entries).toEqual([]);
			expect(host.sentMessages).toEqual([]);
			expect(host.fs.list(".omp/ariadne")).toEqual([]);
		}
	});
});

describe("completion contract end to end", () => {
	test("config completion replaces the whole argument prefix with a valid invocation", async () => {
		const host = await makeHost();
		const resetItem = item(host, "config r", "reset");
		expect(resetItem.value).toBe("config reset");
		expect(item(host, "config ", "reset").value).toBe("config reset");

		await run(host, resetItem.value);
		expect(host.notifications.at(-1)?.level).toBe("warning");
		expect(host.notifications.at(-1)?.text).toContain("session-only");
	});

	test("top-level completion values are complete invocations with descriptions and state notes", async () => {
		const host = await makeHost();
		const boardOff = item(host, "", "board");
		expect(boardOff.value).toBe("board");
		expect(boardOff.description).toContain("Ariadne mode on");
		expect(item(host, "", "on").description).toContain("Enter Ariadne mode");

		await run(host);
		const boardOn = item(host, "", "board");
		expect(boardOn.description).not.toContain("Requires Ariadne mode on");
		const onActive = item(host, "", "on");
		expect(onActive.description?.toLowerCase() ?? "").toContain("already active");
	});

	test("selections that require more input append a trailing space; terminal ones do not", async () => {
		const host = await makeHost();
		expect(item(host, "", "hint").value).toBe("hint ");
		expect(item(host, "", "export").value).toBe("export ");
		expect(item(host, "", "autonomy").value).toBe("autonomy ");
		expect(item(host, "", "on").value).toBe("on");
		expect(item(host, "", "config").value).toBe("config");
		expect(item(host, "config ", "reset").value).toBe("config reset");

		expect(item(host, "new ", "--template").value).toBe("new --template ");
		await host.fs.write(".omp/ariadne/templates/alpha.json", "{}");
		const template = item(host, "new --template ", "alpha");
		expect(template.value).toBe("new --template alpha ");
		expect(template.description?.length ?? 0).toBeGreaterThan(0);
	});

	test("completion values replace the whole prefix for inspection and export commands", async () => {
		const host = await makeHost();
		expect(item(host, "export ", "board").value).toBe("export board");
		expect(item(host, "export ", "retro").value).toBe("export retro");
		expect(item(host, "export ", "seal").value).toBe("export seal");
		expect(item(host, "autonomy ", "observer").value).toBe("autonomy observer");
		expect(item(host, "board ", "--overlay").value).toBe("board --overlay");
		expect(complete(host, "board overlay ")).toBeNull();
		expect(complete(host, "board --overlay ")).toBeNull();
		expect(complete(host, "export board ")).toBeNull();
	});

	test("board and export completions keep choices visible and describe state requirements", async () => {
		const off = await makeHost();
		const offOverlay = item(off, "board ", "--overlay");
		expect(offOverlay.value).toBe("board --overlay");
		expect(offOverlay.description).toContain("overlay");
		expect(offOverlay.description).toContain("Ariadne mode on");
		expect(values(complete(off, "export "))).toEqual(["export board", "export retro", "export seal"]);
		const offBoard = item(off, "export ", "board");
		expect(offBoard.description).toContain("Ariadne mode on");
		expect(offBoard.description).toContain("active Campaign");
		const offRetro = item(off, "export ", "retro");
		expect(offRetro.description).toContain("Ariadne mode on");
		expect(offRetro.description).toContain("active Campaign");
		const offSeal = item(off, "export ", "seal");
		expect(offSeal.description).toContain("Seal receipt");
		expect(complete(off, "board --")).not.toBeNull();

		const on = await makeHost();
		await run(on, "on");
		await setContract(on);
		const onOverlay = item(on, "board ", "--overlay");
		expect(onOverlay.value).toBe("board --overlay");
		expect(onOverlay.description).not.toContain("Requires Ariadne mode on");
		const onBoard = item(on, "export ", "board");
		expect(onBoard.description).not.toContain("Requires");
		const onRetro = item(on, "export ", "retro");
		expect(onRetro.description).not.toContain("Requires");
		const onSeal = item(on, "export ", "seal");
		expect(onSeal.description).toContain("Seal receipt");
	});
});

describe("guidance and worker control commands", () => {
	test("hint requires mode on, records a durable Chair Hint, rejects blank text, and offers no completion", async () => {
		const off = await makeHost();
		await run(off, "hint Prefer the existing parser.");
		const offWarning = lastWarning(off);
		expect(offWarning?.level).toBe("warning");
		expect(offWarning?.text.startsWith("MODE_NOT_ACTIVE:")).toBe(true);
		expect(off.entries).toEqual([]);
		expect(off.notifications.at(-1)?.level).toBe("warning");
		expect(complete(off, "hint ")).toBeNull();

		await run(off, "on");
		await setContract(off);
		await run(off, "hint   Prefer   the existing parser.  ");
		expect(off.notifications.at(-1)?.level).toBe("info");
		expect(off.notifications.at(-1)?.text).toContain("Hint recorded:");
		const hints = hintEvents(off);
		expect(hints).toHaveLength(1);
		expect(hints[0]).toMatchObject({
			text: "Prefer   the existing parser.",
			author: "human",
		});

		const entries = entriesOf(off);
		await run(off, "hint    ");
		const blank = lastWarning(off);
		expect(blank?.level).toBe("warning");
		expect(blank?.text.startsWith("BAD_USAGE:")).toBe(true);
		expect(blank?.text).toContain("/ariadne hint <text>");
		expect(off.entries).toEqual(entries);
		expect(complete(off, "hint ")).toBeNull();
		expect(complete(off, "hint some words")).toBeNull();
	});

	test("steer refuses mode, observer, unknown, terminal, text, and worker preconditions without side effects", async () => {
		const host = await makeHost();
		await run(host, "steer b1 Check the parser.");
		let warning = lastWarning(host);
		expect(warning?.level).toBe("warning");
		expect(warning?.text.startsWith("MODE_NOT_ACTIVE:")).toBe(true);
		expect(host.deliveries).toEqual([]);
		expect(host.entries).toEqual([]);

		await run(host, "on");
		await setContract(host);
		await openBranch(host, "b1");
		let entries = entriesOf(host);

		await run(host, "steer absent Check the parser.");
		warning = lastWarning(host);
		expect(warning?.level).toBe("warning");
		expect(warning?.text.startsWith("UNKNOWN_BRANCH:")).toBe(true);
		expect(warning?.text).toContain("absent");
		expect(host.deliveries).toEqual([]);
		expect(host.entries).toEqual(entries);

		await run(host, "steer b1   ");
		warning = lastWarning(host);
		expect(warning?.level).toBe("warning");
		expect(warning?.text.startsWith("BAD_USAGE:")).toBe(true);
		expect(warning?.text).toContain("/ariadne steer <branch> <text>");
		expect(host.deliveries).toEqual([]);
		expect(host.entries).toEqual(entries);

		await run(host, "steer b1 Check the parser.");
		warning = lastWarning(host);
		expect(warning?.level).toBe("warning");
		expect(warning?.text.startsWith("NO_WORKER:")).toBe(true);
		expect(warning?.text).toContain("b1");
		expect(host.deliveries).toEqual([]);
		expect(host.entries).toEqual(entries);

		await bindWorker(host, "b1", "b1-worker");
		const report = await host.runTool("report", { id: "b1", outcome: "blocked", summary: "blocked" });
		expect(report.isError).not.toBe(true);
		entries = entriesOf(host);
		await run(host, "steer b1 Check the parser.");
		warning = lastWarning(host);
		expect(warning?.level).toBe("warning");
		expect(warning?.text.startsWith("TERMINAL_BRANCH:")).toBe(true);
		expect(warning?.text).toContain("b1");
		expect(warning?.text).toContain("cannot be steered");
		expect(host.deliveries).toEqual([]);
		expect(host.entries).toEqual(entries);
		expect(steerEvents(host)).toEqual([]);

		const observer = await makeHost();
		await run(observer, "on");
		await setContract(observer);
		await openBranch(observer, "b1");
		await bindWorker(observer, "b1", "b1-worker");
		await run(observer, "autonomy observer");
		const observerEntries = entriesOf(observer);
		await run(observer, "steer b1 Check the parser.");
		warning = lastWarning(observer);
		expect(warning?.level).toBe("warning");
		expect(warning?.text.startsWith("OBSERVER_BLOCKED:")).toBe(true);
		expect(warning?.text).toContain("Steer");
		expect(observer.deliveries).toEqual([]);
		expect(observer.entries).toEqual(observerEntries);
	});

	test("steer delivers case-insensitively, records the Chair Steer after success, and reports delivery failures", async () => {
		const host = await makeHost();
		await run(host, "on");
		await setContract(host);
		await openBranch(host, "b1");
		await bindWorker(host, "b1", "b1-worker");
		const at = host.now();

		await run(host, "steer B1   Check   the   parser.  ");

		expect(host.deliveries).toEqual([{ agentId: "b1-worker", text: "Check   the   parser." }]);
		expect(steerEvents(host)).toEqual([
			{ at, branchId: "b1", agentId: "b1-worker", text: "Check   the   parser.", author: "human" },
		]);
		expect(host.notifications.at(-1)?.level).toBe("info");
		expect(host.notifications.at(-1)?.text).toContain("b1-worker");

		host.setSendFailure("worker offline");
		const entries = entriesOf(host);
		const deliveries = host.deliveries.length;
		await run(host, "steer b1 Second message.");
		const notice = host.notifications.at(-1);
		expect(notice?.level).toBe("error");
		expect(notice?.text.startsWith("STEER_FAILED:")).toBe(true);
		expect(notice?.text).toContain("worker offline");
		expect(host.deliveries).toHaveLength(deliveries);
		expect(steerEvents(host)).toHaveLength(1);
		expect(host.entries).toEqual(entries);
	});

	test("cancel enforces mode and observer preconditions, no-ops with zero live Branches, and cancels each live Branch", async () => {
		const off = await makeHost();
		await run(off, "cancel");
		let warning = lastWarning(off);
		expect(warning?.level).toBe("warning");
		expect(warning?.text.startsWith("MODE_NOT_ACTIVE:")).toBe(true);
		expect(off.entries).toEqual([]);
		expect(off.kills).toEqual([]);

		await run(off, "on");
		const entries = entriesOf(off);
		await run(off, "cancel");
		expect(off.notifications.at(-1)?.level).toBe("info");
		expect(off.notifications.at(-1)?.text).toBe("Canceled 0 live Branch(es).");
		expect(off.entries).toEqual(entries);
		expect(off.kills).toEqual([]);
		expect(cancelEvents(off)).toEqual([]);

		const host = await makeHost();
		await run(host, "on");
		await setContract(host);
		await openBranch(host, "b1");
		await openBranch(host, "b2");
		await bindWorker(host, "b1", "b1-worker");
		await bindWorker(host, "b2", "b2-worker");
		await run(host, "cancel");
		expect(host.kills).toEqual(["b1-worker", "b2-worker"]);
		expect(cancelEvents(host)).toHaveLength(2);
		expect(host.notifications.at(-1)?.level).toBe("info");
		expect(host.notifications.at(-1)?.text).toBe("Canceled 2 live Branch(es).");

		const observer = await makeHost();
		await run(observer, "on");
		await setContract(observer);
		await openBranch(observer, "b1");
		await run(observer, "autonomy observer");
		const observerEntries = entriesOf(observer);
		await run(observer, "cancel");
		warning = lastWarning(observer);
		expect(warning?.level).toBe("warning");
		expect(warning?.text.startsWith("OBSERVER_BLOCKED:")).toBe(true);
		expect(warning?.text).toContain("cancel");
		expect(observer.kills).toEqual([]);
		expect(observer.entries).toEqual(observerEntries);
	});

	test("cancel continues after a per-Branch failure, reports it at error level, and reports the final count", async () => {
		const host = await makeHost();
		await run(host, "on");
		await setContract(host);
		await openBranch(host, "b1");
		await openBranch(host, "b2");
		await bindWorker(host, "b1", "b1-worker");
		host.setKillFailure("worker offline");
		const notifications = host.notifications.length;
		const entries = entriesOf(host);

		await run(host, "cancel");

		const recent = host.notifications.slice(notifications);
		const errors = recent.filter(item => item.level === "error");
		expect(errors).toHaveLength(1);
		expect(errors[0]?.text.startsWith("CANCEL_FAILED:")).toBe(true);
		expect(errors[0]?.text).toContain("worker offline");
		expect(recent.at(-1)?.level).toBe("info");
		expect(recent.at(-1)?.text).toBe("Canceled 1 live Branch(es).");
		expect(host.kills).toEqual([]);
		expect(cancelEvents(host)).toHaveLength(1);
		expect(entriesOf(host).length).toBeGreaterThan(entries.length);
	});

	test("text arguments capture leading single-hyphen text while unknown long flags still fail", async () => {
		const host = await makeHost();
		await run(host, "on - start");
		expect(host.sentUserMessages).toEqual(["- start"]);

		await run(host, "hint - Prefer the existing parser.");
		expect(host.notifications.at(-1)?.level).toBe("info");
		expect(hintEvents(host)).toEqual([
			expect.objectContaining({ text: "- Prefer the existing parser.", author: "human" }),
		]);

		await run(host, "seal - accepted");
		expect(host.notifications.at(-1)?.level).toBe("info");
		expect(host.sentMessages.at(-1)?.customType).toBe("ariadne.seal");

		const hostWithWorker = await makeHost();
		await run(hostWithWorker, "on");
		await setContract(hostWithWorker);
		await openBranch(hostWithWorker, "b1");
		await bindWorker(hostWithWorker, "b1", "b1-worker");
		await run(hostWithWorker, "steer b1 - check this");
		expect(hostWithWorker.deliveries).toEqual([{ agentId: "b1-worker", text: "- check this" }]);

		await run(hostWithWorker, "hint --bogus");
		expect(lastWarning(hostWithWorker)?.text.startsWith("BAD_USAGE:")).toBe(true);
	});

	test("tell and stop report UNKNOWN_COMMAND with steer and cancel suggestions", async () => {
		const host = await makeHost();
		await run(host, "on");
		const entries = entriesOf(host);
		const messages = host.sentMessages.length;

		for (const [args, replacement] of [
			["tell b1 Check the parser.", "steer"],
			["stop", "cancel"],
		] as const) {
			await run(host, args);
			const warning = lastWarning(host);
			expect(warning?.level).toBe("warning");
			expect(warning?.text.startsWith("UNKNOWN_COMMAND:")).toBe(true);
			expect(warning?.text).toContain(`"${replacement}"`);
			expect(host.entries).toEqual(entries);
			expect(host.sentMessages).toHaveLength(messages);
			expect(host.deliveries).toEqual([]);
		}
	});

	test("hint, steer, and cancel detailed help pages document preconditions, effects, errors, and examples", async () => {
		const host = await makeHost();
		const sections = ["Usage", "Arguments", "Flags", "Preconditions", "Effects", "Error codes", "Examples"];
		const expectations: Record<string, readonly string[]> = {
			hint: ["/ariadne hint <text>", "MODE_NOT_ACTIVE", "BAD_USAGE", "Hint", "Ledger", "Chair", "brief"],
			steer: [
				"/ariadne steer <branch> <text>",
				"MODE_NOT_ACTIVE",
				"OBSERVER_BLOCKED",
				"UNKNOWN_BRANCH",
				"TERMINAL_BRANCH",
				"NO_WORKER",
				"STEER_FAILED",
				"BAD_USAGE",
				"Steer",
				"Ledger",
				"case-insensitive",
			],
			cancel: [
				"/ariadne cancel",
				"MODE_NOT_ACTIVE",
				"OBSERVER_BLOCKED",
				"CANCEL_FAILED",
				"BAD_USAGE",
				"Canceled 0 live Branch(es).",
				"Ledger",
			],
		};
		for (const [path, expected] of Object.entries(expectations)) {
			host.sentMessages.length = 0;
			await run(host, `help ${path}`);
			const viaHelp = host.sentMessages[0];
			expect(viaHelp?.customType).toBe("ariadne.help");
			expect(viaHelp?.display).toBe(true);
			const content = viaHelp?.content ?? "";
			for (const section of sections) expect(content).toContain(section);
			for (const text of expected) expect(content).toContain(text);
			expect(content).not.toContain("on-mode Director prompt");

			host.sentMessages.length = 0;
			await run(host, `${path} --help`);
			const viaFlag = host.sentMessages[0];
			expect(viaFlag?.customType).toBe("ariadne.help");
			expect(viaFlag?.content).toBe(content);
		}
		expect(host.entries).toEqual([]);
	});
});

describe("campaign lifecycle commands", () => {
	function noteEvents(host: FakeHost): Record<string, unknown>[] {
		return host.branchEntries.flatMap(entry => {
			const data = entry.data;
			if (typeof data !== "object" || data === null || Array.isArray(data)) return [];
			const record = data as Record<string, unknown>;
			return record["type"] === "note" ? [record["note"] as Record<string, unknown>] : [];
		});
	}

	function eventTypes(host: FakeHost): string[] {
		return host.entries.map(entry => {
			const data = entry.data;
			return typeof data === "object" && data !== null
				? String((data as Record<string, unknown>)["type"])
				: "";
		});
	}

	test("seal requires Ariadne mode on, ignores blank notes, and works without a Contract", async () => {
		const off = await makeHost();
		await run(off, "seal Chair accepts the proof.");
		const warning = lastWarning(off);
		expect(warning?.level).toBe("warning");
		expect(warning?.text.startsWith("MODE_NOT_ACTIVE:")).toBe(true);
		expect(off.entries).toEqual([]);
		expect(off.sentMessages).toEqual([]);

		const host = await makeHost();
		await run(host, "on");
		const before = noteEvents(host).length;
		await run(host, "seal    ");
		const blankReport = host.sentMessages.at(-1);
		expect(blankReport?.customType).toBe("ariadne.seal");
		expect(blankReport?.content).toContain("incomplete");
		expect(noteEvents(host)).toHaveLength(before);
	});

	test("seal journals a non-blank Chair note before the Seal, preserves inner text, and posts the report", async () => {
		const host = await makeHost();
		await run(host, "on");
		const messages = host.sentMessages.length;

		await run(host, "seal   Chair   accepts the proof.  ");

		const report = host.sentMessages.at(-1);
		expect(host.sentMessages.length).toBe(messages + 1);
		expect(report?.customType).toBe("ariadne.seal");
		expect(report?.display).toBe(true);
		expect(report?.content).toContain("incomplete");
		const notes = noteEvents(host);
		expect(notes.at(-1)).toMatchObject({
			kind: "chair",
			text: "Chair   accepts the proof.",
			author: "human",
		});
		const types = eventTypes(host);
		expect(types.lastIndexOf("note")).toBeGreaterThan(-1);
		expect(types.lastIndexOf("note")).toBeLessThan(types.lastIndexOf("receipt"));
	});

	test("seal execution failure reports at error level and posts no report", async () => {
		const host = await makeHost();
		await run(host, "on");
		const messagesBefore = host.sentMessages.length;
		host.setWriteFailure("disk full");

		await run(host, "seal");

		const notice = host.notifications.at(-1);
		expect(notice?.level).toBe("error");
		expect(notice?.text).toContain("disk full");
		expect(host.sentMessages).toHaveLength(messagesBefore);
	});

	test("new rejects missing, multi-token, duplicated, and unknown template flags with BAD_USAGE", async () => {
		const host = await makeHost();
		await run(host, "on");
		const sessionId = host.getSessionId();
		const entries = entriesOf(host);
		for (const args of [
			"new --template",
			"new --template a b",
			"new --template a --template b",
			"new --bogus",
			"new --template=alpha",
			"new extra",
		]) {
			await run(host, args);
			const warning = lastWarning(host);
			expect(warning?.level).toBe("warning");
			expect(warning?.text.startsWith("BAD_USAGE:")).toBe(true);
			expect(warning?.text).toContain("/ariadne new [--template <name>]");
			expect(warning?.text).toContain("/ariadne help new");
			expect(host.getSessionId()).toBe(sessionId);
			expect(host.entries).toEqual(entries);
		}
	});

	test("new loads the template before session changes and reports read/parse failure at error level", async () => {
		const host = await makeHost();
		await run(host, "on");
		await setContract(host);
		await host.fs.write(".omp/ariadne/templates/broken.json", "{ not json");
		const sessionId = host.getSessionId();
		const entries = entriesOf(host);
		const messages = host.sentMessages.length;

		for (const [name, code, message] of [
			["absent", "TEMPLATE_MISSING", "not found"],
			["broken", "TEMPLATE_JSON_INVALID", "not valid JSON"],
			["../escape", "TEMPLATE_NAME_INVALID", "Invalid template name"],
		] as const) {
			await run(host, `new --template ${name}`);
			const notice = host.notifications.at(-1);
			expect(notice?.level).toBe("error");
			expect(notice?.text.startsWith(`${code}:`)).toBe(true);
			expect(notice?.text).toContain(message);
			expect(host.getSessionId()).toBe(sessionId);
			expect(host.entries).toEqual(entries);
			expect(host.sentMessages).toHaveLength(messages);
		}
	});

	test("declining new leaves the session, Campaign, and mode unchanged and warns", async () => {
		const host = await makeHost();
		await run(host, "on");
		await setContract(host, "Original campaign");
		await host.fs.write(
			".omp/ariadne/templates/next.json",
			JSON.stringify({
				goal: "Templated campaign",
				covers: [{ id: "a", description: "Property a", required: true }],
			}),
		);
		const sessionId = host.getSessionId();
		const entries = entriesOf(host);
		host.cancelNextNewSession = true;

		await run(host, "new --template next");

		const notice = host.notifications.at(-1);
		expect(notice?.level).toBe("warning");
		expect(notice?.text.toLowerCase()).toContain("cancelled");
		expect(host.getSessionId()).toBe(sessionId);
		expect(host.entries).toEqual(entries);
		const board = await host.runTool("board", {});
		expect(board.content).toContain("Original campaign");
	});

	test("accepted new resets the Campaign, enters Ariadne, and applies a template through the Contract path", async () => {
		const host = await makeHost();
		await run(host, "on");
		await setContract(host, "Old campaign");
		await host.fs.write(
			".omp/ariadne/templates/next.json",
			JSON.stringify({
				goal: "Templated campaign",
				covers: [{ id: "a", description: "Property a", required: true }],
				constraints: ["read-only"],
			}),
		);

		await run(host, "new --template next");

		expect(host.getSessionId()).toBe("session-2");
		expect(eventTypes(host)).toEqual(["mode", "contract", "note"]);
		const contractEvent = host.entries[1]?.data as { contract?: { goal?: string; constraints?: string[] } };
		expect(contractEvent.contract?.goal).toBe("Templated campaign");
		expect(contractEvent.contract?.constraints).toEqual(["read-only"]);
		const board = await host.runTool("board", {});
		expect(board.content).toContain("Templated campaign");
		expect(board.content).not.toContain("Old campaign");
		expect(host.getActiveTools()).toContain("contract");
	});

	test("new accepts hyphen-prefixed template names offered by completion", async () => {
		const host = await makeHost();
		await host.fs.write(
			".omp/ariadne/templates/-plan.json",
			JSON.stringify({
				goal: "Hyphen template campaign",
				covers: [{ id: "a", description: "Property a", required: true }],
			}),
		);
		expect(item(host, "new --template ", "-plan").value).toBe("new --template -plan ");

		await run(host, "new --template -plan");

		expect(host.getSessionId()).toBe("session-2");
		expect(eventTypes(host)).toEqual(["mode", "contract", "note"]);
		const board = await host.runTool("board", {});
		expect(board.content).toContain("Hyphen template campaign");
	});

	test("new template Contract application failure reports at error level", async () => {
		const host = await makeHost();
		await host.fs.write(
			".omp/ariadne/templates/next.json",
			JSON.stringify({
				goal: "Templated campaign",
				covers: [{ id: "a", description: "Property a", required: true }],
			}),
		);
		host.setIdentity({ kind: "sub", id: "worker-1", name: "task", depth: 1, parentId: "Main" });

		await run(host, "new --template next");

		expect(host.getSessionId()).toBe("session-2");
		const notice = host.notifications.at(-1);
		expect(notice?.level).toBe("error");
		expect(notice?.text).toContain("DIRECTOR_ONLY");
		expect(eventTypes(host)).toEqual(["mode"]);
	});

	test("autonomy validates values and requires an existing Contract for observer", async () => {
		const host = await makeHost();
		for (const args of ["autonomy", "autonomy bogus", "autonomy CHAIR", "autonomy --bogus"]) {
			await run(host, args);
			const warning = lastWarning(host);
			expect(warning?.level).toBe("warning");
			expect(warning?.text.startsWith("BAD_USAGE:")).toBe(true);
			expect(warning?.text).toContain("/ariadne autonomy <chair|autopilot|observer> [directive]");
			expect(warning?.text).toContain("/ariadne help autonomy");
			expect(host.entries).toEqual([]);
		}

		await run(host, "autonomy observer");
		const warning = lastWarning(host);
		expect(warning?.level).toBe("warning");
		expect(warning?.text.startsWith("OBSERVER_NEEDS_CONTRACT:")).toBe(true);
		expect(host.entries).toEqual([]);
		expect(host.sentMessages).toEqual([]);
	});

	test("autonomy while off enters with the chosen Autonomy and sends a non-blank directive after entry", async () => {
		const host = await makeHost();
		await run(host, "autonomy chair   Start   the campaign.  ");

		const mode = host.entries[0]?.data as { type?: string; mode?: boolean; autonomy?: string };
		expect(mode.type).toBe("mode");
		expect(mode.mode).toBe(true);
		expect(mode.autonomy).toBe("chair");
		expect(host.sentUserMessages).toEqual(["Start   the campaign."]);
		expect(host.outbound.map(item => item.kind)).toEqual(["message", "user"]);

		const blank = await makeHost();
		await run(blank, "autonomy autopilot    ");
		expect(blank.sentUserMessages).toEqual([]);
		const blankMode = blank.entries[0]?.data as { autonomy?: string };
		expect(blankMode.autonomy).toBe("autopilot");
	});

	test("autonomy while active appends a mode event with the chosen Autonomy and sends the directive as a user message", async () => {
		const host = await makeHost();
		await run(host, "on");
		await setContract(host);
		const entriesBefore = host.entries.length;
		const messagesBefore = host.sentMessages.length;

		await run(host, "autonomy observer   Switch   to reports.  ");

		expect(host.entries.length).toBe(entriesBefore + 1);
		const mode = host.entries.at(-1)?.data as { type?: string; mode?: boolean; autonomy?: string };
		expect(mode.type).toBe("mode");
		expect(mode.mode).toBe(true);
		expect(mode.autonomy).toBe("observer");
		expect(host.notifications.at(-1)?.level).toBe("info");
		expect(host.sentMessages).toHaveLength(messagesBefore);
		expect(host.sentUserMessages).toEqual(["Switch   to reports."]);

		const entriesBeforeBlank = host.entries.length;
		await run(host, "autonomy chair    ");
		expect(host.entries.length).toBe(entriesBeforeBlank + 1);
		const chair = host.entries.at(-1)?.data as { autonomy?: string };
		expect(chair.autonomy).toBe("chair");
		expect(host.sentUserMessages).toEqual(["Switch   to reports."]);
	});
});

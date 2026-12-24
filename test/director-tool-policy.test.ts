import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAriadne } from "../src/ariadne/app";
import { resolveConfig, type AriadneConfig } from "../src/ariadne/config";
import { CONFIG_HELP, renderConfigView, renderHelp } from "../src/ariadne/help";
import type { AgentIdentity } from "../src/ariadne/host";
import {
	computeDirectorToolSurface,
	resolveDirectorToolPolicy,
} from "../src/ariadne/tool-policy";
import { FakeHost } from "./fake-host";

const MAIN: AgentIdentity = { kind: "main", id: "Main", name: "main", depth: 0 };
const SUB: AgentIdentity = { kind: "sub", id: "worker-1", name: "task", depth: 1, parentId: "Main" };

const dirs: string[] = [];

afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const DEFAULT_BLOCKED = [
	"bash",
	"eval",
	"debug",
	"edit",
	"write",
	"ast_edit",
	"security_scan",
];

describe("director tool configuration", () => {
	test("defaults to block mode with the seven execution and file tools blocked and no allow list", () => {
		const warnings: string[] = [];
		const config = resolveConfig({}, message => warnings.push(message));
		expect(config.directorToolMode).toBe("block");
		expect(config.directorBlockedTools).toEqual(DEFAULT_BLOCKED);
		expect(config.directorAllowedTools).toBeUndefined();
		expect(warnings).toEqual([]);
	});

	test("normalizes list entries by trimming, dropping blanks, and deduplicating in order", () => {
		const warnings: string[] = [];
		const config = resolveConfig(
			{
				directorBlockedTools: [" bash ", "", "edit", "bash", "   ", "write"],
				directorAllowedTools: [" read ", "read", " lsp "],
			},
			message => warnings.push(message),
		);
		expect(config.directorBlockedTools).toEqual(["bash", "edit", "write"]);
		expect(config.directorAllowedTools).toEqual(["read", "lsp"]);
		expect(warnings).toEqual([]);
	});

	test("accepts explicit empty blocked and allowed lists", () => {
		const warnings: string[] = [];
		const config = resolveConfig(
			{ directorBlockedTools: [], directorAllowedTools: [] },
			message => warnings.push(message),
		);
		expect(config.directorBlockedTools).toEqual([]);
		expect(config.directorAllowedTools).toEqual([]);
		expect(warnings).toEqual([]);
	});

	test("invalid mode warns and falls back to block while malformed lists warn and use their fallbacks", () => {
		const modeWarnings: string[] = [];
		const mode = resolveConfig({ directorToolMode: "deny" }, message => modeWarnings.push(message));
		expect(mode.directorToolMode).toBe("block");
		expect(modeWarnings).toHaveLength(1);
		expect(modeWarnings[0]).toContain("directorToolMode");
		expect(modeWarnings[0]).toContain("block");

		for (const invalid of ["bash", null, ["bash", 2]]) {
			const warnings: string[] = [];
			const blocked = resolveConfig({ directorBlockedTools: invalid }, message => warnings.push(message));
			expect(blocked.directorBlockedTools).toEqual(DEFAULT_BLOCKED);
			expect(warnings).toHaveLength(1);
			expect(warnings[0]).toContain("directorBlockedTools");

			const allowedWarnings: string[] = [];
			const allowed = resolveConfig({ directorAllowedTools: invalid }, message => allowedWarnings.push(message));
			expect(allowed.directorAllowedTools).toBeUndefined();
			expect(allowedWarnings).toHaveLength(1);
			expect(allowedWarnings[0]).toContain("directorAllowedTools");
		}
	});
});

describe("effective director tool policy", () => {
	test("block mode uses the configured blocked list without warnings", () => {
		const config = resolveConfig({ directorToolMode: "block", directorBlockedTools: ["bash"] }, () => {});
		const resolved = resolveDirectorToolPolicy(config);
		expect(resolved.warnings).toEqual([]);
		expect(resolved.policy).toEqual({ mode: "block", blockedTools: ["bash"] });
	});

	test("allow mode with an unset allowed list warns once and falls back to block mode", () => {
		const config = resolveConfig({ directorToolMode: "allow", directorBlockedTools: ["edit"] }, () => {});
		const resolved = resolveDirectorToolPolicy(config);
		expect(resolved.warnings).toHaveLength(1);
		expect(resolved.warnings[0]).toContain("directorAllowedTools");
		expect(resolved.warnings[0]).toContain("block");
		expect(resolved.policy).toEqual({ mode: "block", blockedTools: ["edit"] });
	});

	test("allow mode with an explicit empty list stays in allow mode", () => {
		const config = resolveConfig({ directorToolMode: "allow", directorAllowedTools: [] }, () => {});
		const resolved = resolveDirectorToolPolicy(config);
		expect(resolved.warnings).toEqual([]);
		expect(resolved.policy).toEqual({ mode: "allow", allowedTools: [] });
	});

	test("allow mode with a list resolves to allow mode with that list", () => {
		const config = resolveConfig(
			{ directorToolMode: "allow", directorAllowedTools: ["read", "lsp"] },
			() => {},
		);
		const resolved = resolveDirectorToolPolicy(config);
		expect(resolved.warnings).toEqual([]);
		expect(resolved.policy).toEqual({ mode: "allow", allowedTools: ["read", "lsp"] });
	});
});

const CAMPAIGN_TOOLS = [
	"contract",
	"add_intents",
	"open_branch_for_intent",
	"open_branch",
	"open_wave",
	"report",
	"verify",
	"hint",
	"board",
	"retro",
	"recall",
	"record",
	"attach",
	"adopt",
	"cancel",
	"correct",
	"resume",
	"record_decision",
	"seal",
	"suggest",
];

const READ_ONLY_AND_PLANNING = [
	"read",
	"grep",
	"glob",
	"find",
	"ast_grep",
	"web_search",
	"lsp",
	"ask",
	"todo",
	"wait",
	"task",
	"custom_tool",
	"mcp__analysis__inspect",
];

const DEFAULT_BASELINE = [...DEFAULT_BLOCKED, ...READ_ONLY_AND_PLANNING];

async function makeHost(
	options: {
		activeTools?: string[];
		config?: Partial<AriadneConfig>;
		pluginSettings?: Record<string, unknown>;
	} = {},
): Promise<FakeHost> {
	const cwd = mkdtempSync(join(tmpdir(), "ariadne-policy-"));
	dirs.push(cwd);
	const host = new FakeHost({
		activeTools: options.activeTools ?? DEFAULT_BASELINE,
		cwd,
		...(options.config === undefined ? {} : { config: options.config }),
	});
	if (options.pluginSettings !== undefined) host.pluginSettings = options.pluginSettings;
	await createAriadne(host);
	return host;
}

function sorted(names: readonly string[]): string[] {
	return [...names].sort();
}

function expectDefaultBlockSurface(active: readonly string[]): void {
	for (const name of DEFAULT_BLOCKED) expect(active).not.toContain(name);
	for (const name of READ_ONLY_AND_PLANNING) expect(active).toContain(name);
	for (const name of CAMPAIGN_TOOLS) expect(active).toContain(name);
}

describe("director tool surface computation", () => {
	test("block mode subtracts blocked tools, ignores unknown names, and keeps campaign tools immune", () => {
		const active = [
			"read",
			"bash",
			"edit",
			"lsp",
			"custom_tool",
			"contract",
		];
		const surface = computeDirectorToolSurface({
			policy: {
				mode: "block",
				blockedTools: ["bash", "edit", "contract", "ghost_tool"],
			},
			knownTools: [...active, ...CAMPAIGN_TOOLS],
			campaignTools: CAMPAIGN_TOOLS,
			activeTools: active,
		});
		expect(surface.activeTools).toEqual([
			"read",
			"lsp",
			"custom_tool",
			"contract",
			...CAMPAIGN_TOOLS.filter(name => name !== "contract"),
		]);
		expect(surface.removedTools).toEqual(["bash", "edit"]);
		expect(surface.addedTools).toEqual(
			CAMPAIGN_TOOLS.filter(name => name !== "contract"),
		);
	});

	test("allow mode intersects allowed names with host-known tools and adds campaign tools", () => {
		const active = ["read", "bash", "lsp", "custom_tool"];
		const known = [...active, "grep", ...CAMPAIGN_TOOLS];
		const surface = computeDirectorToolSurface({
			policy: { mode: "allow", allowedTools: ["read", "grep", "ghost", "contract"] },
			knownTools: known,
			campaignTools: CAMPAIGN_TOOLS,
			activeTools: active,
		});
		expect(surface.activeTools).toEqual(["read", "grep", ...CAMPAIGN_TOOLS]);
		expect(surface.removedTools).toEqual(["bash", "lsp", "custom_tool"]);
		expect(surface.addedTools).toEqual(["grep", ...CAMPAIGN_TOOLS]);
	});

	test("allow mode with an empty list yields only the campaign tools", () => {
		const active = ["read", "bash", "lsp"];
		const surface = computeDirectorToolSurface({
			policy: { mode: "allow", allowedTools: [] },
			knownTools: [...active, ...CAMPAIGN_TOOLS],
			campaignTools: CAMPAIGN_TOOLS,
			activeTools: active,
		});
		expect(surface.activeTools).toEqual(CAMPAIGN_TOOLS);
		expect(surface.removedTools).toEqual(["read", "bash", "lsp"]);
		expect(surface.addedTools).toEqual(CAMPAIGN_TOOLS);
	});
});

describe("director tool settings surfaces", () => {
	test("help lists the three settings with defaults and special values", () => {
		expect(CONFIG_HELP).toHaveProperty("directorToolMode");
		expect(CONFIG_HELP).toHaveProperty("directorBlockedTools");
		expect(CONFIG_HELP).toHaveProperty("directorAllowedTools");
		const content = renderHelp(resolveConfig({}, () => {}));
		expect(content).toContain(
			"directorToolMode=block — Director tool policy mode for the main session. (block | allow; allow without directorAllowedTools falls back to block)",
		);
		expect(content).toContain(
			`directorBlockedTools=${DEFAULT_BLOCKED.join(",")} — Tool names removed from the main Director surface in block mode. (replaces the default list; [] blocks nothing)`,
		);
		expect(content).toContain(
			"directorAllowedTools=unset — Tool names allowed on the main Director surface in allow mode. (unset = falls back to block; [] allows only campaign tools)",
		);
	});

	test("help describes the hard Director tool policy, guard code, exception path, and prompt-governed unlisted tools", () => {
		const content = renderHelp(resolveConfig({}, () => {}));
		const policy = content.slice(content.indexOf("Policy\n"), content.indexOf("\n\nNotices"));
		expect(policy).toContain("Director tool policy");
		expect(policy).toContain("bash, eval, debug, edit, write, ast_edit, security_scan");
		expect(policy).toContain("allow without directorAllowedTools warns and falls back to block");
		expect(policy).toContain("/ariadne off");
		expect(policy).toContain("DIRECTOR_TOOL_BLOCKED");
		expect(policy).toContain("Unlisted MCP, custom, and extension tools remain prompt-governed");
		expect(policy).not.toContain("Tool discipline is prompt-level");
	});

	test("help Policy reflects the effective configured policy and allow fallback", () => {
		const policySlice = (config: Record<string, unknown>): string => {
			const content = renderHelp(resolveConfig(config, () => {}));
			return content.slice(content.indexOf("Policy\n"), content.indexOf("\n\nNotices"));
		};
		expect(
			policySlice({ directorToolMode: "allow", directorAllowedTools: ["read", "lsp"] }),
		).toContain("currently allows read, lsp plus the Campaign tools");
		expect(policySlice({ directorToolMode: "block", directorBlockedTools: ["bash"] })).toContain(
			"currently blocks bash",
		);
		expect(policySlice({ directorToolMode: "allow" })).toContain(
			"currently blocks bash, eval, debug, edit, write, ast_edit, security_scan (allow mode requested without directorAllowedTools; using block mode)",
		);
	});

	test("the plugin manifest exposes all settings including the director tool policy", () => {
		const manifest = JSON.parse(readFileSync("package.json", "utf8")) as {
			omp?: { settings?: Record<string, unknown> };
		};
		const settings = manifest.omp?.settings ?? {};
		expect(Object.keys(settings)).toHaveLength(34);
		expect(Object.keys(settings).sort()).toEqual(Object.keys(CONFIG_HELP).sort());
		expect(settings["directorToolMode"]).toMatchObject({
			type: "enum",
			default: "block",
			values: ["block", "allow"],
		});
		expect(settings["directorBlockedTools"]).toMatchObject({
			type: "array",
			default: DEFAULT_BLOCKED,
			items: { type: "string" },
		});
		expect(settings["directorAllowedTools"]).toMatchObject({
			type: "array",
			items: { type: "string" },
		});
		expect(settings["directorAllowedTools"]).not.toHaveProperty("default");
	});

	test("config view shows differing policy keys with sources and the effective fallback mode", () => {
		const configured = resolveConfig(
			{
				directorToolMode: "allow",
				directorAllowedTools: ["read", "task"],
				directorBlockedTools: ["edit"],
			},
			() => {},
		);
		const configuredView = renderConfigView(configured, {
			directorToolMode: "env",
			directorAllowedTools: "env",
			directorBlockedTools: "plugin",
		});
		expect(configuredView).toContain("  directorAllowedTools=read,task — ARIADNE_CONFIG");
		expect(configuredView).toContain("  directorBlockedTools=edit — plugin settings");
		expect(configuredView).toContain("  directorToolMode=allow — ARIADNE_CONFIG");

		const fallback = resolveConfig({ directorToolMode: "allow" }, () => {});
		const fallbackView = renderConfigView(fallback, { directorToolMode: "plugin" });
		expect(fallbackView).toContain(
			"  directorToolMode=block (allow requested; directorAllowedTools unset) — plugin settings",
		);
		expect(fallbackView).not.toContain("directorBlockedTools=");

		const empty = resolveConfig(
			{ directorToolMode: "allow", directorAllowedTools: [], directorBlockedTools: [] },
			() => {},
		);
		const emptyView = renderConfigView(empty, {
			directorToolMode: "plugin",
			directorAllowedTools: "plugin",
			directorBlockedTools: "plugin",
		});
		expect(emptyView).toContain("  directorAllowedTools=[] — plugin settings");
		expect(emptyView).toContain("  directorBlockedTools=[] — plugin settings");
		expect(emptyView).toContain("  directorToolMode=allow — plugin settings");
	});

	test("allow mode without an allowed list emits one configuration warning at session start", async () => {
		const cwd = mkdtempSync(join(tmpdir(), "ariadne-policy-"));
		dirs.push(cwd);
		const host = new FakeHost({
			activeTools: ["read"],
			cwd,
			config: { directorToolMode: "allow" },
		});
		await createAriadne(host);
		const policyWarnings = host.warnings.filter(warning =>
			warning.includes("directorAllowedTools"),
		);
		expect(policyWarnings).toHaveLength(1);
		expect(policyWarnings[0]).toContain("block");
	});
});

describe("director tool surface lifecycle", () => {
	test("entering applies the default block surface and leaving restores removed tools while Campaign tools stay active", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");

		const onTools = host.getActiveTools();
		expectDefaultBlockSurface(onTools);

		await host.runCommand("ariadne", "off");
		const offTools = host.getActiveTools();
		for (const name of DEFAULT_BASELINE) expect(offTools).toContain(name);
		for (const name of CAMPAIGN_TOOLS) expect(offTools).toContain(name);

		await host.runCommand("ariadne");
		expect(sorted(host.getActiveTools())).toEqual(sorted(onTools));
	});

	test("allow mode exposes allowed host-known tools plus Campaign tools and restores the original surface on leave", async () => {
		const host = await makeHost({
			activeTools: ["read", "bash", "lsp", "custom_tool"],
			config: {
				directorToolMode: "allow",
				directorAllowedTools: ["read", "grep", "ghost", "contract"],
			},
		});
		host.registerTool({
			name: "grep",
			description: "search",
			parameters: {},
			execute: async () => ({ content: "ok" }),
		});

		await host.runCommand("ariadne");
		expect(sorted(host.getActiveTools())).toEqual(sorted(["read", "grep", ...CAMPAIGN_TOOLS]));

		await host.runCommand("ariadne", "off");
		expect(sorted(host.getActiveTools())).toEqual(
			sorted(["read", "bash", "lsp", "custom_tool", ...CAMPAIGN_TOOLS]),
		);
	});

	test("an explicit empty allow list exposes only Campaign tools", async () => {
		const host = await makeHost({
			config: { directorToolMode: "allow", directorAllowedTools: [] },
		});
		await host.runCommand("ariadne");
		expect(sorted(host.getActiveTools())).toEqual(sorted(CAMPAIGN_TOOLS));

		await host.runCommand("ariadne", "off");
		expect(sorted(host.getActiveTools())).toEqual(
			sorted([...DEFAULT_BASELINE, ...CAMPAIGN_TOOLS]),
		);
	});

	test("allow mode with an unset allow list falls back to the default block surface", async () => {
		const host = await makeHost({ config: { directorToolMode: "allow" } });
		await host.runCommand("ariadne");
		expectDefaultBlockSurface(host.getActiveTools());
	});

	test("an explicit empty blocked list blocks nothing", async () => {
		const host = await makeHost({ config: { directorBlockedTools: [] } });
		await host.runCommand("ariadne");
		expect(sorted(host.getActiveTools())).toEqual(
			sorted([...DEFAULT_BASELINE, ...CAMPAIGN_TOOLS]),
		);
	});

	test("director tool settings use ARIADNE_CONFIG over plugin settings and show differing keys with sources", async () => {
		const envWins = await makeHost({
			activeTools: ["read", "bash", "edit"],
			config: { directorBlockedTools: ["edit"] },
			pluginSettings: { directorBlockedTools: ["bash"], directorToolMode: "block" },
		});
		await envWins.runCommand("ariadne");
		expect(envWins.getActiveTools()).toContain("bash");
		expect(envWins.getActiveTools()).not.toContain("edit");

		const view = await makeHost({
			pluginSettings: {
				directorToolMode: "allow",
				directorAllowedTools: ["read", "lsp"],
				directorBlockedTools: ["edit", "bash"],
			},
		});
		await view.runCommand("ariadne", "config");
		const content = view.sentMessages[0]!.content;
		expect(content).toContain("  directorAllowedTools=read,lsp — plugin settings");
		expect(content).toContain("  directorBlockedTools=edit,bash — plugin settings");
		expect(content).toContain("  directorToolMode=allow — plugin settings");
	});

	test("tools inactive before entry are not added back by restoration", async () => {
		const host = await makeHost({ activeTools: ["read", "bash"] });
		await host.runCommand("ariadne");
		expect(host.getActiveTools()).toContain("contract");
		expect(host.getActiveTools()).not.toContain("bash");

		await host.runCommand("ariadne", "off");
		expect(host.getActiveTools()).toContain("bash");
		expect(host.getActiveTools()).toContain("contract");
		expect(host.getActiveTools()).not.toContain("edit");
		expect(host.getActiveTools()).not.toContain("eval");
	});

	test("Vibe activation restores policy-removed tools and deactivates Campaign tools; re-entry reapplies the policy", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		expectDefaultBlockSurface(host.getActiveTools());

		await host.fire("mode_changed", { state: { vibe: { status: "active" } } });
		expect(sorted(host.getActiveTools())).toEqual(sorted(DEFAULT_BASELINE));

		host.sessionModes = { getState: () => ({ vibe: { status: "inactive" } }) };
		await host.runCommand("ariadne");
		expectDefaultBlockSurface(host.getActiveTools());
	});

	test("session restore applies the recorded policy when on and restores tools when off", async () => {
		const onSource = await makeHost();
		await onSource.runCommand("ariadne");
		const onEntries = onSource.branchEntries.map(entry => ({ ...entry }));

		for (const event of ["session_start", "session_switch", "session_branch", "session_tree"] as const) {
			const host = await makeHost();
			host.seedBranch(onEntries);
			host.setSessionId("session-2");
			await host.fire(event, { agent: MAIN });
			expectDefaultBlockSurface(host.getActiveTools());
		}

		const offSource = await makeHost();
		await offSource.runCommand("ariadne");
		await offSource.runCommand("ariadne", "off");
		const offEntries = offSource.branchEntries.map(entry => ({ ...entry }));
		const offHost = await makeHost();
		offHost.seedBranch(offEntries);
		offHost.setSessionId("session-2");
		await offHost.fire("session_start", { agent: MAIN });
		expect(sorted(offHost.getActiveTools())).toEqual(
			sorted([...DEFAULT_BASELINE, ...CAMPAIGN_TOOLS]),
		);

		const filtered = await makeHost({ activeTools: ["read"] });
		filtered.seedBranch(onEntries);
		filtered.setSessionId("session-2");
		await filtered.fire("session_start", { agent: MAIN });
		expect(filtered.getActiveTools()).toContain("read");
		expect(filtered.getActiveTools()).toContain("contract");
		expect(filtered.getActiveTools()).not.toContain("bash");
	});

	test("/ariadne new applies the Director surface through normal entry", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne", "new");
		expect(host.getSessionId()).toBe("session-2");
		expectDefaultBlockSurface(host.getActiveTools());
	});

	test("/ariadne config reset reapplies the Director tool surface from the pre-entry baseline", async () => {
		const custom = await makeHost({
			activeTools: ["read", "bash", "edit", "lsp"],
			config: { directorBlockedTools: ["edit"] },
		});
		await custom.runCommand("ariadne");
		expect(custom.getActiveTools()).toContain("bash");
		expect(custom.getActiveTools()).not.toContain("edit");

		await custom.runCommand("ariadne", "config reset");
		expect(custom.getActiveTools()).toContain("read");
		expect(custom.getActiveTools()).not.toContain("bash");
		expect(custom.getActiveTools()).not.toContain("edit");

		const allow = await makeHost({
			activeTools: ["read"],
			config: { directorToolMode: "allow", directorAllowedTools: ["read", "lsp"] },
		});
		allow.registerTool({
			name: "lsp",
			description: "language server",
			parameters: {},
			execute: async () => ({ content: "ok" }),
		});
		await allow.runCommand("ariadne");
		expect(allow.getActiveTools()).toContain("lsp");

		await allow.runCommand("ariadne", "config reset");
		expect(allow.getActiveTools()).toContain("read");
		expect(allow.getActiveTools()).not.toContain("lsp");
	});

	test("a never-entered session keeps its full tool surface", async () => {
		const host = await makeHost();
		await host.fire("session_start", { agent: MAIN });
		expect(sorted(host.getActiveTools())).toEqual(sorted(DEFAULT_BASELINE));
		expect(host.getActiveTools()).not.toContain("contract");
	});

	test("Worker sessions are not modified by the Director tool policy", async () => {
		const host = await makeHost();
		host.setIdentity(SUB);
		await host.fire("session_start", { agent: SUB });
		expect(sorted(host.getActiveTools())).toEqual(sorted(DEFAULT_BASELINE));
	});

	test("observer and chair Autonomy share the same Director tool surface", async () => {
		const host = await makeHost();
		await host.runCommand("ariadne");
		await host.runTool("contract", {
			goal: "Prove the campaign",
			covers: [{ id: "a", description: "Property a", required: true }],
		});

		await host.runCommand("ariadne", "autonomy observer");
		expectDefaultBlockSurface(host.getActiveTools());

		await host.runCommand("ariadne", "autonomy chair");
		expectDefaultBlockSurface(host.getActiveTools());
	});
});

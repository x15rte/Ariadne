import { artifactDirectory, writeArtifactAtomically } from "./artifacts";
import { renderDirectorPrompt } from "./brief";
import type { Campaign } from "./campaign";
import type { Autonomy } from "./config";
import { isStale, projectCoverage } from "./coverage";
import { evaluateSeal } from "./gate";
import { renderHelp } from "./help";
import type { AgentLiveness, AriadneHost, CommandContext, ToolCallContext } from "./host";
import { isLive, newClaim, renewClaim, type Branch, type ContractDraft, type Override } from "./ledger";
import { reclaimStale } from "./reclaim";
import { normalizeSettledTaskResult } from "./task-result";
import { hasReportDraftSource, parseReportDraft } from "./report-draft";
import { createPatrol } from "./patrol";
import { loadTemplate } from "./templates";
import { attachUsageToLastAttempt } from "./usage";
import type { RegisteredTools } from "./tools";

const BLOCKED_TOOLS: Record<string, true> = {
	bash: true,
	edit: true,
	eval: true,
	browser: true,
	ast_edit: true,
};
const OBSERVER_BLOCKED_TOOLS: Record<string, true> = {
	contract: true,
	open_attempt: true,
	open_branch: true,
	open_wave: true,
	add_intents: true,
	resume: true,
	cancel: true,
	correct: true,
	attach: true,
	adopt: true,
	task: true,
};
const READ_SAFE_TOOLS: Record<string, true> = {
	read: true,
	grep: true,
	glob: true,
	find: true,
	web_search: true,
};
const AUTONOMIES: Record<Autonomy, true> = { chair: true, autopilot: true, observer: true };
const UI_INTERVAL_MS = 1000;
const RECLAIM_INTERVAL_MS = 1000;
const EXPORT_USAGE = "Usage: /ariadne export <board|retro|seal>";
const TELL_USAGE = "Usage: /ariadne tell <branch> <text>";
type ExportSource = "board" | "retro" | "seal";

function formatAge(milliseconds: number): string {
	const seconds = Math.max(0, Math.floor(milliseconds / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	return `${hours}h`;
}

function formatBranchActivity(
	branch: Branch,
	agents: readonly AgentLiveness[],
	now: number,
): string {
	if (!isLive(branch) || branch.spawn === undefined) return "";
	const agent = agents.find(item => item.id === branch.spawn?.agentId);
	if (agent === undefined) return "";
	const segments: string[] = [];
	if (agent.lastActivity !== undefined) {
		segments.push(`last=${formatAge(now - agent.lastActivity)}`);
	}
	const work = agent.activity?.replace(/\s+/g, " ").trim();
	if (work !== undefined && work !== "") {
		segments.push(`activity=${work.length > 80 ? `${work.slice(0, 77)}...` : work}`);
	}
	return segments.length === 0 ? "" : ` · ${segments.join(" · ")}`;
}

function writeTarget(input: Record<string, unknown>): string {
	const value = input["path"];
	return typeof value === "string" ? value : "";
}

function isAllowedWrite(target: string): boolean {
	if (target.startsWith("agent://") || target.startsWith("out://")) return true;
	return /^proc:\/\/[^/]+\/kill\/?$/.test(target);
}

function taskIsIsolated(input: Record<string, unknown>): boolean {
	if (input["isolated"] === true) return true;
	const tasks = input["tasks"];
	return Array.isArray(tasks) && tasks.some(item => typeof item === "object" && item !== null && (item as Record<string, unknown>)["isolated"] === true);
}

function taskNames(input: Record<string, unknown>): string[] {
	const names: string[] = [];
	if (typeof input["name"] === "string" && input["name"].trim() !== "") names.push(input["name"]);
	const tasks = input["tasks"];
	if (Array.isArray(tasks)) {
		for (const item of tasks) {
			if (typeof item !== "object" || item === null) continue;
			const name = (item as Record<string, unknown>)["name"];
			if (typeof name === "string" && name.trim() !== "") names.push(name);
		}
	}
	return names;
}

function actionName(toolName: string, input: Record<string, unknown>): string {
	if (toolName === "lsp") {
		const action = input["action"];
		return `lsp:${typeof action === "string" ? action : ""}`;
	}
	return toolName;
}

function matchTaskBranch(
	branches: readonly Branch[],
	requested: string | undefined,
	actual: string,
): Branch | undefined {
	const live = branches.filter(isLive);
	const requestedId = requested?.toLowerCase();
	const actualId = actual.toLowerCase();
	const exact = live.find(
		branch =>
			(requestedId !== undefined && branch.id.toLowerCase() === requestedId) ||
			branch.id.toLowerCase() === actualId,
	);
	if (exact !== undefined) return exact;
	const suffixed = live.filter(branch => {
		const id = branch.id.toLowerCase();
		return actualId.startsWith(`${id}-`) || actualId.endsWith(`.${id}`);
	});
	return suffixed.sort((a, b) => b.id.length - a.id.length || a.id.localeCompare(b.id))[0];
}

function createManagedInterval(
	host: AriadneHost,
	intervalMs: number,
	callback: () => void,
): { sync(enabled: boolean): void; stop(): void } {
	let stop: (() => void) | undefined;
	return {
		sync(enabled) {
			if (!enabled) {
				stop?.();
				stop = undefined;
				return;
			}
			if (stop !== undefined) return;
			stop = host.setInterval(callback, intervalMs);
		},
		stop() {
			stop?.();
			stop = undefined;
		},
	};
}

export function registerMode(host: AriadneHost, campaign: Campaign, tools: RegisteredTools): void {
	const config = campaign.config();
	const mainCall = (): ToolCallContext => ({ agent: host.getAgentIdentity() });
	const patrol = createPatrol(host, campaign);

	function syncPatrol(): void {
		const state = campaign.state();
		const active =
			state.mode &&
			state.contract !== undefined &&
			host.getAgentIdentity().kind === "main";
		if (active) patrol.start();
		else patrol.stop();
	}

	campaign.subscribe(syncPatrol);

	function syncUi(): void {
		const state = campaign.state();
		if (!state.mode) {
			host.ui.setStatus("ariadne", undefined);
			host.ui.setWidget("ariadne", undefined);
			return;
		}
		const agents = host.agents.list();
		const coverage = projectCoverage(state, agents);
		const now = host.now();
		const ordered = Object.values(state.branches).sort(
			(a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
		);
		const liveActivity =
			ordered.map(branch => formatBranchActivity(branch, agents, now)).find(text => text !== "") ?? "";
		const attention =
			state.notes.some(note => note.text.includes("CHAIR_ATTENTION")) ||
			state.chairNote?.includes("CHAIR_ATTENTION") === true
				? " · CHAIR_ATTENTION"
				: "";
		host.ui.setStatus(
			"ariadne",
			`ARIADNE · ${coverage.counts.covered}/${coverage.counts.required} covered · owned ${coverage.counts.owned} · running ${coverage.counts.running} · ${coverage.counts.orphaned} orphaned · ${coverage.counts.quiet} quiet${liveActivity}${attention}`,
		);
		const branches = ordered.slice(0, 10);
		if (branches.length === 0) {
			host.ui.setWidget("ariadne", ["No branches."]);
			return;
		}
		host.ui.setWidget(
			"ariadne",
			[
				`${coverage.counts.covered}/${coverage.counts.required} covered · owned ${coverage.counts.owned} · running ${coverage.counts.running}`,
				...branches.map(branch => {
					const last = branch.attempts[branch.attempts.length - 1];
					const stale = isStale(branch, now, config.staleAfterMs) ? " stale" : "";
					return `${branch.id} · ${branch.status}${stale} · ${branch.covers} · ${formatAge(now - branch.updatedAt)} · review=${last?.review ?? "none"}${formatBranchActivity(branch, agents, now)}`;
				}),
			],
		);
	}

	campaign.subscribe(syncUi);

	const uiTimer = createManagedInterval(host, UI_INTERVAL_MS, syncUi);

	function syncUiTimer(): void {
		uiTimer.sync(campaign.state().mode && host.getAgentIdentity().kind === "main");
	}

	campaign.subscribe(syncUiTimer);

	const reclaimTimer = createManagedInterval(host, RECLAIM_INTERVAL_MS, () => {
		void reclaimStale(host, campaign).catch(error => {
			host.ui.notify(
				`Ariadne: reclaim failed: ${error instanceof Error ? error.message : String(error)}`,
				"warning",
			);
		});
	});

	function syncReclaimTimer(): void {
		reclaimTimer.sync(config.autoReclaim && config.staleAfterMs !== undefined && campaign.state().mode);
	}

	campaign.subscribe(syncReclaimTimer);

	async function activateTools(): Promise<void> {
		const current = host.getActiveTools();
		const known = new Set(host.getAllTools());
		const additions = tools.names.filter(name => known.has(name) && !current.includes(name));
		await host.setActiveTools([...current, ...additions]);
	}

	async function deactivateTools(): Promise<void> {
		const remove = new Set<string>(tools.names);
		await host.setActiveTools(host.getActiveTools().filter(name => !remove.has(name)));
	}

	async function enter(directive?: string, autonomy?: Autonomy): Promise<void> {
		const state = campaign.state();
		if (state.mode) {
			if (directive !== undefined) await host.sendUserMessage(directive);
			else host.ui.notify("Ariadne is already active.", "info");
			return;
		}
		const modes = host.sessionModes;
		if (modes === undefined) {
			host.ui.notify("Ariadne: Vibe check skipped because mode state is unavailable.", "warning");
		} else if (modes.getState().vibe.status === "active") {
			host.ui.notify("Ariadne cannot enter while Vibe is active. Exit Vibe first.", "error");
			return;
		}
		await activateTools();
		campaign.append({ type: "mode", mode: true, autonomy: autonomy ?? state.autonomy });
		host.ui.notify("Ariadne active. You are the chair; the director plans and dispatches.", "info");
		if (directive !== undefined && directive.trim() !== "") {
			await host.sendUserMessage(directive);
		}
	}

	async function leave(reason?: string): Promise<void> {
		const state = campaign.state();
		if (!state.mode) {
			if (reason === undefined) host.ui.notify("Ariadne is not active.", "info");
			return;
		}
		await deactivateTools();
		campaign.append({ type: "mode", mode: false, autonomy: state.autonomy });
		host.ui.notify(reason ?? "Ariadne off. Workers remain alive.", "info");
	}

	async function runBoard(overlay = false): Promise<void> {
		const result = await tools.execute(
			"board",
			overlay ? { detail: "full", readOnly: true } : { detail: "full" },
			mainCall(),
		);
		if (result.isError) {
			host.ui.notify(result.content, "error");
			return;
		}
		if (overlay && (await host.ui.overlay(result.content))) return;
		host.sendMessage({ customType: "ariadne.board", content: result.content, display: true });
	}

	async function runRetro(): Promise<void> {
		const result = await tools.execute("retro", {}, mainCall());
		if (result.isError) host.ui.notify(result.content, "error");
		else host.sendMessage({ customType: "ariadne.retro", content: result.content, display: true });
	}

	async function writeExports(source: ExportSource, markdown: string, details: unknown): Promise<void> {
		const state = campaign.state();
		const directory = artifactDirectory(campaign.config().artifactRoot, state.campaignId, "exports");
		const files: readonly (readonly [string, string])[] = [
			[`${directory}/${source}.md`, markdown],
			[`${directory}/${source}.json`, `${JSON.stringify(details ?? null, null, 2)}\n`],
		];
		let written = 0;
		for (const [path, content] of files) {
			try {
				await writeArtifactAtomically(host, path, content);
				written += 1;
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				host.ui.notify(`Ariadne: ${source} export could not be written to ${path}: ${message}`, "warning");
			}
		}
		if (written === files.length) {
			host.ui.notify(`Ariadne: exported ${source} to ${directory}.`, "info");
		}
	}

	async function runExport(source: string): Promise<void> {
		if (source !== "board" && source !== "retro" && source !== "seal") {
			host.ui.notify(EXPORT_USAGE, "warning");
			return;
		}
		const state = campaign.state();
		if (state.campaignId === "") {
			host.ui.notify("Ariadne: export requires an active campaign.", "warning");
			return;
		}
		if (source === "seal") {
			const receipt = state.lastReceipt;
			if (receipt === undefined) {
				host.ui.notify("Ariadne: no seal receipt to export; run seal first.", "warning");
				return;
			}
			let report: string;
			try {
				report = await host.fs.read(receipt.reportPath);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				host.ui.notify(`Ariadne: seal report could not be read: ${message}`, "warning");
				return;
			}
			const seal = evaluateSeal({
				state,
				config: campaign.config(),
				agents: host.agents.list(),
				now: host.now(),
				summaryAuthor: "none",
			});
			await writeExports("seal", report, {
				...seal.details,
				receipt,
				reportPath: receipt.reportPath,
			});
			return;
		}
		const result = await tools.execute(
			source,
			source === "board" ? { detail: "full", readOnly: true } : {},
			mainCall(),
		);
		if (result.isError) {
			host.ui.notify(result.content, "error");
			return;
		}
		await writeExports(source, result.content, result.details);
	}

	async function runHint(text: string): Promise<void> {
		if (text.trim() === "") {
			host.ui.notify("Usage: /ariadne hint <text>", "warning");
			return;
		}
		const result = await tools.execute("hint", { text }, mainCall());
		host.ui.notify(result.content, result.isError ? "error" : "info");
	}

	async function runTell(argumentsText: string): Promise<void> {
		const trimmed = argumentsText.trim();
		const split = trimmed.search(/\s/);
		const requestedBranch = split === -1 ? trimmed : trimmed.slice(0, split);
		const text = split === -1 ? "" : trimmed.slice(split + 1).trim();
		if (requestedBranch === "" || text === "") {
			host.ui.notify(TELL_USAGE, "warning");
			return;
		}
		const state = campaign.state();
		if (!state.mode) {
			host.ui.notify("Ariadne is not active.", "warning");
			return;
		}
		if (state.autonomy === "observer") {
			host.ui.notify("OBSERVER_BLOCKED: observer autonomy cannot steer workers.", "warning");
			return;
		}
		const branch = Object.values(state.branches).find(
			item => item.id.toLowerCase() === requestedBranch.toLowerCase(),
		);
		if (branch === undefined) {
			host.ui.notify(`Ariadne: no branch ${requestedBranch}.`, "warning");
			return;
		}
		if (!isLive(branch)) {
			host.ui.notify(`Ariadne: branch ${branch.id} is ${branch.status}; it cannot be steered.`, "warning");
			return;
		}
		const agentId = branch.spawn?.agentId;
		if (agentId === undefined) {
			host.ui.notify(`Ariadne: branch ${branch.id} has no worker.`, "warning");
			return;
		}
		let delivered: { ok: boolean; message: string };
		try {
			delivered = await host.sendToAgent(agentId, text);
		} catch (error) {
			delivered = {
				ok: false,
				message: error instanceof Error ? error.message : String(error),
			};
		}
		if (!delivered.ok) {
			host.ui.notify(`Ariadne: tell ${branch.id} failed: ${delivered.message}`, "warning");
			return;
		}
		campaign.append({
			type: "steer",
			steer: {
				at: host.now(),
				branchId: branch.id,
				agentId,
				text,
				author: "human",
			},
		});
		host.ui.notify(`Ariadne: told ${agentId} on ${branch.id}.`, "info");
	}

	async function runAutonomy(value: string, directive?: string): Promise<void> {
		const autonomy = value as Autonomy;
		if (AUTONOMIES[autonomy] !== true) {
			host.ui.notify("Usage: /ariadne autonomy <chair|autopilot|observer> [directive]", "warning");
			return;
		}
		if (!campaign.state().mode) {
			await enter(directive, autonomy);
			return;
		}
		campaign.append({ type: "mode", mode: true, autonomy });
		host.ui.notify(`Ariadne autonomy: ${autonomy}.`, "info");
		if (directive !== undefined && directive.trim() !== "") {
			await host.sendUserMessage(directive);
		}
	}

	async function runDone(text: string): Promise<void> {
		if (!campaign.state().mode) {
			host.ui.notify("Ariadne is not active.", "warning");
			return;
		}
		if (text.trim() !== "") {
			campaign.append({
				type: "note",
				note: { at: host.now(), kind: "chair", text: text.trim(), author: "human" },
			});
		}
		const result = await tools.execute("seal", {}, mainCall());
		if (result.isError) {
			host.ui.notify(result.content, "error");
			return;
		}
		const details = typeof result.details === "object" && result.details !== null
			? (result.details as Record<string, unknown>)
			: {};
		const report = typeof details["reportText"] === "string" ? details["reportText"] : result.content;
		host.sendMessage({ customType: "ariadne.seal", content: report, display: true });
	}

	async function runStop(): Promise<void> {
		const state = campaign.state();
		if (!state.mode) {
			host.ui.notify("Ariadne is not active.", "warning");
			return;
		}
		let stopped = 0;
		for (const branch of Object.values(state.branches).filter(isLive)) {
			const result = await tools.execute(
				"cancel",
				{ id: branch.id, reason: "stopped by chair" },
				mainCall(),
			);
			if (result.isError) {
				host.ui.notify(result.content, "warning");
				continue;
			}
			stopped += 1;
		}
		host.ui.notify(`Ariadne stopped ${stopped} live branch(es).`, "info");
	}

	async function runNew(ctx: CommandContext, templateName?: string): Promise<void> {
		let template: ContractDraft | undefined;
		if (templateName !== undefined) {
			try {
				template = await loadTemplate(host, config, templateName);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				host.ui.notify(`Ariadne: ${message}`, "error");
				return;
			}
		}
		const started = await ctx.newSession();
		if (!started) {
			host.ui.notify("Ariadne: new session cancelled.", "warning");
			return;
		}
		campaign.reset();
		await enter();
		if (template === undefined || !campaign.state().mode) return;
		const result = await tools.execute(
			"contract",
			{
				goal: template.goal,
				covers: template.covers,
				...(template.constraints === undefined ? {} : { constraints: template.constraints }),
				...(template.budget === undefined ? {} : { budget: template.budget }),
			},
			mainCall(),
		);
		if (result.isError) host.ui.notify(result.content, "error");
	}

	async function runOverride(value: string): Promise<void> {
		if (!campaign.state().mode) {
			host.ui.notify("Ariadne is not active.", "warning");
			return;
		}
		const action = value.trim();
		if (action === "") {
			host.ui.notify("Usage: /ariadne override <action>", "warning");
			return;
		}
		const override: Override = { id: host.newId(), action, at: host.now() };
		campaign.append({ type: "override", override });
		host.ui.notify(`One-shot override armed for ${action}.`, "info");
	}

	function consumeOverride(toolName: string, input: Record<string, unknown>): boolean {
		const state = campaign.state();
		const wanted = actionName(toolName, input);
		const match = state.overrides.find(
			item =>
				item.consumedAt === undefined &&
				(item.action.toLowerCase() === wanted.toLowerCase() ||
					item.action.toLowerCase() === toolName.toLowerCase()),
		);
		if (match === undefined) return false;
		campaign.append({ type: "override", override: { ...match, consumedAt: host.now() } });
		campaign.append({
			type: "note",
			note: {
				at: host.now(),
				kind: "override-used",
				text: `${wanted} allowed by chair override.`,
				author: "director",
			},
		});
		return true;
	}

	host.registerCommand("ariadne", "Enter or leave the Ariadne campaign mode; run /ariadne help for commands, tools, settings, and artifacts.", async (args, ctx) => {
		const trimmed = args.trim();
		if (trimmed === "help") {
			host.sendMessage({ customType: "ariadne.help", content: renderHelp(config), display: true });
			return;
		}
		if (trimmed === "") {
			await enter();
			return;
		}
		if (trimmed === "off") {
			await leave();
			return;
		}
		if (trimmed === "board" || trimmed === "board overlay" || trimmed === "board --overlay") {
			await runBoard(trimmed !== "board");
			return;
		}
		if (trimmed === "retro") {
			await runRetro();
			return;
		}
		if (trimmed === "export" || trimmed.startsWith("export ")) {
			await runExport(trimmed.slice("export".length).trim());
			return;
		}
		if (trimmed === "stop") {
			await runStop();
			return;
		}
		if (trimmed === "new") {
			await runNew(ctx);
			return;
		}
		if (trimmed === "new --template" || trimmed.startsWith("new --template ")) {
			const name = trimmed.slice("new --template".length).trim();
			if (name === "" || /\s/.test(name)) {
				host.ui.notify("Usage: /ariadne new --template <name>", "warning");
				return;
			}
			await runNew(ctx, name);
			return;
		}
		if (trimmed.startsWith("hint ")) {
			await runHint(trimmed.slice("hint ".length));
			return;
		}
		if (trimmed === "tell" || trimmed.startsWith("tell ")) {
			await runTell(trimmed.slice("tell".length));
			return;
		}
		if (trimmed.startsWith("autonomy ")) {
			const rest = trimmed.slice("autonomy ".length).trim();
			const [value, ...directive] = rest.split(/\s+/);
			await runAutonomy(value ?? "", directive.join(" "));
			return;
		}
		if (trimmed === "done" || trimmed.startsWith("done ")) {
			await runDone(trimmed.slice("done".length).trim());
			return;
		}
		if (trimmed.startsWith("override ")) {
			await runOverride(trimmed.slice("override ".length));
			return;
		}
		await enter(trimmed);
	});

	host.on("before_agent_start", event => {
		if (event.agent.kind !== "main" || event.reason !== "prompt") return undefined;
		if (!campaign.state().mode) return undefined;
		return { systemPrompt: [...event.systemPrompt, renderDirectorPrompt(tools.names, config.isolationPreset)] };
	});

	host.on("tool_call", async event => {
		const state = campaign.state();
		if (!state.mode || event.agent.kind !== "main") return undefined;
		const { toolName, input } = event;
		const path = writeTarget(input);
		const observer = state.autonomy === "observer";
		if (observer) {
			if (OBSERVER_BLOCKED_TOOLS[toolName] === true) {
				return { block: true, reason: "OBSERVER_BLOCKED: observer autonomy reports only." };
			}
			if (toolName === "write" && (path.startsWith("agent://") || /^proc:\/\/[^/]+\/kill\/?$/.test(path))) {
				return { block: true, reason: "OBSERVER_BLOCKED: observer autonomy cannot steer or kill workers." };
			}
		}
		// Ad-hoc isolation stays blocked; only a branch opened under the configured preset may request it.
		if (toolName === "task" && taskIsIsolated(input)) {
			const names = taskNames(input);
			const branches = Object.values(state.branches);
			const allowed =
				config.isolationPreset !== undefined &&
				names.length > 0 &&
				names.every(name => {
					const branch = branches.find(
						item => item.id.toLowerCase() === name.toLowerCase(),
					);
					return (
						branch !== undefined &&
						isLive(branch) &&
						branch.isolation === config.isolationPreset
					);
				});
			if (!allowed) {
				return {
					block: true,
					reason:
						"ISOLATED_TASK_BLOCKED: isolated tasks require a live branch opened under the configured isolation preset.",
				};
			}
		}
		if (toolName === "contract" && state.autonomy === "chair") {
			const approved = await host.ui.confirm("Ariadne: approve this contract?");
			if (!approved) return { block: true, reason: "CHAIR_DENIED: the chair declined the contract." };
		}
		const lspAction = typeof input["action"] === "string" ? input["action"] : "";
		const approval = host.getToolApproval(toolName);
		const writeApproved = approval === "write" || approval === "exec";
		const allowlisted =
			approval === undefined && config.readOnlyTools?.includes(toolName) === true;
		const readAllowed =
			!writeApproved &&
			(toolName === "task" ||
				READ_SAFE_TOOLS[toolName] === true ||
				approval === "read" ||
				allowlisted);
		const blocked =
			BLOCKED_TOOLS[toolName] === true ||
			(toolName === "lsp" && !host.lspReadOnlyActions.has(lspAction)) ||
			(toolName === "write" && !isAllowedWrite(path)) ||
			(toolName !== "lsp" && toolName !== "write" && !readAllowed);
		if (blocked) {
			if (consumeOverride(toolName, input)) return undefined;
			const label = actionName(toolName, input);
			const reason = writeApproved
				? `POLICY_BLOCKED: ${label} has ${approval} approval and is reserved for workers; the chair can use /ariadne override <action>.`
				: BLOCKED_TOOLS[toolName] === true || toolName === "lsp" || toolName === "write"
					? `POLICY_BLOCKED: ${label} is reserved for workers; the chair can use /ariadne override <action>.`
					: `POLICY_BLOCKED: ${label} has no read approval; add it to readOnlyTools or use /ariadne override <action>.`;
			return { block: true, reason };
		}
		return undefined;
	});

	host.on("tool_result", event => {
		const state = campaign.state();
		if (!state.mode || event.agent.kind !== "main") return;
		if (event.toolName !== "task" || event.isError) return;
		const details =
			typeof event.details === "object" && event.details !== null
				? (event.details as Record<string, unknown>)
				: undefined;
		if (details === undefined) return;
		const results = Array.isArray(details["results"]) ? details["results"] : [];
		const progress = Array.isArray(details["progress"]) ? details["progress"] : [];
		const items = results.length > 0 ? results : progress;
		const tasks = Array.isArray(event.input["tasks"]) ? event.input["tasks"] : [event.input];
		for (let index = 0; index < items.length; index += 1) {
			const item = items[index];
			if (typeof item !== "object" || item === null) continue;
			const record = item as Record<string, unknown>;
			const task = tasks[index];
			const requested =
				typeof task === "object" && task !== null && typeof (task as Record<string, unknown>)["name"] === "string"
					? ((task as Record<string, unknown>)["name"] as string)
					: undefined;
			const status = record["status"];
			if (status === "failed" || status === "aborted" || record["aborted"] === true) continue;
			const settled = normalizeSettledTaskResult(record);
			if (settled === undefined) continue;
			const actual = settled.agentId;
			const current = campaign.state();
			const branch = matchTaskBranch(Object.values(current.branches), requested, actual);
			if (branch === undefined) continue;
			const usage = settled.usage;
			const model = usage?.model ?? branch.spawn?.model;
			const tier = branch.tier ?? branch.spawn?.tier;
			const mergedUsage =
				usage === undefined
					? branch.spawn?.usage
					: branch.spawn?.usage === undefined
						? usage
						: { ...branch.spawn.usage, ...usage };
			const patchPath = settled.patchPath ?? branch.spawn?.patchPath;
			const branchName = settled.branchName ?? branch.spawn?.branchName;
			const now = host.now();
			const output = record["output"];
			const draftSource = {
				...(settled.structuredOutput === undefined ? {} : { structuredOutput: settled.structuredOutput }),
				...(typeof output === "string" ? { output } : {}),
			};
			const draft = parseReportDraft({ ...draftSource, branchKey: branch.covers, at: now });
			if (draft === undefined && hasReportDraftSource(draftSource)) {
				host.ui.notify(
					`Ariadne: ENVELOPE_INVALID for ${branch.id}; no report draft was created.`,
					"warning",
				);
			}
			const attempts = usage === undefined ? branch.attempts : attachUsageToLastAttempt(branch, usage);
			const claim =
				branch.claim === undefined
					? newClaim(host.newId(), now, config.staleAfterMs, actual)
					: renewClaim(branch.claim, now, config.staleAfterMs, actual);
			const next: Branch = {
				...branch,
				status: "running",
				updatedAt: now,
				leaseUntil: claim.expiresAt,
				claim,
				attempts,
				...(draft === undefined ? {} : { draft }),
				spawn: {
					at: branch.spawn?.at ?? now,
					agentId: actual,
					...(model === undefined ? {} : { model }),
					...(tier === undefined ? {} : { tier }),
					...(mergedUsage === undefined ? {} : { usage: mergedUsage }),
					...(patchPath === undefined ? {} : { patchPath }),
					...(branchName === undefined ? {} : { branchName }),
				},
			};
			campaign.append({ type: "spawn", branch: next });
		}
	});

	host.on("subagent_lifecycle", event => {
		if (event.status !== "started" && event.status !== "running") return;
		const state = campaign.state();
		if (!state.mode || event.agent.kind !== "sub") return;
		const branch = matchTaskBranch(Object.values(state.branches), event.agent.name, event.agent.id);
		if (branch === undefined || branch.spawn !== undefined) return;
		const now = host.now();
		const claim =
			branch.claim === undefined
				? newClaim(host.newId(), now, config.staleAfterMs, event.agent.id)
				: renewClaim(branch.claim, now, config.staleAfterMs, event.agent.id);
		const next: Branch = {
			...branch,
			status: "running",
			updatedAt: now,
			leaseUntil: claim.expiresAt,
			claim,
			spawn: { at: now, agentId: event.agent.id },
		};
		campaign.append({ type: "spawn", branch: next });
	});

	const restore = async (): Promise<void> => {
		const state = campaign.replay();
		if (state.replayWarnings.length > 0) {
			host.ui.notify(`Ariadne replay: ${state.replayWarnings.join(" ")}`, "warning");
		}
		if (state.mode && host.sessionModes?.getState().vibe.status === "active") {
			await leave("Vibe is active; Ariadne did not restore.");
			return;
		}
		if (state.mode) await activateTools();
		else await deactivateTools();
		syncUi();
		syncUiTimer();
	};

	host.on("session_start", async event => {
		if (event.agent.kind !== "main") return;
		await restore();
	});
	host.on("session_switch", async event => {
		if (event.agent.kind !== "main") return;
		await restore();
	});
	host.on("session_branch", async event => {
		if (event.agent.kind !== "main") return;
		await restore();
	});
	host.on("session_tree", async event => {
		if (event.agent.kind !== "main") return;
		await restore();
	});
	host.on("session_clear", event => {
		if (event.agent.kind !== "main") return;
		syncUi();
	});
	host.on("mode_changed", async event => {
		if (event.state.vibe.status === "active" && campaign.state().mode) {
			await leave("Vibe activated; Ariadne exited to keep one director.");
		}
	});
	host.on("session_compacting", async event => {
		if (event.agent.kind !== "main" || !campaign.state().mode || !config.compactionDigest) return undefined;
		const result = await tools.execute("board", { detail: "compact" }, mainCall());
		return result.isError ? undefined : { context: [result.content] };
	});
	host.on("session_shutdown", event => {
		if (event.agent.kind !== "main") return;
		patrol.stop();
		reclaimTimer.stop();
		uiTimer.stop();
		host.ui.setStatus("ariadne", undefined);
		host.ui.setWidget("ariadne", undefined);
	});
}

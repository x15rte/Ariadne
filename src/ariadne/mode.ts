import { artifactDirectory, artifactRootPath, writeArtifactAtomically } from "./artifacts";
import type { Campaign } from "./campaign";
import {
	COMMAND_SPEC,
	completeCommandArguments,
	formatCommandNotice,
	registrationDescription,
	renderCommandHelp,
	resolveCommandLine,
	type CommandNode,
	type ParsedCommand,
} from "./commands";
import { authorizationPromptOptions, DEFAULT_CONFIG, type Autonomy } from "./config";
import { isStale, projectCoverage } from "./coverage";
import { evaluateSeal } from "./gate";
import { decideToolCall } from "./guard";
import { renderConfigView, renderHelp } from "./help";
import type { AgentLiveness, AriadneHost, CommandContext, SessionEntryLike, ToolCallContext } from "./host";
import { AriadneError, isLive, newClaim, renewClaim, type Branch, type ContractDraft } from "./ledger";
import { lessonsPathFor } from "./lessons";
import type { ModelReuseNoticer } from "./models";
import { reclaimStale } from "./reclaim";
import { computeDirectorToolSurface, effectiveDirectorToolPolicy } from "./tool-policy";
import { normalizeSettledTaskResult } from "./task-result";
import { hasReportDraftSource, parseReportDraft } from "./report-draft";
import { createPatrol } from "./patrol";
import {
	ARIADNE_MODE_MESSAGE_TYPE as MODE_CUSTOM_TYPE,
	parseAriadneModeStatus,
	renderDirectorSystemPromptBlock,
	renderModeOffMessage,
	renderModeOnMessage,
	type AriadneModeStatus,
} from "./prompts";
import { loadTemplate } from "./templates";
import { attachUsageToLastAttempt } from "./usage";
import type { RegisteredTools } from "./tools";

const UI_INTERVAL_MS = 1000;
const RECLAIM_INTERVAL_MS = 1000;
const OBSERVER_NEEDS_CONTRACT =
	"OBSERVER_NEEDS_CONTRACT: observer is a mid-Campaign switch; set a Contract under chair or autopilot first, or leave Ariadne with /ariadne off.";
type ExportSource = "board" | "retro" | "seal";

function latestPersistedModeStatus(entries: readonly SessionEntryLike[]): AriadneModeStatus | undefined {
	for (let index = entries.length - 1; index >= 0; index -= 1) {
		const entry = entries[index];
		if (entry === undefined || entry.customType !== MODE_CUSTOM_TYPE) continue;
		return parseAriadneModeStatus(entry.content);
	}
	return undefined;
}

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

export function registerMode(
	host: AriadneHost,
	campaign: Campaign,
	tools: RegisteredTools,
	modelReuse: ModelReuseNoticer,
): void {
	const mainCall = (): ToolCallContext => ({ agent: host.getAgentIdentity() });
	let entered = false;
	function vibeActive(): boolean {
		return host.sessionModes?.getState().vibe.status === "active";
	}
	function ensureModeActive(): boolean {
		if (campaign.state().mode) return true;
		host.ui.notify("MODE_NOT_ACTIVE: Ariadne mode is off; run /ariadne to activate it.", "warning");
		return false;
	}
	function notifyObserverBlocked(message: string): void {
		host.ui.notify(`OBSERVER_BLOCKED: ${message}`, "warning");
	}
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
		const attention =
			state.notes.some(note => note.text.includes("CHAIR_ATTENTION")) ||
			state.chairNote?.includes("CHAIR_ATTENTION") === true
				? " · CHAIR_ATTENTION"
				: "";
		host.ui.setStatus(
			"ariadne",
			`ARIADNE · ${coverage.counts.covered}/${coverage.counts.required} covered · owned ${coverage.counts.owned} · running ${coverage.counts.running} · ${coverage.counts.orphaned} orphaned · ${coverage.counts.quiet} quiet${attention}`,
		);
		const branches = ordered.slice(0, 10);
		if (branches.length === 0) {
			host.ui.setWidget("ariadne", ["No branches."]);
			return;
		}
		host.ui.setWidget(
			"ariadne",
			branches.map(branch => {
				const last = branch.attempts[branch.attempts.length - 1];
				const stale = isStale(branch, now, campaign.config().staleAfterMs) ? " stale" : "";
				return `${branch.id} · ${branch.status}${stale} · ${branch.covers} · ${formatAge(now - branch.updatedAt)} · review=${last?.review ?? "none"}${formatBranchActivity(branch, agents, now)}`;
			}),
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
		const config = campaign.config();
		reclaimTimer.sync(config.autoReclaim && config.staleAfterMs !== undefined && campaign.state().mode);
	}

	campaign.subscribe(syncReclaimTimer);

	async function activateTools(): Promise<void> {
		const current = host.getActiveTools();
		const known = new Set(host.getAllTools());
		const additions = tools.names.filter(name => known.has(name) && !current.includes(name));
		if (additions.length === 0) return;
		await host.setActiveTools([...current, ...additions]);
	}

	interface DirectorToolChange {
		removed: string[];
		added: string[];
		before: string[];
	}

	let toolChange: DirectorToolChange | undefined;

	function mergeTools(current: readonly string[], extra: readonly string[]): string[] {
		const merged = [...current];
		const seen = new Set(merged);
		for (const name of extra) {
			if (seen.has(name)) continue;
			seen.add(name);
			merged.push(name);
		}
		return merged;
	}

	async function applyDirectorToolPolicy(): Promise<void> {
		if (host.getAgentIdentity().kind !== "main") return;
		const active = host.getActiveTools();
		const surface = computeDirectorToolSurface({
			policy: effectiveDirectorToolPolicy(campaign.config()),
			knownTools: host.getAllTools(),
			campaignTools: tools.names,
			activeTools: active,
		});
		const campaignSet = new Set<string>(tools.names);
		const previous = toolChange;
		toolChange = {
			removed: mergeTools(previous?.removed ?? [], surface.removedTools),
			added: mergeTools(
				previous?.added ?? [],
				surface.addedTools.filter(name => !campaignSet.has(name)),
			),
			before: previous?.before ?? [...active],
		};
		if (
			active.length !== surface.activeTools.length ||
			active.some((name, index) => name !== surface.activeTools[index])
		) {
			await host.setActiveTools([...surface.activeTools]);
		}
	}

	async function restoreDirectorToolPolicy(options: { deactivateCampaign: boolean }): Promise<void> {
		if (host.getAgentIdentity().kind !== "main") return;
		const record = toolChange;
		toolChange = undefined;
		const active = host.getActiveTools();
		const known = new Set(host.getAllTools());
		const campaignSet = new Set<string>(tools.names);
		const added = new Set<string>(record?.added ?? []);
		const removed = (record?.removed ?? []).filter(name => known.has(name));
		const kept = active.filter(name => {
			if (added.has(name)) return false;
			if (options.deactivateCampaign && campaignSet.has(name)) return false;
			return true;
		});
		const finalSet = new Set(kept);
		for (const name of removed) finalSet.add(name);
		const next: string[] = [];
		const included = new Set<string>();
		const include = (name: string): void => {
			if (included.has(name) || !finalSet.has(name)) return;
			included.add(name);
			next.push(name);
		};
		for (const name of record?.before ?? []) include(name);
		for (const name of kept) include(name);
		for (const name of removed) include(name);
		if (active.length !== next.length || active.some((name, index) => name !== next[index])) {
			await host.setActiveTools(next);
		}
	}

	function directorBlockContent(): string {
		const config = campaign.config();
		return renderDirectorSystemPromptBlock({
			toolNames: tools.names,
			toolPolicy: effectiveDirectorToolPolicy(config),
			...(config.isolationPreset === undefined
				? {}
				: { isolationPreset: config.isolationPreset }),
			...authorizationPromptOptions(config),
			...(config.lessons ? { lessonsPath: lessonsPathFor(config.artifactRoot) } : {}),
		});
	}

	async function enter(directive?: string, autonomy?: Autonomy): Promise<void> {
		const state = campaign.state();
		if (state.mode) {
			host.ui.notify("Ariadne is already active.", "info");
			return;
		}
		if (autonomy === "observer" && state.contract === undefined) {
			host.ui.notify(OBSERVER_NEEDS_CONTRACT, "warning");
			return;
		}
		const recorded = state.campaignId !== "";
		let seeded = autonomy ?? (recorded ? state.autonomy : campaign.config().autonomy);
		if (seeded === "observer" && state.contract === undefined) {
			seeded = "autopilot";
			host.ui.notify(
				"Ariadne: observer needs a Contract; starting in autopilot. Use chair if you wanted manual confirmation.",
				"warning",
			);
		}
		const modes = host.sessionModes;
		if (modes === undefined) {
			host.ui.notify("Ariadne: Vibe check skipped because mode state is unavailable.", "warning");
		} else if (vibeActive()) {
			host.ui.notify(
				"VIBE_ACTIVE: Ariadne cannot enter while Vibe is active. Exit Vibe first.",
				"warning",
			);
			return;
		}
		await applyDirectorToolPolicy();
		campaign.append({ type: "mode", mode: true, autonomy: seeded });
		entered = true;
		host.sendMessage({ customType: MODE_CUSTOM_TYPE, content: renderModeOnMessage(), display: true });
		host.ui.notify("Ariadne active. You are the chair; the director plans and dispatches.", "info");
		if (directive !== undefined && directive.trim() !== "") {
			await host.sendUserMessage(directive);
		}
	}

	async function runOn(directive: string | undefined): Promise<void> {
		if (campaign.state().mode) {
			host.ui.notify(
				"MODE_ALREADY_ACTIVE: Ariadne mode is already active; no directive was sent.",
				"warning",
			);
			return;
		}
		await enter(directive);
	}

	async function runOff(): Promise<void> {
		if (!campaign.state().mode) {
			host.ui.notify("Ariadne is not active.", "info");
			return;
		}
		await leave();
	}

	function runHelp(node: CommandNode): void {
		host.sendMessage({
			customType: "ariadne.help",
			content: node.path.length === 0 ? renderHelp(campaign.config()) : renderCommandHelp(node),
			display: true,
		});
	}

	async function leave(reason?: string, options: { deactivate?: boolean } = {}): Promise<void> {
		const state = campaign.state();
		if (!state.mode) {
			if (reason === undefined) host.ui.notify("Ariadne is not active.", "info");
			return;
		}
		await restoreDirectorToolPolicy({ deactivateCampaign: options.deactivate === true });
		campaign.append({ type: "mode", mode: false, autonomy: state.autonomy });
		host.sendMessage({
			customType: MODE_CUSTOM_TYPE,
			content: renderModeOffMessage({ deactivated: options.deactivate === true }),
			display: true,
		});
		host.ui.notify(reason ?? "Ariadne off. Workers remain alive.", "info");
	}

	function runConfig(): void {
		host.sendMessage({
			customType: "ariadne.config",
			content: renderConfigView(campaign.config(), campaign.sources()),
			display: true,
		});
	}

	function runConfigReset(): void {
		campaign.swapConfiguration({ config: { ...DEFAULT_CONFIG }, sources: {} });
		syncUi();
		host.ui.notify(
			"Ariadne: configuration reset to built-in defaults. This reset is session-only: stored plugin settings and ARIADNE_CONFIG are unchanged and apply again next session.",
			"warning",
		);
	}

	async function runBoard(overlay: boolean): Promise<void> {
		if (!ensureModeActive()) return;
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
		if (!ensureModeActive()) return;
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
				host.ui.notify(
					`EXPORT_WRITE_FAILED: Ariadne: ${source} export could not be written to ${path}: ${message}`,
					"error",
				);
			}
		}
		if (written === files.length) {
			host.ui.notify(`Ariadne: exported ${source} to ${directory}.`, "info");
		}
	}

	async function runExport(source: ExportSource): Promise<void> {
		const state = campaign.state();
		if (state.campaignId === "") {
			host.ui.notify("NO_CAMPAIGN: export requires an active Campaign.", "warning");
			return;
		}
		if (source === "seal") {
			const receipt = state.lastReceipt;
			if (receipt === undefined) {
				host.ui.notify("NO_SEAL_RECEIPT: no seal receipt to export; run seal first.", "warning");
				return;
			}
			let report: string;
			try {
				report = await host.fs.read(receipt.reportPath);
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				host.ui.notify(
					`EXPORT_READ_FAILED: Ariadne: seal report could not be read: ${message}`,
					"error",
				);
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
		if (!ensureModeActive()) return;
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
		if (!ensureModeActive()) return;
		const result = await tools.execute("hint", { text }, mainCall());
		host.ui.notify(result.content, result.isError ? "error" : "info");
	}

	async function runSteer(requestedBranch: string, text: string): Promise<void> {
		if (!ensureModeActive()) return;
		const state = campaign.state();
		if (state.autonomy === "observer") {
			notifyObserverBlocked("Observer Autonomy cannot Steer Workers.");
			return;
		}
		const branch = Object.values(state.branches).find(
			item => item.id.toLowerCase() === requestedBranch.toLowerCase(),
		);
		if (branch === undefined) {
			host.ui.notify(`UNKNOWN_BRANCH: Ariadne: branch ${requestedBranch} does not exist.`, "warning");
			return;
		}
		if (!isLive(branch)) {
			host.ui.notify(
				`TERMINAL_BRANCH: Ariadne: branch ${branch.id} is ${branch.status}; it cannot be steered.`,
				"warning",
			);
			return;
		}
		const agentId = branch.spawn?.agentId;
		if (agentId === undefined) {
			host.ui.notify(`NO_WORKER: Ariadne: branch ${branch.id} has no worker to steer.`, "warning");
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
			host.ui.notify(
				`STEER_FAILED: Ariadne: steer ${branch.id} failed: ${delivered.message}`,
				"error",
			);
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
		host.ui.notify(`Ariadne: steered ${agentId} on ${branch.id}.`, "info");
	}

	async function runAutonomy(value: string, directive?: string): Promise<void> {
		const autonomy = value as Autonomy;
		if (autonomy === "observer" && campaign.state().contract === undefined) {
			host.ui.notify(
				OBSERVER_NEEDS_CONTRACT,
				"warning",
			);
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

	async function runSeal(text: string | undefined): Promise<void> {
		if (!ensureModeActive()) return;
		if (text !== undefined && text.trim() !== "") {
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

	async function runCancel(): Promise<void> {
		if (!ensureModeActive()) return;
		const state = campaign.state();
		if (state.autonomy === "observer") {
			notifyObserverBlocked("Observer Autonomy cannot cancel live Branches.");
			return;
		}
		let canceled = 0;
		for (const branch of Object.values(state.branches).filter(isLive)) {
			const result = await tools.execute(
				"cancel",
				{ id: branch.id, reason: "stopped by chair" },
				mainCall(),
			);
			if (result.isError) {
				host.ui.notify(result.content, "error");
				continue;
			}
			canceled += 1;
		}
		host.ui.notify(`Canceled ${canceled} live Branch(es).`, "info");
	}

	async function runNew(ctx: CommandContext, templateName?: string): Promise<void> {
		let template: ContractDraft | undefined;
		if (templateName !== undefined) {
			try {
				template = await loadTemplate(host, campaign.config(), templateName);
			} catch (error) {
				const message =
					error instanceof AriadneError
						? `${error.code}: ${error.message}`
						: `Ariadne: ${error instanceof Error ? error.message : String(error)}`;
				host.ui.notify(message, "error");
				return;
			}
		}
		const started = await ctx.newSession();
		if (!started) {
			host.ui.notify(
				"Ariadne: new session cancelled; the current session and Campaign are unchanged.",
				"warning",
			);
			return;
		}
		campaign.reset();
		modelReuse.reset();
		entered = false;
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

	function templateNames(): readonly string[] {
		const root = artifactRootPath(campaign.config().artifactRoot, "templates");
		return host.fs
			.list(root)
			.filter(path => path.startsWith(`${root}/`) && path.endsWith(".json"))
			.map(path => path.slice(root.length + 1, -".json".length));
	}

	type ModeCommandHandler = (command: ParsedCommand, ctx: CommandContext) => Promise<void> | void;
	const handlers: Record<string, ModeCommandHandler> = {
		root: async () => {
			await enter();
		},
		on: command => runOn(command.args["directive"]),
		off: () => runOff(),
		config: () => runConfig(),
		"config reset": () => runConfigReset(),
		board: command => runBoard(command.flags["overlay"] === true),
		retro: () => runRetro(),
		export: command => runExport((command.args["source"] ?? "") as ExportSource),
		hint: command => runHint(command.args["text"] ?? ""),
		steer: command => runSteer(command.args["branch"] ?? "", command.args["text"] ?? ""),
		cancel: () => runCancel(),
		seal: command => runSeal(command.args["note"]),
		new: (command, ctx) =>
			runNew(ctx, typeof command.flags["template"] === "string" ? command.flags["template"] : undefined),
		autonomy: command => runAutonomy(command.args["value"] ?? "", command.args["directive"]),
	};

	host.registerCommand(
		"ariadne",
		registrationDescription(COMMAND_SPEC),
		async (args, ctx) => {
			const resolution = resolveCommandLine(COMMAND_SPEC, args);
			if (resolution.kind === "error") {
				host.ui.notify(formatCommandNotice(resolution.error), "warning");
				return;
			}
			if (resolution.kind === "help") {
				runHelp(resolution.node);
				return;
			}
			const handler = handlers[resolution.command.node.action];
			if (handler === undefined) {
				host.ui.notify(
					formatCommandNotice({
						code: "UNKNOWN_COMMAND",
						message: `unknown command "${resolution.command.node.path.join(" ")}". Run /ariadne help.`,
					}),
					"warning",
				);
				return;
			}
			await handler(resolution.command, ctx);
		},
		args =>
			completeCommandArguments(COMMAND_SPEC, args, {
				state: campaign.state(),
				templateNames,
			}),
	);

	host.on("tool_call", async event => {
		if (event.agent.kind !== "main") return undefined;
		const state = campaign.state();
		const config = campaign.config();
		const { toolName, input } = event;
		const decision = decideToolCall({
			mode: state.mode,
			autonomy: state.autonomy,
			agentKind: event.agent.kind,
			toolName,
			input,
			isolationPreset: config.isolationPreset,
			branches: Object.values(state.branches),
			policy: effectiveDirectorToolPolicy(config),
			campaignTools: tools.names,
		});
		if (decision.confirmContract) {
			const approved = await host.ui.confirm("Ariadne: approve this contract?");
			if (!approved) return { block: true, reason: "CHAIR_DENIED: the chair declined the contract." };
		}
		return decision.outcome.kind === "block" ? { block: true, reason: decision.outcome.reason } : undefined;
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
			const config = campaign.config();
			const draftSource = { structuredOutput: settled.structuredOutput };
			const draft = parseReportDraft({ ...draftSource, at: now });
			if (draft === undefined && hasReportDraftSource(draftSource)) {
				host.ui.notify(
					`Ariadne: REPORT_DRAFT_INVALID for ${branch.id}; no report draft was created.`,
					"warning",
				);
			}
			const previousLast = branch.attempts.at(-1);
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
			const last = attempts.at(-1);
			if (last !== undefined) {
				const previousModel = previousLast?.model ?? previousLast?.usage?.model;
				const lastModel = last.model ?? last.usage?.model;
				if (previousModel === undefined && lastModel !== undefined) {
					modelReuse.notice(campaign.state(), branch.covers, last);
				}
			}
		}
	});

	host.on("subagent_lifecycle", event => {
		if (event.status !== "started" && event.status !== "running") return;
		const state = campaign.state();
		if (!state.mode || event.agent.kind !== "sub") return;
		const branch = matchTaskBranch(Object.values(state.branches), event.agent.name, event.agent.id);
		if (branch === undefined || branch.spawn !== undefined) return;
		const now = host.now();
		const config = campaign.config();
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
		const replay = campaign.replay();
		entered = replay.entered;
		modelReuse.reset();
		const state = replay.state;
		if (state.replayWarnings.length > 0) {
			host.ui.notify(`Ariadne replay: ${state.replayWarnings.join(" ")}`, "warning");
		}
		const vibeIsActive = vibeActive();
		if (state.mode && vibeIsActive) {
			await leave("Vibe is active; Ariadne did not restore.", { deactivate: true });
			return;
		}
		if (vibeIsActive) {
			await restoreDirectorToolPolicy({ deactivateCampaign: true });
		} else if (state.mode) {
			await applyDirectorToolPolicy();
		} else if (replay.entered) {
			await restoreDirectorToolPolicy({ deactivateCampaign: false });
			await activateTools();
		} else {
			await restoreDirectorToolPolicy({ deactivateCampaign: true });
		}

		const latestMode = latestPersistedModeStatus(host.getBranch());
		if (state.mode) {
			if (latestMode !== "on") {
				host.sendMessage({ customType: MODE_CUSTOM_TYPE, content: renderModeOnMessage(), display: true });
			}
		} else if (replay.entered && latestMode !== "off") {
			host.sendMessage({
				customType: MODE_CUSTOM_TYPE,
				content: renderModeOffMessage({ deactivated: vibeIsActive }),
				display: true,
			});
		}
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
		if (event.state.vibe.status !== "active") return;
		if (campaign.state().mode) {
			await leave("Vibe activated; Ariadne exited to keep one director.", { deactivate: true });
			return;
		}
		await restoreDirectorToolPolicy({ deactivateCampaign: true });
	});
	host.on("before_agent_start", event => {
		if (event.agent.kind !== "main" || event.reason !== "prompt" || !entered) return undefined;
		if (vibeActive()) return undefined;
		return { systemPrompt: [...event.systemPrompt, directorBlockContent()] };
	});
	host.on("session_compacting", async event => {
		if (event.agent.kind !== "main" || !entered) return undefined;
		const active = campaign.state().mode;
		const context: string[] = [];
		if (active && campaign.config().compactionDigest) {
			const result = await tools.execute("board", { detail: "compact" }, mainCall());
			if (!result.isError) context.push(result.content);
		}
		context.push(
			active ? renderModeOnMessage() : renderModeOffMessage({ deactivated: vibeActive() }),
		);
		return { context };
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

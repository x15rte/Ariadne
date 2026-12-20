import { ARIADNE_TOOL_NAMES, TOOL_CATALOG } from "./catalog";
import {
	DEFAULT_CONFIG,
	type AriadneConfig,
	type Autonomy,
	type ConfigSource,
	type ConfigSources,
} from "./config";

interface CommandHelp {
	usage: string;
	description: string;
}

interface AutonomyHelp {
	value: Autonomy;
	description: string;
}

interface ConfigHelpEntry {
	description: string;
	special?: string;
}

const COMMANDS: readonly CommandHelp[] = [
	{
		usage: "/ariadne [<goal>]",
		description: "Enter Ariadne; an optional goal becomes the Director's opening directive.",
	},
	{ usage: "/ariadne help", description: "Show this reference, whether Ariadne is on or off." },
	{
		usage: "/ariadne config",
		description:
			"Show settings that differ from their built-in defaults, with the winning layer and how to clear a stored key.",
	},
	{
		usage: "/ariadne config reset",
		description:
			"Restore built-in defaults for this session only; stored settings and ARIADNE_CONFIG are untouched.",
	},
	{
		usage: "/ariadne board [overlay]",
		description: "Render the campaign digest; overlay opens the read-only view when available.",
	},
	{ usage: "/ariadne retro", description: "Render attempts by key with angle, model, outcome, and review." },
	{
		usage: "/ariadne export board|retro|seal",
		description: "Write Markdown and JSON under the campaign's exports directory; seal needs a receipt.",
	},
	{ usage: "/ariadne hint <text>", description: "Append durable chair guidance carried into later briefs." },
	{ usage: "/ariadne tell <branch> <text>", description: "Send steering text to the branch's live worker." },
	{ usage: "/ariadne stop", description: "Cancel every live branch atomically." },
	{
		usage: "/ariadne done [note]",
		description: "Run the seal and post the report; the optional note is journaled.",
	},
	{
		usage: "/ariadne new [--template <name>]",
		description: "Start a new session and enter Ariadne, optionally from a contract template.",
	},
	{
		usage: "/ariadne autonomy <chair|autopilot|observer> [directive]",
		description: "Set the Autonomy preset, entering Ariadne with it when Ariadne is off.",
	},
	{
		usage: "/ariadne off",
		description:
			"Leave Ariadne mode; Campaign tools stay listed but refuse calls until /ariadne; Workers stay alive.",
	},
];

const AUTONOMY: readonly AutonomyHelp[] = [
	{
		value: "autopilot",
		description:
			"Auto-confirm the Contract and every revision; the ledger journals each skipped confirmation. Active participation. This is the default.",
	},
	{
		value: "chair",
		description: "Confirm the Contract and every revision; a denial blocks. Active participation.",
	},
	{
		value: "observer",
		description:
			"Reports only, and a mid-Campaign switch that needs an existing Contract. Allowed: report, verify, hint, board, retro, seal. Refused: contract, add_intents, open_branch_for_intent, open_branch, open_wave, attach, adopt, cancel, correct, resume, record_decision, tell, kill.",
	},
];

export const CONFIG_HELP: Record<keyof AriadneConfig, ConfigHelpEntry> = {
	autonomy: { description: "Default Autonomy for a new campaign.", special: "autopilot | chair | observer" },
	authorization: {
		description: "Inject the authorized-campaign block into Director and Worker prompts.",
		special: "true | false; false removes the block",
	},
	authorizationStatement: {
		description: "Replace only the authorization premise carried into prompts.",
		special: "empty = built-in premise",
	},
	minAttempts: { description: "Floor on attempts recorded for a required key.", special: "0 = unset" },
	maxAttemptsPerKey: {
		description: "Fallback cap on attempts recorded for one coverage key when the Contract budget omits it; advisory.",
		special: "0 = unset",
	},
	maxBranches: {
		description: "Fallback cap on branches in the campaign when the Contract budget omits it.",
		special: "0 = unset",
	},
	maxActiveBranches: {
		description: "Fallback cap on simultaneously live branches when the Contract budget omits it; advisory.",
		special: "0 = unset",
	},
	maxWallClockMs: {
		description: "Fallback wall-clock budget for the campaign when the Contract budget omits it; advisory.",
		special: "0 = unset",
	},
	maxCandidateIntents: { description: "Cap on observed items awaiting promotion.", special: "0 = unset" },
	staleAfterMs: { description: "Age after which a claim or worker is stale.", special: "0 = unset" },
	autoReclaim: { description: "Reclaim stale branches automatically." },
	boardCompactTokens: { description: "Token budget for the compact board digest.", special: "0 = unlimited" },
	retroRecentAttempts: { description: "Recent attempts shown per key in retro.", special: "0 = unlimited" },
	evidenceMaxBytes: { description: "Largest evidence artifact read in full.", special: "0 = unset" },
	evidenceTtlMs: { description: "How long evidence stays fresh before rehash.", special: "0 = unset" },
	rehashEvidence: { description: "Rehash path evidence when it is read." },
	briefMaxTokens: { description: "Token budget for a branch brief.", special: "0 = unset" },
	artifactRoot: {
		description: "Directory for reports, exports, snapshots, templates, and lessons.",
	},
	sealReport: { description: "Write a report file when seal runs." },
	boardSnapshot: { description: "Write the board snapshot on campaign updates." },
	compactionDigest: { description: "Inject the board digest during session compaction." },
	lessons: { description: "Write a bounded Lesson to lessons.md on Seal when an Attempt exists." },
	lessonsMaxBlocks: {
		description: "Maximum Lesson blocks retained in lessons.md.",
		special: "positive integer",
	},
	lessonsMaxBytes: {
		description: "Maximum bytes retained in lessons.md; the newest Lesson block is always kept.",
		special: "positive integer",
	},
	defaultTier: { description: "Default model tier for dispatched workers.", special: "unset | fast | good" },
	isolationPreset: {
		description: "Named host isolation preset for task dispatch.",
		special: "name, or empty = unset",
	},
	maxParallelPerKey: {
		description:
			"Global hard cap on active Intents per coverage key. The key's parallel applies when this is 0; the smaller value applies when both are set; this value applies when the key omits it.",
		special: "0 = no global cap; per-key 0 = no per-key limit",
	},
	patrolIntervalMs: {
		description: "Patrol wake interval in milliseconds; wakes an idle Director only for actionable work.",
		special: "0 = disabled; non-zero below 60000 falls back to 600000",
	},
	crosscheckWindowMs: { description: "Window for a sibling to crosscheck a verified cover.", special: "0 = unset" },
	effortMs: { description: "Advisory effort window carried into a brief.", special: "0 = unset" },
	checkpointEveryMs: {
		description: "Advisory checkpoint interval carried into a brief.",
		special: "0 = unset",
	},
};

const CONFIG_SOURCE_LABELS: Record<ConfigSource, string> = {
	env: "ARIADNE_CONFIG",
	plugin: "plugin settings",
	default: "built-in default",
};

export function renderConfigView(config: AriadneConfig, sources: ConfigSources): string {
	const keys = (Object.keys(CONFIG_HELP) as (keyof AriadneConfig)[]).sort();
	const rows = keys
		.filter(key => config[key] !== DEFAULT_CONFIG[key])
		.map(key => {
			const layer = sources[key] ?? "default";
			return `  ${key}=${String(config[key])} — ${CONFIG_SOURCE_LABELS[layer]}`;
		});
	if (rows.length === 0) rows.push("  All settings are at their built-in defaults.");
	return [
		...rows,
		"",
		"Persist settings on /settings → Extensions. Clear one stored key with:",
		"  omp plugin config delete ariadne <key>",
		"ARIADNE_CONFIG is a one-process override that applies to the next session; after a reset, it does not apply for the rest of this session.",
	].join("\n");
}

function firstSentence(text: string): string {
	const match = /^(.*?[.!?])(?:\s|$)/.exec(text.trim());
	return (match?.[1] ?? text).trim();
}

export function renderHelp(config: AriadneConfig): string {
	const root = config.artifactRoot;
	const directorNames = ARIADNE_TOOL_NAMES.filter(name => !TOOL_CATALOG[name].workerOnly);
	const workerNames = ARIADNE_TOOL_NAMES.filter(name => TOOL_CATALOG[name].workerOnly);
	return [
		"Ariadne reference",
		"",
		"Commands",
		...COMMANDS.map(command => `  ${command.usage}\n      ${command.description}`),
		"",
		"Autonomy",
		...AUTONOMY.map(item => `  ${item.value} — ${item.description}`),
		"  chair and autopilot differ only in whether a Contract change waits for confirmation; observer is the participation axis.",
		"",
		"Policy",
		"  Tool discipline is prompt-level: the Director inspects read-only and asks the chair before execution or file edits; the transcript is the audit surface.",
		"  The guard hard-blocks only observer exclusions, isolated dispatch without a live Branch under the configured isolation preset, an unconfirmed Contract under chair Autonomy, and Campaign tool calls while Ariadne mode is off.",
		"",
		"Notices",
		"  Patrol — fixed-interval wake in the main session for an idle Director, only when work is actionable: a Recovery round, an open Intent without a live Branch, an open Observed item or Suggestion, a Branch alert, or a budget overrun. Healthy live work alone does not wake it; Recovery keeps its four-interval CHAIR_ATTENTION backoff.",
		"  CHAIR_ATTENTION — advisory. Reports an unchanged recovery round and backs off for four patrol intervals; it does not stop Workers or gate the Seal.",
		"",
		"Director tools",
		...directorNames.map(name => `  ${name} — ${firstSentence(TOOL_CATALOG[name].description)}`),
		"",
		"Worker-only tool",
		...workerNames.map(name => `  ${name} — ${firstSentence(TOOL_CATALOG[name].description)}`),
		"",
		"Configuration",
		"  Defaults are built in; 0 clears an optional positive integer, or means unlimited for boardCompactTokens and retroRecentAttempts.",
		"  lessonsMaxBlocks and lessonsMaxBytes require positive integers; 0 or an invalid value warns and falls back to the default.",
		"  Persist settings on /settings → Extensions. ARIADNE_CONFIG is a one-process override; settings apply on the next session.",
		...Object.entries(CONFIG_HELP).map(([key, entry]) => {
			const fallback = DEFAULT_CONFIG[key as keyof AriadneConfig];
			const value = fallback === undefined ? "unset" : String(fallback);
			const special = entry.special === undefined ? "" : ` (${entry.special})`;
			return `  ${key}=${value} — ${entry.description}${special}`;
		}),
		"",
		"Artifacts",
		`  Files are written under ${root}:`,
		`  report: ${root}/<campaign-id>/report-<timestamp>.md`,
		`  exports: ${root}/<campaign-id>/exports/{board,retro,seal}.{md,json}`,
		`  board snapshot: ${root}/<campaign-id>/board.md`,
		`  templates: ${root}/templates/<name>.json`,
		`  lessons: ${root}/lessons.md`,
	].join("\n");
}

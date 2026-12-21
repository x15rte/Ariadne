import type { CommandCompletion } from "./host";
import { isLive, type AriadneState } from "./ledger";

export type CommandErrorCode = "UNKNOWN_COMMAND" | "BAD_USAGE";

export interface CommandError {
	readonly code: CommandErrorCode;
	readonly message: string;
}

export interface CompletionContext {
	readonly state: AriadneState;
	readonly templateNames: () => readonly string[];
}

export interface CommandValueSpec {
	readonly value: string;
	readonly description: string;
	readonly trailingSpace?: boolean;
	readonly availability?: (context: CompletionContext) => string | undefined;
}

export type CompletionProviderId = "branches" | "templates" | "none";

export interface PositionalSpec {
	readonly key: string;
	readonly label: string;
	readonly kind: "enum" | "token" | "text" | "path";
	readonly required?: boolean;
	readonly description: string;
	readonly values?: readonly CommandValueSpec[];
	readonly completion?: CompletionProviderId;
	readonly trailingSpace?: boolean;
}

export interface FlagSpec {
	readonly key: string;
	readonly name: string;
	readonly description: string;
	readonly valueName?: string;
	readonly valueCompletion?: CompletionProviderId;
	readonly valueTrailingSpace?: boolean;
	readonly availability?: (context: CompletionContext) => string | undefined;
}

export interface CommandErrorDoc {
	readonly code: string;
	readonly description: string;
}

export interface CommandHelpDetails {
	readonly description: string;
	readonly arguments: readonly string[];
	readonly flags: readonly string[];
	readonly preconditions: readonly string[];
	readonly effects: readonly string[];
	readonly errors: readonly CommandErrorDoc[];
	readonly examples: readonly string[];
}

export interface CommandNode {
	readonly name: string;
	readonly path: readonly string[];
	readonly usage: string;
	readonly summary: string;
	readonly action: string;
	readonly help: CommandHelpDetails;
	readonly formerNames?: readonly string[];
	readonly positionals?: readonly PositionalSpec[];
	readonly flags?: readonly FlagSpec[];
	readonly children?: readonly CommandNode[];
	readonly completionNote?: (context: CompletionContext) => string | undefined;
	readonly takesPathArgument?: boolean;
}

export interface ParsedCommand {
	readonly node: CommandNode;
	readonly flags: Readonly<Record<string, string | true>>;
	readonly args: Readonly<Record<string, string>>;
}

export type CommandResolution =
	| { readonly kind: "run"; readonly command: ParsedCommand }
	| { readonly kind: "help"; readonly node: CommandNode }
	| { readonly kind: "error"; readonly error: CommandError };

interface RawToken {
	readonly text: string;
	readonly start: number;
}

interface HelpWords {
	readonly words: readonly string[];
}

function tokenize(input: string): RawToken[] {
	const tokens: RawToken[] = [];
	const pattern = /\S+/g;
	for (let match = pattern.exec(input); match !== null; match = pattern.exec(input)) {
		tokens.push({ text: match[0], start: match.index });
	}
	return tokens;
}

function editDistance(left: string, right: string): number {
	const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
	for (let row = 1; row <= left.length; row += 1) {
		let diagonal = previous[0] ?? 0;
		previous[0] = row;
		for (let column = 1; column <= right.length; column += 1) {
			const above = previous[column] ?? 0;
			const insertion = (previous[column - 1] ?? 0) + 1;
			const deletion = above + 1;
			const substitution = diagonal + (left[row - 1] === right[column - 1] ? 0 : 1);
			const next = Math.min(insertion, deletion, substitution);
			previous[column] = next;
			diagonal = above;
		}
	}
	return previous[right.length] ?? 0;
}

function suggestNames(token: string, siblings: readonly CommandNode[]): string[] {
	const lower = token.toLowerCase();
	const renamed = siblings
		.filter(sibling => sibling.formerNames?.some(name => name.toLowerCase() === lower) === true)
		.map(sibling => sibling.name)
		.sort((a, b) => a.localeCompare(b));
	if (renamed.length > 0) return [...new Set(renamed)].slice(0, 3);
	const scored: { name: string; distance: number }[] = [];
	for (const sibling of siblings) {
		const name = sibling.name;
		const target = name.toLowerCase();
		const distance = editDistance(lower, target);
		const limit = Math.max(lower.length, target.length) <= 3 ? 1 : 2;
		const prefixMatch = lower.length >= 2 && target.startsWith(lower);
		if (prefixMatch || ((distance > 0 || token !== name) && distance <= limit)) {
			scored.push({ name, distance: prefixMatch ? Math.min(distance, 1) : distance });
		}
	}
	scored.sort((a, b) => a.distance - b.distance || a.name.localeCompare(b.name));
	return scored.slice(0, 3).map(item => item.name);
}

function formatSuggestions(names: readonly string[]): string {
	if (names.length === 0) return "";
	return ` Did you mean ${names.map(name => `"${name}"`).join(", ")}?`;
}

function unknownCommandError(
	node: CommandNode,
	token: string,
	siblings: readonly CommandNode[],
): CommandError {
	const suggestions = suggestNames(token, siblings);
	const location =
		node.path.length === 0 ? "" : ` under "/ariadne ${node.path.join(" ")}"`;
	const helpPath = node.path.length === 0 ? "" : ` ${node.path.join(" ")}`;
	return {
		code: "UNKNOWN_COMMAND",
		message: `unknown command "${token}"${location}.${formatSuggestions(suggestions)} Run /ariadne help${helpPath}.`,
	};
}

function badUsageError(node: CommandNode, detail: string): CommandError {
	const helpPath = node.path.length === 0 ? "" : ` ${node.path.join(" ")}`;
	return {
		code: "BAD_USAGE",
		message: `${detail}. Usage: ${node.usage}. Run /ariadne help${helpPath} for details.`,
	};
}

function formatExpected(values: readonly string[], noun = "value"): string {
	if (values.length === 0) return `no ${noun}`;
	if (values.length === 1) return values[0] ?? "";
	if (values.length === 2) return `${values[0]} or ${values[1]}`;
	return `${values.slice(0, -1).join(", ")}, or ${values[values.length - 1]}`;
}

function childNamed(node: CommandNode, name: string): CommandNode | undefined {
	return node.children?.find(child => child.name === name);
}

function resolveHelpPath(root: CommandNode, words: readonly string[]): CommandNode | CommandError {
	let current = root;
	for (const word of words) {
		const children = current.children ?? [];
		const child = children.find(item => item.name === word);
		if (child === undefined) return unknownCommandError(current, word, children);
		current = child;
	}
	return current;
}

function isCommandError(value: CommandNode | CommandError): value is CommandError {
	return "code" in value;
}

function parseHelp(node: CommandNode, root: CommandNode, tokens: readonly RawToken[], start: number): CommandResolution {
	const words: string[] = [];
	for (let index = start; index < tokens.length; index += 1) {
		const token = tokens[index];
		if (token === undefined) continue;
		if (token.text.startsWith("-")) {
			return { kind: "error", error: badUsageError(node, `unknown flag "${token.text}"`) };
		}
		words.push(token.text);
	}
	if (words.length === 0) return { kind: "help", node: root };
	const target = resolveHelpPath(root, words);
	if (isCommandError(target)) return { kind: "error", error: target };
	return { kind: "help", node: target };
}

function parseNodeArguments(
	node: CommandNode,
	tokens: readonly RawToken[],
	start: number,
	input: string,
): CommandResolution {
	const positionals = node.positionals ?? [];
	const flags: Record<string, string | true> = {};
	const values: Record<string, string> = {};
	let position = 0;
	let pendingFlag: FlagSpec | undefined;
	let index = start;
	while (index < tokens.length) {
		const token = tokens[index];
		if (token === undefined) break;
		if (pendingFlag !== undefined) {
			if (token.text.startsWith("-")) {
				return {
					kind: "error",
					error: badUsageError(
						node,
						`flag "${pendingFlag.name}" needs a ${pendingFlag.valueName ?? "value"}`,
					),
				};
			}
			flags[pendingFlag.key] = token.text;
			pendingFlag = undefined;
			index += 1;
			continue;
		}
		if (token.text.startsWith("-")) {
			const flag = node.flags?.find(item => item.name === token.text);
			if (flag === undefined) {
				return { kind: "error", error: badUsageError(node, `unknown flag "${token.text}"`) };
			}
			if (flags[flag.key] !== undefined) {
				return { kind: "error", error: badUsageError(node, `duplicate flag "${flag.name}"`) };
			}
			if (flag.valueName !== undefined) {
				pendingFlag = flag;
				index += 1;
				continue;
			}
			flags[flag.key] = true;
			index += 1;
			continue;
		}
		const positional = positionals[position];
		if (positional === undefined) {
			return { kind: "error", error: badUsageError(node, `unexpected argument "${token.text}"`) };
		}
		if (positional.kind === "text") {
			values[positional.key] = input.slice(token.start).trim();
			position += 1;
			index = tokens.length;
			break;
		}
		if (positional.kind === "enum") {
			const allowed = positional.values ?? [];
			const matched = allowed.find(item => item.value === token.text);
			if (matched === undefined) {
				return {
					kind: "error",
					error: badUsageError(
						node,
						`invalid value "${token.text}" for ${positional.label}; expected ${formatExpected(allowed.map(item => item.value))}`,
					),
				};
			}
			values[positional.key] = matched.value;
			position += 1;
			index += 1;
			continue;
		}
		if (positional.kind === "token") {
			values[positional.key] = token.text;
			position += 1;
			index += 1;
			continue;
		}
		return { kind: "error", error: badUsageError(node, `unexpected argument "${token.text}"`) };
	}
	if (pendingFlag !== undefined) {
		return {
			kind: "error",
			error: badUsageError(
				node,
				`flag "${pendingFlag.name}" needs a ${pendingFlag.valueName ?? "value"}`,
			),
		};
	}
	for (const positional of positionals) {
		if (positional.required === true && values[positional.key] === undefined) {
			return { kind: "error", error: badUsageError(node, `missing ${positional.label}`) };
		}
	}
	for (const positional of positionals) {
		if (values[positional.key] !== undefined && flags[positional.key] !== undefined) {
			return { kind: "error", error: badUsageError(node, `duplicate argument for ${positional.label}`) };
		}
	}
	return { kind: "run", command: { node, flags, args: values } };
}

export function resolveCommandLine(root: CommandNode, args: string): CommandResolution {
	const tokens = tokenize(args);
	if (tokens.length === 0) {
		return { kind: "run", command: { node: root, flags: {}, args: {} } };
	}
	const first = tokens[0];
	if (first === undefined) return { kind: "run", command: { node: root, flags: {}, args: {} } };
	if (first.text === "--help") return { kind: "help", node: root };
	if (first.text.startsWith("-")) {
		return { kind: "error", error: badUsageError(root, `unknown flag "${first.text}"`) };
	}
	let node = root;
	let index = 0;
	let child = childNamed(node, first.text);
	if (child === undefined) {
		return { kind: "error", error: unknownCommandError(node, first.text, node.children ?? []) };
	}
	node = child;
	index = 1;
	while (true) {
		if (index < tokens.length && tokens[index]?.text === "--help") {
			return { kind: "help", node };
		}
		const children = node.children;
		if (
			children !== undefined &&
			children.length > 0 &&
			node.positionals === undefined &&
			node.flags === undefined
		) {
			if (index >= tokens.length) {
				return { kind: "run", command: { node, flags: {}, args: {} } };
			}
			const next = tokens[index];
			if (next === undefined) return { kind: "run", command: { node, flags: {}, args: {} } };
			if (next.text.startsWith("-")) {
				return { kind: "error", error: badUsageError(node, `unknown flag "${next.text}"`) };
			}
			const matched = children.find(item => item.name === next.text);
			if (matched === undefined) {
				return { kind: "error", error: unknownCommandError(node, next.text, children) };
			}
			node = matched;
			index += 1;
			continue;
		}
		break;
	}
	if (node.takesPathArgument === true) {
		return parseHelp(node, root, tokens, index);
	}
	return parseNodeArguments(node, tokens, index, args);
}

export function formatCommandNotice(error: CommandError): string {
	return `${error.code}: ${error.message}`;
}

function requiresMoreInput(node: CommandNode): boolean {
	return node.positionals?.some(positional => positional.required === true) === true;
}

function nodeDescription(node: CommandNode, context: CompletionContext): string {
	const note = node.completionNote?.(context);
	return note === undefined ? node.summary : `${node.summary} ${note}`;
}

function completionItem(
	label: string,
	replacement: readonly string[],
	continuation: boolean,
	description: string,
): CommandCompletion {
	return {
		label,
		value: `${replacement.join(" ")}${continuation ? " " : ""}`,
		description,
	};
}

function branchCompletions(context: CompletionContext): readonly { token: string; label: string; description: string; continuation: boolean }[] {
	return Object.values(context.state.branches)
		.filter(isLive)
		.map(branch => ({
			token: branch.id,
			label: branch.id,
			description: `Coverage key ${branch.covers} · status ${branch.status}`,
			continuation: true,
		}));
}

function templateCompletions(context: CompletionContext): readonly { token: string; label: string; description: string; continuation: boolean }[] {
	return context.templateNames().map(name => ({
		token: name,
		label: name,
		description: `Contract template ${name} from the templates directory.`,
		continuation: true,
	}));
}

function providerCompletions(
	provider: CompletionProviderId | undefined,
	context: CompletionContext,
): readonly { token: string; label: string; description: string; continuation: boolean }[] | null {
	if (provider === "branches") return branchCompletions(context);
	if (provider === "templates") return templateCompletions(context);
	return null;
}

function matchesPrefix(candidate: string, current: string): boolean {
	return candidate.toLowerCase().startsWith(current.toLowerCase());
}

function descendantNodes(root: CommandNode): CommandNode[] {
	const result: CommandNode[] = [];
	const visit = (node: CommandNode): void => {
		for (const child of node.children ?? []) {
			result.push(child);
			visit(child);
		}
	};
	visit(root);
	return result;
}

function helpCompletions(
	root: CommandNode,
	helpWords: readonly string[],
	current: string,
	context: CompletionContext,
): readonly CommandCompletion[] | null {
	let prefixNode = root;
	for (const word of helpWords) {
		const child = childNamed(prefixNode, word);
		if (child === undefined) return null;
		prefixNode = child;
	}
	const partial = current.toLowerCase();
	const items: CommandCompletion[] = [];
	for (const node of descendantNodes(root)) {
		if (helpWords.length === 0) {
			const first = node.path[0];
			if (first === undefined || !first.toLowerCase().startsWith(partial)) continue;
		} else {
			if (node.path.length <= helpWords.length) continue;
			let matches = true;
			for (let index = 0; index < helpWords.length; index += 1) {
				if (node.path[index] !== helpWords[index]) {
					matches = false;
					break;
				}
			}
			if (!matches) continue;
			const next = node.path[helpWords.length];
			if (next === undefined || !next.toLowerCase().startsWith(partial)) continue;
		}
		items.push(
			completionItem(
				node.path.join(" "),
				["help", ...node.path],
				false,
				nodeDescription(node, context),
			),
		);
	}
	if (items.length === 0) return null;
	return items;
}

export function completeCommandArguments(
	root: CommandNode,
	args: string,
	context: CompletionContext,
): readonly CommandCompletion[] | null {
	const tokens = tokenize(args);
	const trailingSpace = /\s$/.test(args);
	const current = trailingSpace || tokens.length === 0 ? "" : (tokens[tokens.length - 1]?.text ?? "");
	const settledCount = trailingSpace || tokens.length === 0 ? tokens.length : tokens.length - 1;
	const settled = tokens.slice(0, settledCount).map(token => token.text);

	let node = root;
	let flags: Record<string, string | true> = {};
	let position = 0;
	let pendingFlag: FlagSpec | undefined;
	let inFreeText = false;
	let helpWords: HelpWords | undefined;

	for (const word of settled) {
		if (inFreeText) continue;
		if (pendingFlag !== undefined) {
			if (word.startsWith("-")) return null;
			flags[pendingFlag.key] = word;
			pendingFlag = undefined;
			continue;
		}
		if (word === "--help") return null;
		if (node.takesPathArgument === true) {
			const words = helpWords?.words ?? [];
			helpWords = { words: [...words, word] };
			continue;
		}
		const children = node.children ?? [];
		if (children.length > 0 && node.positionals === undefined && node.flags === undefined) {
			const child = children.find(item => item.name === word);
			if (child === undefined) return null;
			node = child;
			flags = {};
			position = 0;
			pendingFlag = undefined;
			continue;
		}
		if (word.startsWith("-")) {
			const flag = node.flags?.find(item => item.name === word);
			if (flag === undefined || flags[flag.key] !== undefined) return null;
			if (flag.valueName !== undefined) pendingFlag = flag;
			else flags[flag.key] = true;
			continue;
		}
		const positional = node.positionals?.[position];
		if (positional === undefined) return null;
		if (positional.kind === "text") {
			inFreeText = true;
			position += 1;
			continue;
		}
		if (positional.kind === "enum") {
			if (positional.values === undefined || !positional.values.some(item => item.value === word)) {
				return null;
			}
			position += 1;
			continue;
		}
		if (positional.kind === "token") {
			position += 1;
			continue;
		}
		return null;
	}
	if (inFreeText) return null;
	if (node.takesPathArgument === true) {
		if (current.startsWith("-")) return null;
		return helpCompletions(root, helpWords?.words ?? [], current, context);
	}
	if (pendingFlag !== undefined) {
		const provider = providerCompletions(pendingFlag.valueCompletion, context);
		if (provider === null) return null;
		const matches = provider.filter(candidate => matchesPrefix(candidate.token, current));
		if (matches.length === 0) return null;
		return matches.map(candidate =>
			completionItem(
				candidate.label,
				[...settled, candidate.token],
				pendingFlag?.valueTrailingSpace ?? candidate.continuation,
				candidate.description,
			),
		);
	}
	const children = node.children ?? [];
	if (children.length > 0 && node.positionals === undefined && node.flags === undefined) {
		const matches = children.filter(child => matchesPrefix(child.name, current));
		if (matches.length === 0) return null;
		return matches.map(child =>
			completionItem(
				child.name,
				[...settled, child.name],
				requiresMoreInput(child),
				nodeDescription(child, context),
			),
		);
	}
	const results: CommandCompletion[] = [];
	const usedFlags = flags;
	for (const flag of node.flags ?? []) {
		if (usedFlags[flag.key] !== undefined) continue;
		if (!matchesPrefix(flag.name, current)) continue;
		const availability = flag.availability?.(context);
		const description = availability === undefined ? flag.description : `${flag.description} ${availability}`;
		results.push(
			completionItem(
				flag.name,
				[...settled, flag.name],
				flag.valueName !== undefined,
				description,
			),
		);
	}
	const positional = node.positionals?.[position];
	if (positional !== undefined && usedFlags[positional.key] === undefined) {
		if (positional.kind === "text") return null;
		if (positional.kind === "enum") {
			for (const value of positional.values ?? []) {
				if (!matchesPrefix(value.value, current)) continue;
				const availability = value.availability?.(context);
				const description =
					availability === undefined ? value.description : `${value.description} ${availability}`;
				results.push(
					completionItem(
						value.value,
						[...settled, value.value],
						value.trailingSpace ?? positional.trailingSpace ?? false,
						description,
					),
				);
			}
		} else if (positional.completion !== undefined && positional.completion !== "none") {
			const provider = providerCompletions(positional.completion, context);
			if (provider !== null) {
				for (const candidate of provider) {
					if (!matchesPrefix(candidate.token, current)) continue;
					results.push(
						completionItem(
							candidate.label,
							[...settled, candidate.token],
							positional.trailingSpace ?? candidate.continuation,
							candidate.description,
						),
					);
				}
			}
		}
	}
	if (results.length === 0) return null;
	return results;
}

const MODE_ON_NOTE = (context: CompletionContext): string | undefined =>
	context.state.mode ? undefined : "Requires Ariadne mode on.";

const ON_NOTE = (context: CompletionContext): string | undefined =>
	context.state.mode ? "Ariadne mode is already active (MODE_ALREADY_ACTIVE)." : undefined;

const STEER_NOTE = (context: CompletionContext): string | undefined => {
	const notes: string[] = [];
	if (!context.state.mode) notes.push("Requires Ariadne mode on.");
	if (context.state.autonomy === "observer") {
		notes.push("Observer Autonomy cannot Steer Workers (OBSERVER_BLOCKED).");
	}
	return notes.length === 0 ? undefined : notes.join(" ");
};

const CANCEL_NOTE = (context: CompletionContext): string | undefined => {
	const notes: string[] = [];
	if (!context.state.mode) notes.push("Requires Ariadne mode on.");
	if (context.state.autonomy === "observer") {
		notes.push("Observer Autonomy cannot cancel live Branches (OBSERVER_BLOCKED).");
	}
	return notes.length === 0 ? undefined : notes.join(" ");
};

const EXPORT_NOTE = (context: CompletionContext): string | undefined =>
	context.state.campaignId === "" ? "Requires an active Campaign." : undefined;

function exportModeCampaignNote(context: CompletionContext): string | undefined {
	const modeMissing = !context.state.mode;
	const campaignMissing = context.state.campaignId === "";
	if (modeMissing && campaignMissing) return "Requires Ariadne mode on and an active Campaign.";
	if (modeMissing) return "Requires Ariadne mode on.";
	if (campaignMissing) return "Requires an active Campaign.";
	return undefined;
}

function exportSealNote(context: CompletionContext): string | undefined {
	const campaignMissing = context.state.campaignId === "";
	const receiptMissing = context.state.lastReceipt === undefined;
	if (campaignMissing && receiptMissing) {
		return "Requires an active Campaign and a Seal receipt (NO_SEAL_RECEIPT).";
	}
	if (campaignMissing) return "Requires an active Campaign.";
	if (receiptMissing) return "Requires a Seal receipt (NO_SEAL_RECEIPT).";
	return undefined;
}

const BAD_USAGE_DOC: CommandErrorDoc = {
	code: "BAD_USAGE",
	description: "Malformed invocation, unknown flag, invalid value, missing argument, or extra argument.",
};

const ON_HELP: CommandHelpDetails = {
	description:
		"Enter Ariadne mode. A non-blank directive is sent to the Director after the mode event and the on-mode prompt. When Ariadne mode is already active, no directive is sent.",
	arguments: [
		"[directive] — optional raw text sent to the Director; surrounding whitespace is trimmed and inner spacing is preserved. Whitespace-only text is treated as absent.",
	],
	flags: [],
	preconditions: [
		"Ariadne mode is off; while active this reports MODE_ALREADY_ACTIVE at warning level.",
		"Vibe is inactive; active Vibe refuses entry with VIBE_ACTIVE at warning level.",
		"Autonomy seeds from the recorded Campaign or configuration; observer without a Contract falls back to autopilot with a warning.",
	],
	effects: [
		"Ledger: appends a mode event with mode=true when entry succeeds; no event when refused.",
		"Prompt: posts the visible on-mode Director prompt.",
		"Message: sends a non-blank directive to the Director as a user message after entry.",
	],
	errors: [
		{ code: "MODE_ALREADY_ACTIVE", description: "Ariadne mode is already active; no directive or Ledger event." },
		{ code: "VIBE_ACTIVE", description: "Vibe is active; exit Vibe before entering Ariadne." },
		BAD_USAGE_DOC,
	],
	examples: ["/ariadne on", "/ariadne on Start the campaign.", "/ariadne on --help"],
};

const OFF_HELP: CommandHelpDetails = {
	description:
		"Leave Ariadne mode. Workers stay alive and Campaign tools remain listed but refuse calls until Ariadne is entered again. When Ariadne mode is already off, this is an info no-op.",
	arguments: [],
	flags: [],
	preconditions: ["None; works whether Ariadne mode is on or off."],
	effects: [
		"Ledger: appends a mode event with mode=false only when Ariadne mode was active; none when already off.",
		"Prompt: posts the visible off-mode message only when leaving an active mode.",
		"Workers stay alive; Patrol, reclaim, and UI timers stop while off.",
	],
	errors: [BAD_USAGE_DOC],
	examples: ["/ariadne off", "/ariadne off --help"],
};

const HELP_HELP: CommandHelpDetails = {
	description:
		"Show the help index with command summaries and the Autonomy, Policy, Notices, tools, Configuration, and Artifacts reference sections. With one or more path words, show the detailed help page for that command node.",
	arguments: [
		"[path...] — optional command path words, including nested subcommands such as config reset. Omit for the index.",
	],
	flags: [],
	preconditions: ["None; works whether Ariadne mode is on or off."],
	effects: ["Prints help text; writes no Ledger event and changes no Campaign or host state."],
	errors: [
		{ code: "UNKNOWN_COMMAND", description: "A path word does not resolve to a command node." },
		BAD_USAGE_DOC,
	],
	examples: ["/ariadne help", "/ariadne help on", "/ariadne help config reset", "/ariadne --help"],
};

const CONFIG_HELP_DETAIL: CommandHelpDetails = {
	description:
		"List every setting whose effective value differs from its built-in default, together with the winning layer (ARIADNE_CONFIG or plugin settings) and instructions for clearing a stored key.",
	arguments: [],
	flags: [],
	preconditions: ["None; works whether Ariadne mode is on or off."],
	effects: ["Prints the current configuration view; writes no Ledger event and changes no state."],
	errors: [BAD_USAGE_DOC],
	examples: ["/ariadne config", "/ariadne config --help"],
};

const CONFIG_RESET_HELP: CommandHelpDetails = {
	description:
		"Restore built-in defaults for the current session only. Stored plugin settings and ARIADNE_CONFIG are untouched and apply again on the next session.",
	arguments: [],
	flags: [],
	preconditions: ["None; works whether Ariadne mode is on or off."],
	effects: [
		"Configuration: replaces the effective session configuration with built-in defaults; preserves recorded Autonomy and running timers.",
		"Ledger: writes no event.",
		"Notification: warns that this reset is session-only and that stored plugin settings and ARIADNE_CONFIG remain unchanged.",
	],
	errors: [BAD_USAGE_DOC],
	examples: ["/ariadne config reset", "/ariadne config reset --help"],
};

const COMMAND_TREE: CommandNode = {
	name: "",
	path: [],
	usage: "/ariadne",
	summary: "Enter Ariadne mode or run a strict /ariadne subcommand.",
	action: "root",
	help: {
		description: "Root of the /ariadne command tree. Bare invocation enters Ariadne mode; every other invocation resolves a strict subcommand.",
		arguments: ["[subcommand...] — omit to enter Ariadne mode; otherwise resolve a command path."],
		flags: [],
		preconditions: ["None; bare invocation enters mode subject to Vibe and Autonomy rules."],
		effects: ["Bare invocation appends a mode event and posts the on-mode Director prompt; unknown input has no side effects."],
		errors: [
			{ code: "UNKNOWN_COMMAND", description: "The first word is not a valid subcommand." },
			BAD_USAGE_DOC,
		],
		examples: ["/ariadne", "/ariadne on Start the campaign.", "/ariadne help"],
	},
	children: [
		{
			name: "on",
			path: ["on"],
			usage: "/ariadne on [directive]",
			summary: "Enter Ariadne mode; an optional directive starts the Director.",
			action: "on",
			help: ON_HELP,
			positionals: [
				{
					key: "directive",
					label: "[directive]",
					kind: "text",
					required: false,
					description: "Optional raw text sent to the Director after entry.",
					completion: "none",
				},
			],
			completionNote: ON_NOTE,
		},
		{
			name: "off",
			path: ["off"],
			usage: "/ariadne off",
			summary: "Leave Ariadne mode; Workers stay alive and Campaign tools refuse calls.",
			action: "off",
			help: OFF_HELP,
		},
		{
			name: "help",
			path: ["help"],
			usage: "/ariadne help [path...]",
			summary: "Show the command index or detailed help for a command path.",
			action: "help",
			takesPathArgument: true,
			help: HELP_HELP,
			positionals: [
				{
					key: "path",
					label: "[path...]",
					kind: "path",
					required: false,
					description: "Command path words.",
					completion: "none",
				},
			],
		},
		{
			name: "config",
			path: ["config"],
			usage: "/ariadne config",
			summary: "Show settings that differ from built-in defaults with the winning layer.",
			action: "config",
			help: CONFIG_HELP_DETAIL,
			children: [
				{
					name: "reset",
					path: ["config", "reset"],
					usage: "/ariadne config reset",
					summary: "Restore built-in defaults for this session only; stored settings and ARIADNE_CONFIG are untouched.",
					action: "config reset",
					help: CONFIG_RESET_HELP,
				},
			],
		},
		{
			name: "board",
			path: ["board"],
			usage: "/ariadne board [--overlay]",
			summary: "Render the Campaign digest; --overlay opens the read-only view when available.",
			action: "board",
			completionNote: MODE_ON_NOTE,
			flags: [
				{
					key: "overlay",
					name: "--overlay",
					description: "Open the read-only overlay view when available; falls back to a transcript message.",
					availability: MODE_ON_NOTE,
				},
			],
			help: {
				description:
					"Render the full Campaign digest: Contract, coverage, frontiers, Branches, and facts. With --overlay, open the read-only overlay view when the host supports it and otherwise post the digest as a transcript message. A positional overlay argument is rejected with BAD_USAGE; use --overlay.",
				arguments: [],
				flags: [
					"--overlay — open the read-only overlay view when available; fall back to a transcript message.",
				],
				preconditions: [
					"Requires Ariadne mode on; otherwise reports MODE_NOT_ACTIVE at warning level.",
					"Works without a Contract; an empty Campaign renders its empty state.",
				],
				effects: [
					"Reads Campaign state and posts an ariadne.board message, or opens the overlay when --overlay is supported.",
					"--overlay is read-only: it writes no board snapshot and reclaims no stale claims.",
					"Without --overlay, writes the optional board snapshot (boardSnapshot) and reclaims stale claims when enabled; writes no regular Ledger event, and none at all when refused.",
					"Execution failures report at error level; usage and state refusals at warning level.",
				],
				errors: [
					{ code: "MODE_NOT_ACTIVE", description: "Ariadne mode is off; run /ariadne to activate it." },
					BAD_USAGE_DOC,
				],
				examples: ["/ariadne board", "/ariadne board --overlay", "/ariadne board --help"],
			},
		},
		{
			name: "retro",
			path: ["retro"],
			usage: "/ariadne retro",
			summary: "Render Attempts by Coverage key with angle, model, outcome, and review.",
			action: "retro",
			completionNote: MODE_ON_NOTE,
			help: {
				description:
					"Render Attempts grouped by Coverage key with Branch angle, model or tier, outcome, evidence, review, and candidate ranking.",
				arguments: [],
				flags: [],
				preconditions: ["Requires Ariadne mode on; otherwise reports MODE_NOT_ACTIVE at warning level."],
				effects: [
					"Reads Campaign state and posts an ariadne.retro message; writes no Ledger event or artifact.",
					"Execution failures report at error level; usage and state refusals at warning level.",
				],
				errors: [
					{ code: "MODE_NOT_ACTIVE", description: "Ariadne mode is off; run /ariadne to activate it." },
					BAD_USAGE_DOC,
				],
				examples: ["/ariadne retro", "/ariadne retro --help"],
			},
		},
		{
			name: "export",
			path: ["export"],
			usage: "/ariadne export <board|retro|seal>",
			summary: "Write Markdown and JSON under the Campaign's exports directory; seal needs a receipt.",
			action: "export",
			completionNote: EXPORT_NOTE,
			positionals: [
				{
					key: "source",
					label: "<board|retro|seal>",
					kind: "enum",
					required: true,
					description: "Export source.",
					values: [
						{
							value: "board",
							description: "Export the full Campaign board as Markdown and JSON to exports/board.{md,json}.",
							availability: exportModeCampaignNote,
						},
						{
							value: "retro",
							description: "Export the retro report as Markdown and JSON to exports/retro.{md,json}.",
							availability: exportModeCampaignNote,
						},
						{
							value: "seal",
							description: "Export the existing Seal report and receipt as Markdown and JSON; allowed while Ariadne mode is off.",
							availability: exportSealNote,
						},
					],
				},
			],
			help: {
				description:
					"Write Markdown and JSON under the Campaign's exports directory using the existing formats. board writes the full Campaign digest, retro writes Attempts by Coverage key, and seal writes the existing Seal report and receipt without running another Seal. board and retro require Ariadne mode on; seal works while Ariadne mode is off when a Campaign and Seal receipt exist.",
				arguments: ["<board|retro|seal> — export source: board, retro, or seal."],
				flags: [],
				preconditions: [
					"Requires an active Campaign; otherwise reports NO_CAMPAIGN at warning level.",
					"board and retro require Ariadne mode on; otherwise reports MODE_NOT_ACTIVE at warning level.",
					"seal requires an existing Seal receipt; otherwise reports NO_SEAL_RECEIPT at warning level, and is allowed while Ariadne mode is off.",
				],
				effects: [
					"Artifacts: writes exports/board.{md,json}, exports/retro.{md,json}, or exports/seal.{md,json} under the Campaign directory.",
					"seal.md is the existing report text; seal.json adds the receipt and report path. Ledger: writes no event.",
					"Read/write failures report error level; usage and state refusals report warning level and write nothing.",
				],
				errors: [
					{ code: "NO_CAMPAIGN", description: "No active Campaign; export requires one." },
					{ code: "NO_SEAL_RECEIPT", description: "seal export requires an existing Seal receipt." },
					{ code: "MODE_NOT_ACTIVE", description: "board and retro export require Ariadne mode on." },
					{ code: "EXPORT_READ_FAILED", description: "The Seal report could not be read; reports at error level and writes nothing." },
					{ code: "EXPORT_WRITE_FAILED", description: "An export file could not be written; reports at error level." },
					BAD_USAGE_DOC,
				],
				examples: [
					"/ariadne export board",
					"/ariadne export retro",
					"/ariadne export seal",
					"/ariadne export --help",
				],
			},
		},
		{
			name: "hint",
			path: ["hint"],
			usage: "/ariadne hint <text>",
			summary: "Append durable Chair guidance as a Hint carried into every later Worker brief.",
			action: "hint",
			completionNote: MODE_ON_NOTE,
			positionals: [
				{
					key: "text",
					label: "<text>",
					kind: "text",
					required: true,
					description: "Non-blank Hint text.",
					completion: "none",
				},
			],
			help: {
				description:
					"Append durable Chair guidance as a Hint authored by the Chair. Every later Worker brief carries all Hints; a Hint is advisory only and is never an Attempt or evidence. Blank or whitespace-only text is rejected with BAD_USAGE.",
				arguments: [
					"<text> — non-blank Hint text; surrounding whitespace is trimmed and inner spacing is preserved.",
				],
				flags: [],
				preconditions: [
					"Requires Ariadne mode on; otherwise reports MODE_NOT_ACTIVE at warning level.",
					"Text must be non-blank; otherwise reports BAD_USAGE at warning level.",
				],
				effects: [
					"Ledger: appends a hint event authored by the human Chair; no event is written on refusal.",
					"Briefs: every later Worker brief carries the Hint.",
					"Notification: reports success at info level.",
				],
				errors: [
					{ code: "MODE_NOT_ACTIVE", description: "Ariadne mode is off; run /ariadne to activate it." },
					BAD_USAGE_DOC,
				],
				examples: ["/ariadne hint Prefer the existing parser.", "/ariadne hint --help"],
			},
		},
		{
			name: "steer",
			path: ["steer"],
			usage: "/ariadne steer <branch> <text>",
			summary: "Send a Steer to a live Branch's Worker and record it only after delivery.",
			action: "steer",
			formerNames: ["tell"],
			completionNote: STEER_NOTE,
			positionals: [
				{
					key: "branch",
					label: "<branch>",
					kind: "token",
					required: true,
					description: "Live Branch id, case-insensitive.",
					completion: "branches",
					trailingSpace: true,
				},
				{
					key: "text",
					label: "<text>",
					kind: "text",
					required: true,
					description: "Steer text sent to the Worker.",
					completion: "none",
				},
			],
			help: {
				description:
					"Send a Steer (Chair text) directly to the live Worker bound to one Branch. The Steer is recorded in the Ledger only after delivery succeeds; a different scope or angle is a new Intent or Correction, not a Steer.",
				arguments: [
					"<branch> — live Branch id, matched case-insensitively.",
					"<text> — non-blank Steer text sent to the Branch's Worker; surrounding whitespace is trimmed and inner spacing is preserved.",
				],
				flags: [],
				preconditions: [
					"Requires Ariadne mode on; otherwise reports MODE_NOT_ACTIVE at warning level.",
					"Requires non-observer Autonomy; observer reports OBSERVER_BLOCKED at warning level.",
					"The Branch must exist (UNKNOWN_BRANCH) and be live (TERMINAL_BRANCH).",
					"Text must be non-blank; otherwise reports BAD_USAGE at warning level.",
					"The live Branch must have a bound Worker; otherwise reports NO_WORKER at warning level.",
				],
				effects: [
					"Message: sends the Steer text to the Branch's Worker.",
					"Ledger: appends a steer event authored by the human Chair only after delivery succeeds; refusals and delivery failures write no event.",
					"Notification: success at info level; delivery failure reports STEER_FAILED at error level.",
				],
				errors: [
					{ code: "MODE_NOT_ACTIVE", description: "Ariadne mode is off; run /ariadne to activate it." },
					{ code: "OBSERVER_BLOCKED", description: "Observer Autonomy cannot Steer Workers." },
					{ code: "UNKNOWN_BRANCH", description: "No Branch matches the requested id." },
					{ code: "TERMINAL_BRANCH", description: "The Branch is not live and cannot be steered." },
					{ code: "NO_WORKER", description: "The live Branch has no bound Worker." },
					{ code: "STEER_FAILED", description: "Delivery to the Worker failed; reports at error level and writes no Steer event." },
					BAD_USAGE_DOC,
				],
				examples: ["/ariadne steer b1 Check the parser.", "/ariadne steer --help"],
			},
		},
		{
			name: "cancel",
			path: ["cancel"],
			usage: "/ariadne cancel",
			summary: "Cancel every live Branch, continuing past per-Branch failures.",
			action: "cancel",
			formerNames: ["stop"],
			completionNote: CANCEL_NOTE,
			help: {
				description:
					"Cancel every live Branch through the existing cancel path with the Chair reason. Each live Branch becomes canceled with a recorded Attempt; per-Branch failures are reported at error level and remaining live Branches continue. With zero live Branches this is an info no-op that writes no Ledger event.",
				arguments: [],
				flags: [],
				preconditions: [
					"Requires Ariadne mode on; otherwise reports MODE_NOT_ACTIVE at warning level.",
					"Requires non-observer Autonomy; observer reports OBSERVER_BLOCKED at warning level.",
				],
				effects: [
					"Cancels every live Branch: stops its bound Worker, appends a cancel event with a canceled Attempt, and resolves its Intent.",
					"Continues after a per-Branch cancel failure; each failure is reported at error level.",
					"Ledger: no event is written when there are zero live Branches.",
					"Notification: reports the final count as Canceled N live Branch(es). at info level; zero is Canceled 0 live Branch(es).",
				],
				errors: [
					{ code: "MODE_NOT_ACTIVE", description: "Ariadne mode is off; run /ariadne to activate it." },
					{ code: "OBSERVER_BLOCKED", description: "Observer Autonomy cannot cancel live Branches." },
					{ code: "CANCEL_FAILED", description: "A per-Branch cancel failed; reported at error level while remaining live Branches continue." },
					{ code: "TERMINAL_BRANCH", description: "A per-Branch cancel found the Branch no longer live; reported at error level while remaining live Branches continue." },
					BAD_USAGE_DOC,
				],
				examples: ["/ariadne cancel", "/ariadne cancel --help"],
			},
		},
		{
			name: "seal",
			path: ["seal"],
			usage: "/ariadne seal [note]",
			summary: "Run the Seal and post the report; the optional Chair note is journaled.",
			action: "seal",
			formerNames: ["done"],
			completionNote: MODE_ON_NOTE,
			positionals: [
				{
					key: "note",
					label: "[note]",
					kind: "text",
					required: false,
					description: "Optional Chair note journaled before the Seal.",
					completion: "none",
				},
			],
			help: {
				description:
					"Journal an optional non-blank Chair note, run the Seal through the existing Seal evaluation and artifacts, and post the report to the transcript. A blank or whitespace-only note is ignored. Sealing without a Contract is allowed and yields the Seal's normal verdict, including incomplete.",
				arguments: [
					"[note] — optional Chair note; surrounding whitespace is trimmed and inner spacing is preserved; whitespace-only text is ignored.",
				],
				flags: [],
				preconditions: [
					"Requires Ariadne mode on; otherwise reports MODE_NOT_ACTIVE at warning level.",
					"A Contract is not required; a Campaign without one seals with the Seal's normal incomplete verdict.",
				],
				effects: [
					"Ledger: a non-blank note appends a note event authored by the Chair (kind chair) before the Seal runs; a blank note appends nothing.",
					"Seal: runs the Seal, writes the report artifact under <artifactRoot>/<campaign-id>/report-<timestamp>.md, records the receipt when sealReport is enabled, and posts the report as an ariadne.seal message.",
					"Seal execution failures report at error level with no report message; usage and mode refusals report warning level and write nothing.",
				],
				errors: [
					{ code: "MODE_NOT_ACTIVE", description: "Ariadne mode is off; run /ariadne to activate it." },
					{ code: "TOOL_ERROR", description: "Seal execution failed; reported at error level with no report message." },
					BAD_USAGE_DOC,
				],
				examples: [
					"/ariadne seal",
					"/ariadne seal Chair accepts the proof.",
					"/ariadne seal --help",
				],
			},
		},
		{
			name: "new",
			path: ["new"],
			usage: "/ariadne new [--template <name>]",
			summary: "Start a new session and enter Ariadne, optionally from a Contract template.",
			action: "new",
			flags: [
				{
					key: "template",
					name: "--template",
					description:
						"Load a Contract template by single-token name from the configured templates directory before creating the session.",
					valueName: "<name>",
					valueCompletion: "templates",
					valueTrailingSpace: true,
				},
			],
			help: {
				description:
					"Request confirmation for a new omp session, reset the Campaign and model-reuse state, enter Ariadne mode, and optionally create a Contract from a template loaded before the session changes. Declining the confirmation leaves the current session and Campaign untouched.",
				arguments: [],
				flags: [
					"--template <name> — load one Contract template by single-token name from <artifactRoot>/templates/<name>.json before creating the session; read/parse failure reports at error level and changes nothing.",
				],
				preconditions: [
					"None; works whether Ariadne mode is on or off and always asks the host to confirm the new session.",
					"--template accepts only the long flag followed by a single token; missing values, multi-token names, duplicate flags, unknown flags, and extra arguments report BAD_USAGE.",
					"The template is loaded and validated before the session changes; missing or invalid templates report an execution error at error level without changing the session.",
				],
				effects: [
					"Declining the host new-session confirmation warns and leaves the session, Campaign, mode, and model-reuse state unchanged.",
					"On confirmation, resets the Campaign Ledger and model-reuse state and enters Ariadne mode (appending a mode event and posting the on-mode Director prompt).",
					"A loaded template is applied through the existing contract path; Contract application failure reports at error level.",
					"Without --template the fresh Campaign starts with no Contract.",
				],
				errors: [
					{ code: "BAD_USAGE", description: "Missing or multi-token template name, duplicate template flag, unknown flag, or extra argument." },
					{ code: "TEMPLATE_NAME_INVALID", description: "Template name is not a single valid token; reported at error level without changing the session." },
					{ code: "TEMPLATE_MISSING", description: "Template file was not found; reported at error level without changing the session." },
					{ code: "TEMPLATE_READ_FAILED", description: "Template file could not be read; reported at error level without changing the session." },
					{ code: "TEMPLATE_JSON_INVALID", description: "Template file is not valid JSON; reported at error level without changing the session." },
					{ code: "TEMPLATE_SHAPE_INVALID", description: "Template is not a JSON object; reported at error level without changing the session." },
					{ code: "TEMPLATE_KEY_INVALID", description: "Template or budget has an unknown key; reported at error level without changing the session." },
					{ code: "TEMPLATE_COVERS_INVALID", description: "Template covers are not a valid array of coverage keys; reported at error level without changing the session." },
					{ code: "TEMPLATE_CONSTRAINTS_INVALID", description: "Template constraints are not an array; reported at error level without changing the session." },
					{ code: "TEMPLATE_BUDGET_INVALID", description: "Template budget is not a valid object; reported at error level without changing the session." },
					{ code: "DIRECTOR_ONLY", description: "Contract application is Director-only; reported at error level." },
					BAD_USAGE_DOC,
				],
				examples: [
					"/ariadne new",
					"/ariadne new --template full-plan",
					"/ariadne new --help",
				],
			},
		},
		{
			name: "autonomy",
			path: ["autonomy"],
			usage: "/ariadne autonomy <chair|autopilot|observer> [directive]",
			summary: "Set the Autonomy preset, entering Ariadne with it when off.",
			action: "autonomy",
			positionals: [
				{
					key: "value",
					label: "<chair|autopilot|observer>",
					kind: "enum",
					required: true,
					description: "Autonomy preset.",
					values: [
						{
							value: "chair",
							description: "Confirm the Contract and every revision; a denial blocks. Active participation.",
						},
						{
							value: "autopilot",
							description: "Auto-confirm the Contract and every revision; the ledger journals each skipped confirmation. Active participation. This is the default.",
						},
						{
							value: "observer",
							description:
								"Reports only; a mid-Campaign switch needs an existing Contract. Allowed: report, verify, hint, board, retro, seal. Refused: contract, add_intents, open_branch_for_intent, open_branch, open_wave, attach, adopt, cancel, correct, resume, record_decision; Steer and cancel of live Branches are also refused.",
							availability: context =>
								context.state.contract === undefined
									? "Requires an existing Contract (OBSERVER_NEEDS_CONTRACT)."
									: undefined,
						},
					],
					completion: "none",
				},
				{
					key: "directive",
					label: "[directive]",
					kind: "text",
					required: false,
					description: "Optional raw directive sent after switching or entering.",
					completion: "none",
				},
			],
			help: {
				description:
					"Set the Autonomy preset. While Ariadne mode is active this appends a mode event with the chosen Autonomy; while off it enters Ariadne mode with that Autonomy after the Vibe check and observer fallback rules. A non-blank directive is sent to the Director after the switch or entry; a whitespace-only directive is treated as absent.",
				arguments: [
					"<chair|autopilot|observer> — Autonomy preset: chair confirms the Contract and every revision, autopilot auto-confirms and journals each skipped confirmation, observer reports only.",
					"[directive] — optional raw directive sent after switching or entering; surrounding whitespace is trimmed, inner spacing is preserved, and whitespace-only text is absent.",
				],
				flags: [],
				preconditions: [
					"Works whether Ariadne mode is on or off; while off the command enters Ariadne mode with the chosen Autonomy.",
					"observer requires an existing Contract; otherwise reports OBSERVER_NEEDS_CONTRACT at warning level with no Ledger event or directive.",
					"Entering from off obeys the active-Vibe refusal (VIBE_ACTIVE at warning level) and the observer-without-Contract autopilot fallback.",
					"The preset value must be exactly chair, autopilot, or observer; missing or invalid values report BAD_USAGE at warning level.",
				],
				effects: [
					"Ledger: appends a mode event with mode=true and the chosen Autonomy both when entering and when switching while active.",
					"When entering from off, posts the on-mode Director prompt before sending any directive.",
					"Message: sends a non-blank directive to the Director as a user message after the mode event and, when entering, after the on-mode prompt.",
					"Invalid values, missing arguments, and refused switches write no Ledger event and send no message.",
				],
				errors: [
					{ code: "OBSERVER_NEEDS_CONTRACT", description: "observer needs an existing Contract; set one under chair or autopilot first." },
					{ code: "VIBE_ACTIVE", description: "While entering from off, active Vibe refuses entry; exit Vibe first." },
					BAD_USAGE_DOC,
				],
				examples: [
					"/ariadne autonomy chair",
					"/ariadne autonomy observer",
					"/ariadne autonomy autopilot Start the campaign.",
					"/ariadne autonomy --help",
				],
			},
		},
	],
};

export const COMMAND_SPEC: CommandNode = COMMAND_TREE;

export function registrationDescription(root: CommandNode): string {
	return `${root.summary} Run /ariadne help for commands, tools, settings, and artifacts.`;
}

export function renderCommandHelp(node: CommandNode): string {
	const sections: string[] = [`Usage: ${node.usage}`, "", node.help.description];
	const appendList = (title: string, lines: readonly string[], empty = "None."): void => {
		sections.push("", title);
		if (lines.length === 0) sections.push(`  ${empty}`);
		else for (const line of lines) sections.push(`  ${line}`);
	};
	appendList("Arguments", node.help.arguments);
	const flags = ["--help — Show this help page.", ...node.help.flags];
	appendList("Flags", flags);
	appendList("Preconditions", node.help.preconditions);
	appendList("Effects", node.help.effects);
	appendList(
		"Error codes",
		node.help.errors.map(error => `${error.code} — ${error.description}`),
	);
	appendList("Examples", node.help.examples);
	return sections.join("\n");
}

export function helpIndexNodes(root: CommandNode): readonly CommandNode[] {
	return [root, ...descendantNodes(root)];
}

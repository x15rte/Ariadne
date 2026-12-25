export type Autonomy = "chair" | "autopilot" | "observer";
export type Tier = "fast" | "good";

export interface AuthorizationPromptOptions {
	authorization?: boolean;
	authorizationStatement?: string;
}

export interface AriadneConfig {
	autonomy: Autonomy;
	/** Inject the authorized-campaign block into Director and Worker prompts. */
	authorization: boolean;
	/** Replaces only the premise paragraph of the authorization block. */
	authorizationStatement?: string;
	minAttempts?: number;
	maxAttemptsPerKey?: number;
	maxBranches?: number;
	maxActiveBranches?: number;
	maxWallClockMs?: number;
	maxCandidateIntents?: number;
	staleAfterMs?: number;
	autoReclaim: boolean;
	boardCompactTokens: number;
	retroRecentAttempts: number;
	evidenceMaxBytes?: number;
	evidenceTtlMs?: number;
	rehashEvidence: boolean;
	briefMaxTokens?: number;
	artifactRoot: string;
	sealReport: boolean;
	boardSnapshot: boolean;
	compactionDigest: boolean;
	lessons: boolean;
	lessonsMaxBlocks: number;
	lessonsMaxBytes: number;
	defaultTier?: Tier;
	/** Named host worker-isolation preset for task dispatch; not a sandbox. */
	isolationPreset?: string;
	/** Director tool policy mode for the main session. */
	directorToolMode: DirectorToolMode;
	/** Tool names refused to the main Director in block mode; tools stay visible. */
	directorBlockedTools: string[];
	/** Tool names allowed for the main Director in allow mode; other calls are refused. */
	directorAllowedTools?: string[];
	maxParallelPerKey: number;
	patrolIntervalMs: number;
	crosscheckWindowMs?: number;
	effortMs?: number;
	checkpointEveryMs?: number;
}

export type DirectorToolMode = "block" | "allow";

export const DEFAULT_DIRECTOR_BLOCKED_TOOLS: readonly string[] = [
	"bash",
	"eval",
	"debug",
	"edit",
	"write",
	"ast_edit",
	"security_scan",
];

export const DEFAULT_CONFIG: AriadneConfig = {
	autonomy: "autopilot",
	authorization: true,
	autoReclaim: false,
	boardCompactTokens: 0,
	retroRecentAttempts: 0,
	rehashEvidence: true,
	artifactRoot: ".omp/ariadne",
	sealReport: true,
	boardSnapshot: false,
	compactionDigest: true,
	lessons: false,
	lessonsMaxBlocks: 50,
	lessonsMaxBytes: 65536,
	directorToolMode: "block",
	directorBlockedTools: [...DEFAULT_DIRECTOR_BLOCKED_TOOLS],
	maxParallelPerKey: 0,
	patrolIntervalMs: 600000,
};

const POSITIVE_INT_FIELDS = [
	"minAttempts",
	"maxAttemptsPerKey",
	"maxBranches",
	"maxActiveBranches",
	"maxWallClockMs",
	"maxCandidateIntents",
	"staleAfterMs",
	"boardCompactTokens",
	"retroRecentAttempts",
	"evidenceMaxBytes",
	"evidenceTtlMs",
	"briefMaxTokens",
	"crosscheckWindowMs",
	"effortMs",
	"checkpointEveryMs",
] as const;

const STRICT_POSITIVE_INT_FIELDS = ["lessonsMaxBlocks", "lessonsMaxBytes"] as const;

export type ConfigWarning = (message: string) => void;

const BOOLEAN_FIELDS = [
	"authorization",
	"sealReport",
	"boardSnapshot",
	"compactionDigest",
	"lessons",
	"rehashEvidence",
	"autoReclaim",
] as const;

function warnInvalid(warn: ConfigWarning, key: string, fallback: string): void {
	warn(`Ariadne: ignoring invalid ${key} setting; ${fallback}.`);
}

function sanitizeToolNameList(value: unknown): string[] | undefined {
	if (!Array.isArray(value)) return undefined;
	if (!value.every(item => typeof item === "string")) return undefined;
	const names: string[] = [];
	const seen = new Set<string>();
	for (const item of value) {
		const name = item.trim();
		if (name === "" || seen.has(name)) continue;
		seen.add(name);
		names.push(name);
	}
	return names;
}

export function sanitizeConfig(raw: unknown, warn: ConfigWarning): Partial<AriadneConfig> {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		warn("Ariadne: configuration is not an object; using defaults.");
		return {};
	}
	const input = raw as Record<string, unknown>;
	const result: Partial<AriadneConfig> = {};
	const present = (key: string): boolean => input[key] !== undefined;
	if (present("autonomy")) {
		const autonomy = input["autonomy"];
		if (autonomy === "chair" || autonomy === "autopilot" || autonomy === "observer") {
			result.autonomy = autonomy;
		} else {
			warnInvalid(warn, "autonomy", `using ${DEFAULT_CONFIG.autonomy}`);
		}
	}
	if (present("defaultTier")) {
		const defaultTier = input["defaultTier"];
		if (defaultTier === "fast" || defaultTier === "good") {
			result.defaultTier = defaultTier;
		} else if (defaultTier !== "unset") {
			warnInvalid(warn, "defaultTier", "leaving the default tier unset");
		}
	}
	for (const field of POSITIVE_INT_FIELDS) {
		if (!present(field)) continue;
		const value = input[field];
		if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
			warnInvalid(warn, field, `using ${String(DEFAULT_CONFIG[field])}`);
			continue;
		}
		if (value === 0) continue;
		result[field] = value;
	}
	for (const field of STRICT_POSITIVE_INT_FIELDS) {
		if (!present(field)) continue;
		const value = input[field];
		if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
			warnInvalid(warn, field, `using ${String(DEFAULT_CONFIG[field])}`);
			continue;
		}
		result[field] = value;
	}
	if (present("maxParallelPerKey")) {
		const maxParallelPerKey = input["maxParallelPerKey"];
		if (typeof maxParallelPerKey === "number" && Number.isInteger(maxParallelPerKey) && maxParallelPerKey >= 0) {
			result.maxParallelPerKey = maxParallelPerKey;
		} else {
			warnInvalid(warn, "maxParallelPerKey", `using ${String(DEFAULT_CONFIG.maxParallelPerKey)}`);
		}
	}
	if (present("patrolIntervalMs")) {
		const patrolIntervalMs = input["patrolIntervalMs"];
		if (typeof patrolIntervalMs === "number" && Number.isInteger(patrolIntervalMs) && patrolIntervalMs >= 0) {
			if (patrolIntervalMs === 0) result.patrolIntervalMs = 0;
			else if (patrolIntervalMs >= 60000) result.patrolIntervalMs = patrolIntervalMs;
			else warnInvalid(warn, "patrolIntervalMs", `using ${String(DEFAULT_CONFIG.patrolIntervalMs)}`);
		} else {
			warnInvalid(warn, "patrolIntervalMs", `using ${String(DEFAULT_CONFIG.patrolIntervalMs)}`);
		}
	}
	if (present("artifactRoot")) {
		const artifactRoot = input["artifactRoot"];
		if (typeof artifactRoot === "string" && artifactRoot.trim() !== "") result.artifactRoot = artifactRoot;
		else warnInvalid(warn, "artifactRoot", `using ${DEFAULT_CONFIG.artifactRoot}`);
	}
	if (present("directorToolMode")) {
		const value = input["directorToolMode"];
		if (value === "block" || value === "allow") result.directorToolMode = value;
		else warnInvalid(warn, "directorToolMode", `using ${DEFAULT_CONFIG.directorToolMode}`);
	}
	if (present("directorBlockedTools")) {
		const names = sanitizeToolNameList(input["directorBlockedTools"]);
		if (names === undefined) {
			warnInvalid(warn, "directorBlockedTools", "using the default list");
		} else {
			result.directorBlockedTools = names;
		}
	}
	if (present("directorAllowedTools")) {
		const names = sanitizeToolNameList(input["directorAllowedTools"]);
		if (names === undefined) {
			warnInvalid(warn, "directorAllowedTools", "leaving the allowed list unset");
		} else {
			result.directorAllowedTools = names;
		}
	}
	if (present("isolationPreset")) {
		const isolationPreset = input["isolationPreset"];
		if (typeof isolationPreset === "string") {
			if (isolationPreset.trim() !== "") result.isolationPreset = isolationPreset.trim();
		} else {
			warnInvalid(warn, "isolationPreset", "leaving the isolation preset unset");
		}
	}
	for (const field of BOOLEAN_FIELDS) {
		if (!present(field)) continue;
		const value = input[field];
		if (typeof value === "boolean") result[field] = value;
		else warnInvalid(warn, field, `using ${String(DEFAULT_CONFIG[field])}`);
	}
	if (present("authorizationStatement")) {
		const value = input["authorizationStatement"];
		if (typeof value !== "string") {
			warnInvalid(warn, "authorizationStatement", "leaving the statement unset");
		} else {
			const statement = value.replace(/<\/?ariadne-authorization>/g, "").trim();
			if (statement !== "") result.authorizationStatement = statement;
		}
	}
	return result;
}

export type ConfigSource = "env" | "plugin" | "default";

/** Winning layer per key; an absent key means the built-in default. */
export type ConfigSources = Partial<Record<keyof AriadneConfig, ConfigSource>>;

export interface ResolvedConfiguration {
	config: AriadneConfig;
	sources: ConfigSources;
}

export function resolveConfig(partial: unknown, warn: ConfigWarning): AriadneConfig {
	return { ...DEFAULT_CONFIG, ...sanitizeConfig(partial, warn) };
}

export function resolveConfiguration(input: {
	plugin: Record<string, unknown>;
	env: Partial<AriadneConfig>;
	warn: ConfigWarning;
}): ResolvedConfiguration {
	const config = resolveConfig({ ...input.plugin, ...input.env }, input.warn);
	const envLayer = sanitizeConfig(input.env, () => {});
	const pluginLayer = sanitizeConfig(input.plugin, () => {});
	const sources: ConfigSources = {};
	for (const key of Object.keys(pluginLayer) as (keyof AriadneConfig)[]) sources[key] = "plugin";
	for (const key of Object.keys(envLayer) as (keyof AriadneConfig)[]) sources[key] = "env";
	return { config, sources };
}

export function authorizationPromptOptions(
	config: Pick<AriadneConfig, "authorization" | "authorizationStatement">,
): AuthorizationPromptOptions {
	return {
		authorization: config.authorization,
		...(config.authorizationStatement === undefined
			? {}
			: { authorizationStatement: config.authorizationStatement }),
	};
}

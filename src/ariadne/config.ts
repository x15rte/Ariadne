export type Autonomy = "chair" | "autopilot" | "observer";
export type Tier = "fast" | "good";

export interface AriadneConfig {
	autonomy: Autonomy;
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
	defaultTier?: Tier;
	/** Named host worker-isolation preset for task dispatch; not a sandbox. */
	isolationPreset?: string;
}

export const DEFAULT_CONFIG: AriadneConfig = {
	autonomy: "chair",
	autoReclaim: false,
	boardCompactTokens: 2000,
	retroRecentAttempts: 10,
	rehashEvidence: false,
	artifactRoot: ".omp/ariadne",
	sealReport: true,
	boardSnapshot: false,
	compactionDigest: true,
	lessons: false,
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
] as const;

export function sanitizeConfig(raw: unknown): Partial<AriadneConfig> {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
	const input = raw as Record<string, unknown>;
	const result: Partial<AriadneConfig> = {};
	if (input["autonomy"] === "chair" || input["autonomy"] === "autopilot" || input["autonomy"] === "observer") {
		result.autonomy = input["autonomy"];
	}
	if (input["defaultTier"] === "fast" || input["defaultTier"] === "good") {
		result.defaultTier = input["defaultTier"];
	}
	for (const field of POSITIVE_INT_FIELDS) {
		const value = input[field];
		if (typeof value === "number" && Number.isInteger(value) && value > 0) result[field] = value;
	}
	const artifactRoot = input["artifactRoot"];
	if (typeof artifactRoot === "string" && artifactRoot.trim() !== "") result.artifactRoot = artifactRoot;
	const isolationPreset = input["isolationPreset"];
	if (typeof isolationPreset === "string" && isolationPreset.trim() !== "") {
		result.isolationPreset = isolationPreset.trim();
	}
	if (typeof input["sealReport"] === "boolean") result.sealReport = input["sealReport"];
	if (typeof input["boardSnapshot"] === "boolean") result.boardSnapshot = input["boardSnapshot"];
	if (typeof input["compactionDigest"] === "boolean") result.compactionDigest = input["compactionDigest"];
	if (typeof input["lessons"] === "boolean") result.lessons = input["lessons"];
	if (typeof input["rehashEvidence"] === "boolean") result.rehashEvidence = input["rehashEvidence"];
	if (typeof input["autoReclaim"] === "boolean") result.autoReclaim = input["autoReclaim"];
	return result;
}

export function resolveConfig(partial: unknown = {}): AriadneConfig {
	return { ...DEFAULT_CONFIG, ...sanitizeConfig(partial) };
}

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
	boardCompactTokens: number;
	retroRecentAttempts: number;
	evidenceMaxBytes?: number;
	briefMaxTokens?: number;
	artifactRoot: string;
	sealReport: boolean;
	compactionDigest: boolean;
	defaultTier?: Tier;
}

export const DEFAULT_CONFIG: AriadneConfig = {
	autonomy: "chair",
	boardCompactTokens: 2000,
	retroRecentAttempts: 10,
	artifactRoot: ".omp/ariadne",
	sealReport: true,
	compactionDigest: true,
};

export function resolveConfig(partial: Partial<AriadneConfig> = {}): AriadneConfig {
	const config: AriadneConfig = { ...DEFAULT_CONFIG };
	for (const key of Object.keys(partial) as (keyof AriadneConfig)[]) {
		const value = partial[key];
		if (value !== undefined) {
			(config as Record<keyof AriadneConfig, unknown>)[key] = value;
		}
	}
	return config;
}

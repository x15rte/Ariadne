declare module "@oh-my-pi/pi-natives" {
	export enum Encoding {
		O200kBase = "O200kBase",
		Cl100kBase = "Cl100kBase",
		ClaudeV3 = "ClaudeV3",
		ClaudeV47 = "ClaudeV47",
		ClaudeV5 = "ClaudeV5",
		ClaudeV5Sonnet = "ClaudeV5Sonnet",
		Qwen3 = "Qwen3",
		DeepSeekV3 = "DeepSeekV3",
		KimiK2 = "KimiK2",
		Glm5 = "Glm5",
		Jev = "Jev",
	}

	export function countTokens(input: string | string[], encoding?: Encoding | null): number;
}

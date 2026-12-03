declare module "@oh-my-pi/pi-agent-core" {
	export class Tokenizer {
		constructor(model?: unknown, options?: unknown);
		countTokens(text: string | string[], mode?: "approximate" | "strict" | "upperbound"): number;
	}
}

declare module "@oh-my-pi/pi-coding-agent/extensibility/plugins" {
	export function getPluginSettings(pluginName: string, cwd: string): Promise<Record<string, unknown>>;
}

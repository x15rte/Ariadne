declare module "@oh-my-pi/pi-coding-agent/irc/messaging" {
	export interface MessagingAgentRef {
		id: string;
		kind: "main" | "sub" | "advisor";
		status: string;
		session: unknown;
	}

	export interface MessagingRegistry {
		get(id: string): MessagingAgentRef | undefined;
		listVisibleTo(id: string): MessagingAgentRef[];
	}

	export interface MessagingResult {
		content: { type: "text"; text: string }[];
		details?: unknown;
		isError?: boolean;
	}

	export function executeSend(
		deps: {
			registry: MessagingRegistry;
			senderId: string;
			sessionFileHint?: string | null;
		},
		params: { to: string; message: string; progress?: boolean; remote?: boolean },
	): Promise<MessagingResult>;
}

/**
 * Worker-authored free text enters the Director's context only inside this
 * block. The payload is JSON, and `<`, `>`, and `&` are unicode-escaped so a
 * value cannot forge a label, close the block, or start another tag.
 */
const ESCAPES: Record<string, string> = {
	"<": "\\u003c",
	">": "\\u003e",
	"&": "\\u0026",
	'"': "\\u0022",
};

export function renderUntrusted(label: string, value: unknown): string {
	const serialized = JSON.stringify(value);
	if (serialized === undefined) {
		throw new Error(`Untrusted value for ${label} is not JSON-serializable.`);
	}
	const safeLabel = label.replace(/[<>&"]/g, character => ESCAPES[character] ?? character);
	const payload = serialized.replace(/[<>&]/g, character => ESCAPES[character] ?? character);
	return `<ariadne-untrusted label="${safeLabel}">\n${payload}\n</ariadne-untrusted>`;
}

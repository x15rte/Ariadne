import { AriadneError } from "./ledger";

export function requiredText(value: unknown, field: string): string {
	if (typeof value !== "string" || value.trim() === "") {
		throw new AriadneError("INVALID_INPUT", `${field} must be non-empty.`);
	}
	return value.trim();
}

export function optionalText(value: unknown, field: string): string | undefined {
	if (value === undefined || value === null) return undefined;
	return requiredText(value, field);
}

import type { AriadneHost } from "./host";

export function artifactRootPath(artifactRoot: string, ...segments: string[]): string {
	const root = artifactRoot.trim().replace(/\\/g, "/").replace(/\/+$/, "");
	return [root, ...segments].filter(segment => segment !== "").join("/");
}

export function artifactDirectory(artifactRoot: string, campaignId: string, ...segments: string[]): string {
	return artifactRootPath(artifactRoot, campaignId, ...segments);
}

export async function writeArtifactAtomically(host: AriadneHost, path: string, content: string): Promise<void> {
	const temporary = `${path}.tmp-${host.newId()}`;
	await host.fs.write(temporary, content);
	try {
		await host.fs.rename(temporary, path);
	} catch (error) {
		await host.fs.remove(temporary).catch(() => undefined);
		throw error;
	}
}

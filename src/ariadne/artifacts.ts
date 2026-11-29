import type { AriadneHost } from "./host";

export async function writeArtifactAtomically(host: AriadneHost, path: string, content: string): Promise<void> {
	const temporary = `${path}.tmp-${host.newId()}`;
	await host.fs.write(temporary, content);
	await host.fs.rename(temporary, path);
}

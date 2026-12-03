import { createAriadne } from "./ariadne/app";
import { createOmpHost, type OmpExtensionApi } from "./ariadne/omp-host";

export default async function ariadne(pi: OmpExtensionApi): Promise<void> {
	pi.setLabel("Ariadne");
	await createAriadne(createOmpHost(pi));
}

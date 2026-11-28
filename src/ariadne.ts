import { createAriadne } from "./ariadne/app";
import { createOmpHost, type OmpExtensionApi } from "./ariadne/omp-host";

export default function ariadne(pi: OmpExtensionApi): void {
	createAriadne(createOmpHost(pi));
}

import type { WatchTarget } from "./model.ts";

// A configured GH_HOST, never a hostname chosen by a tool argument.
export function githubHost(host: string) {
	const name = host.trim().toLowerCase();
	if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d{1,5})?$/.test(name))
		throw new Error(
			"Invalid GitHub host. Supply a hostname without a scheme or path.",
		);
	return name;
}

export function ghRepository(target: WatchTarget) {
	const { host } = new URL(target.url);
	return host === "github.com" ? target.repo : host + "/" + target.repo;
}

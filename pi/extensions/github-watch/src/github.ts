import * as schema from "@earendil-works/pi-schema";
import { GitHubGateway as Gateway, type GhExecutor } from "./shared/github.js";
import { githubResponses } from "./shared/responses.js";

const responses = githubResponses(schema);
export class GitHubGateway extends Gateway {
	constructor(runner: GhExecutor, host?: string) {
		super(runner, responses, host);
	}
}
export { GitHubError } from "./shared/github.js";

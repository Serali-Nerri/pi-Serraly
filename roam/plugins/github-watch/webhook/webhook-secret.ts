import { createSecretKey } from "node:crypto";
import {
	closeSync,
	constants,
	fstatSync,
	openSync,
	readFileSync,
} from "node:fs";
import { isAbsolute } from "node:path";

// Read only in the server facet. Child processes may inherit the path, not
// the credential. As with the server itself, same-uid programs are trusted.
export function webhookSecret() {
	const path = process.env["HOWABOUA_GITHUB_WEBHOOK_SECRET_FILE"];
	if (!path || !isAbsolute(path) || !process.getuid || !constants.O_NOFOLLOW)
		return;
	try {
		const fd = openSync(
			path,
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
		);
		try {
			const info = fstatSync(fd);
			if (
				!info.isFile() ||
				info.uid !== process.getuid() ||
				info.mode & 0o077 ||
				info.size > 258
			)
				return;
			const value = readFileSync(fd, "latin1").replace(/\r?\n$/, "");
			if (/^[!-~]{32,256}$/.test(value))
				return createSecretKey(Buffer.from(value));
		} finally {
			closeSync(fd);
		}
	} catch {
		// Unreadable or unsafe configuration leaves only polling enabled.
		return;
	}
}

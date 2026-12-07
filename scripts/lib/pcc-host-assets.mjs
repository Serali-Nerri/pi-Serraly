import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Check the local pin table's schema, URLs and SHA-256 format without downloading.
// Online download integrity belongs to PCC's verify:code-mode-host-assets.
const { HOST_ASSETS, HOST_RELEASE, hostAssetUrl } = await import(
	pathToFileURL(resolve("scripts/code-mode/host-assets.mjs")).href
);
if (
	typeof HOST_RELEASE !== "string" ||
	!/^rust-v\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?$/.test(
		HOST_RELEASE,
	)
)
	throw new Error("Invalid pinned Code Mode host release tag");

const targets = {
	darwin: ["apple-darwin", "tar.gz"],
	linux: ["unknown-linux-musl", "tar.gz"],
	win32: ["pc-windows-msvc", "exe"],
};
const architectures = { arm64: "aarch64", x64: "x86_64" };
if (
	!HOST_ASSETS ||
	typeof HOST_ASSETS !== "object" ||
	Object.keys(HOST_ASSETS).length !== 6
)
	throw new Error("Expected six pinned Code Mode host assets");

for (const [platform, [target, extension]] of Object.entries(targets)) {
	for (const [arch, cpu] of Object.entries(architectures)) {
		const key = `${platform}-${arch}`;
		const asset = Object.hasOwn(HOST_ASSETS, key)
			? HOST_ASSETS[key]
			: undefined;
		const filename = `codex-code-mode-host-${cpu}-${target}.${extension}`;
		if (!Array.isArray(asset) || asset.length !== 2 || asset[0] !== filename)
			throw new Error(
				`Invalid Code Mode host asset for ${key}: expected ${filename}`,
			);
		if (typeof asset[1] !== "string" || !/^[0-9a-f]{64}$/.test(asset[1]))
			throw new Error(`Invalid pinned SHA-256 for ${key}`);
		if (
			hostAssetUrl(filename) !==
			`https://github.com/openai/codex/releases/download/${HOST_RELEASE}/${filename}`
		)
			throw new Error(`Invalid Code Mode host release URL for ${key}`);
	}
}
console.log(
	`Checked local Code Mode host-asset table schema, URLs, and SHA-256 format for ${HOST_RELEASE} (offline; no downloads verified).`,
);

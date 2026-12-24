export const platformByTarget = {
	"aarch64-apple-darwin": "darwin-arm64",
	"x86_64-apple-darwin": "darwin-x64",
	"aarch64-unknown-linux-gnu": "linux-arm64",
	"x86_64-unknown-linux-gnu": "linux-x64",
	"aarch64-pc-windows-msvc": "win32-arm64",
	"x86_64-pc-windows-msvc": "win32-x64",
};

export const bundledCodexToolBinaries = Object.values(platformByTarget).map(
	(platformArch) => {
		const suffix = platformArch.startsWith("win32-") ? ".exe" : "";
		return {
			platformArch,
			path: `src/tools/exec/bin/${platformArch}/exec_bridge${suffix}`,
		};
	},
);

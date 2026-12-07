import { applyPatchPlatforms } from "./build-apply-patch-binary.mjs";

const toolNames = {
	"apply-patch": "apply_patch",
	exec: "exec_bridge",
	"view-image": "view_image",
};

export const bundledCodexToolBinaries = Object.keys(
	applyPatchPlatforms,
).flatMap((platformArch) =>
	Object.entries(toolNames).map(([dir, name]) => {
		const suffix = platformArch.startsWith("win32-") ? ".exe" : "";
		const path = `src/tools/${dir}/bin/${platformArch}/${name}${suffix}`;
		return {
			platformArch,
			path,
			provenancePath:
				dir === "apply-patch" ? `${path}.provenance.json` : undefined,
		};
	}),
);

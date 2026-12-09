#!/usr/bin/env node
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	applyPatchPlatforms,
	applyPatchSource,
	sha256File,
} from "./build-apply-patch-binary.mjs";
import { bundledCodexToolBinaries } from "./bundled-codex-tool-binaries.mjs";

const missing = [];
const notExecutable = [];
const invalidProvenance = [];
const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const expectedApplyPatchSource = applyPatchSource(
	join(packageRoot, "src/tools"),
);
// The retained helpers predate thin LTO and removal of the exec-only
// pretty_assertions dependency. Accept their original inputs only against
// this exact successor digest; any further patch source change needs a rebuild.
const retainedApplyPatchInputsSha256 =
	expectedApplyPatchSource.inputsSha256 ===
	"f64cfb61fd66b3b98edfad9b99413fe0129b01fa9c7bdac3a98a640722fe606f"
		? "f2c61bbe22ca70a08acf2c5cc4d70d45804cdb3a87ced7478f7bca86f32ca31c"
		: undefined;

function checkApplyPatchProvenance(provenancePath, binaryPath, platformArch) {
	if (!existsSync(provenancePath)) {
		missing.push(provenancePath);
		return;
	}

	try {
		const provenance = JSON.parse(readFileSync(provenancePath, "utf8"));
		const mismatches = [];
		if (provenance?.schemaVersion !== 1)
			mismatches.push("schemaVersion must be 1");
		for (const field of ["repository", "revision"]) {
			if (provenance?.source?.[field] !== expectedApplyPatchSource[field])
				mismatches.push(`source.${field} does not match the bundled source`);
		}
		const sourceDigest = provenance?.source?.inputsSha256;
		if (
			sourceDigest !== expectedApplyPatchSource.inputsSha256 &&
			!(
				retainedApplyPatchInputsSha256 &&
				sourceDigest === retainedApplyPatchInputsSha256
			)
		)
			mismatches.push("source.inputsSha256 does not match the bundled source");
		if (provenance?.binary?.sha256 !== sha256File(binaryPath))
			mismatches.push("binary.sha256 does not match the bundled binary");
		if (provenance?.build?.target !== applyPatchPlatforms[platformArch])
			mismatches.push(
				`build.target must be ${applyPatchPlatforms[platformArch]}`,
			);
		if (
			typeof provenance?.build?.rustc !== "string" ||
			!provenance.build.rustc.startsWith("rustc ")
		)
			mismatches.push("build.rustc is missing");
		if (
			typeof provenance?.build?.cargo !== "string" ||
			!provenance.build.cargo.startsWith("cargo ")
		)
			mismatches.push("build.cargo is missing");
		for (const mismatch of mismatches)
			invalidProvenance.push(`${provenancePath}: ${mismatch}`);
	} catch (error) {
		invalidProvenance.push(
			`${provenancePath}: ${error instanceof Error ? error.message : String(error)}`,
		);
	}
}

for (const { platformArch, path, provenancePath } of bundledCodexToolBinaries) {
	const binaryPath = join(packageRoot, path);
	if (!existsSync(binaryPath)) {
		missing.push(binaryPath);
		continue;
	}
	if (
		process.platform !== "win32" &&
		!platformArch.startsWith("win32-") &&
		(statSync(binaryPath).mode & 0o111) === 0
	)
		notExecutable.push(binaryPath);
	if (provenancePath)
		checkApplyPatchProvenance(
			join(packageRoot, provenancePath),
			binaryPath,
			platformArch,
		);
}

if (
	missing.length > 0 ||
	notExecutable.length > 0 ||
	invalidProvenance.length > 0
) {
	console.error("Bundled Codex tool binaries are incomplete.");
	if (missing.length > 0) {
		console.error("Missing:");
		for (const path of missing) console.error(`  - ${path}`);
	}
	if (notExecutable.length > 0) {
		console.error("Not executable:");
		for (const path of notExecutable) console.error(`  - ${path}`);
	}
	if (invalidProvenance.length > 0) {
		console.error("Invalid apply_patch provenance:");
		for (const problem of invalidProvenance) console.error(`  - ${problem}`);
	}
	console.error(
		"Rebuild the affected native targets with the package's build scripts.",
	);
	process.exit(1);
}

console.log("All bundled Codex tool binaries are present.");

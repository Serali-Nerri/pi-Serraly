import { execFileSync } from "node:child_process";
import { globSync } from "node:fs";

// Explicit files bypass Git ignores without opening unrelated build outputs.
// Check the staged code with this host's tsconfig and installed dependencies.
const shared = globSync(["shared/**/*.{ts,tsx}", "src/shared/**/*.{ts,tsx}"]);
execFileSync("bun", ["run", "format:check", ...shared], { stdio: "inherit" });
execFileSync("oxlint", ["--type-aware", ".", ...shared], { stdio: "inherit" });

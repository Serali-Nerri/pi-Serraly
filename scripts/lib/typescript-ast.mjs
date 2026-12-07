import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { API } from "typescript/unstable/sync";

// TypeScript 7 exposes parsed SourceFiles through its native project API.
// Use only the requested files, without chasing their imports or loading libs.
export async function parseSources(files) {
	const directory = await mkdtemp(join(tmpdir(), "pi-serraly-ast-"));
	try {
		const config = join(directory, "tsconfig.json");
		await writeFile(
			config,
			JSON.stringify({
				files,
				compilerOptions: {
					allowJs: true,
					noResolve: true,
					noLib: true,
					types: [],
				},
			}),
		);
		const api = new API({ cwd: directory });
		try {
			const snapshot = api.updateSnapshot({ openProjects: [config] });
			try {
				const program = snapshot.getProject(config)?.program;
				return files.map((file) => {
					const source = program?.getSourceFile(file);
					if (!source)
						throw new Error(`Could not parse ${file} with TypeScript`);
					return source;
				});
			} finally {
				snapshot.dispose();
			}
		} finally {
			api.close();
		}
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

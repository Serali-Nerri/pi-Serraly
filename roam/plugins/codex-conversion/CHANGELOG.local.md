# Local changes (baseline in repository root `UPSTREAM.md`, [upstream history](./CHANGELOG.md))

- Publish as `@thelya/pi-roam-codex-conversion` while keeping the `howaboua.pcc` plugin ID and runtime contracts for interoperability.
- Better Skills now supplies the compact native `skills` section. Remove the obsolete `skills_guidance` rewrite so PCC does not direct the agent to make an empty call on every new context. Keep Roam’s native Steps, tool exposure and permission rules.
- Treat equivalent paths as edits. Use the execution machine’s native rename for a case change on the same regular file. Reject symlink aliases so writing through a link cannot delete its target.
- Refresh the project Notebook from disk and save only local changes so one chat cannot restore keys another deleted. Keep conversation storage separate so toggling the notebook neither loses local values nor copies them into the project.

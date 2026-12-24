# Roam plugins

- Keep plugin namespaces, registry keys, storage names and versioned contracts stable across npm scope changes. Do not install two sources with the same plugin name. Use the [released SDK](../AGENTS.md#pi-roam-references), not a Pi checkout.
- Keep server, worker and web roles separate. A conversation's files and commands belong on its execution machine. Follow the host's access checks and delivery acknowledgments; do not assume a submitted message was read or retry interrupted side effects.
- Check paired settings, registration, discovery and execution separately. The terminal and Roam share logic, not credentials or state. Edit the sources in [the staging map](../scripts/shared-sources.mjs), never generated plugin-local shared/ copies.
- Ship source with local imports, an exact SDK dev dependency and a matching peer. Keep package.json and plugin.json versions equal. Use the public plugin checker and validate the packed layout; for runtime probes use the official testing API with isolated stores and a faux provider.

# Local changes (baseline in repository root `UPSTREAM.md`, [upstream history](./CHANGELOG.md))

- **Notes interaction.** With window requests off, `defaultActive: false` keeps `new_context` inactive by default on new windows and branches. `/tree` can restore a branch point that recorded the tool declaration, but `newWindowRequests` still gates rollover requests from the tool. Context-window and reminder cards expand on a left-click anywhere on the card as well as by keyboard.
- **Notes storage.** Keep two-entry saved-session load reuse to bound memory.
- **Board receipts.** Deduplicate seen IDs across native and external receipts.
- **Board parameters.** Use the Core request parser’s return type, including empty help calls. This keeps the Pi adapter tied to the parsed Core contract rather than to the identity of a particular `pi-schema` installation.
- **Packaging.** Publish as `@thelya/pi-agent-comms` with the pinned upstream Core runtime. Use the workspace PCC public exports for cell integration and its built entry point with the published Codex Wire protocol for load-order tests. Keep upstream event names and duplicate-load keys so that another installation does not register a second owner.

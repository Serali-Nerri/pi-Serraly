# Local changelog

Local changes relative to upstream 0.0.5. [UPSTREAM.md](UPSTREAM.md) owns current provenance; [CHANGELOG.md](CHANGELOG.md) retains upstream release history.

- Skip malformed persisted assistant content, including null blocks and non-string text, so an invalid reply alone cannot make Suggestions ready.
- Declare the Node 22.19.0 floor required by the Pi 1.8 host.

## 0.0.5 sync

- Ignore Pi's new usage entries and non-model custom entries together so recording usage or completion timing cannot discard a draft. Keep Notes-window invalidation and the disabled-session fast path.

## Disabled-session overhead

- Skip conversation snapshots and prediction synchronization on settled events while suggestions are off. Keep cancellation, non-human-TUI cleanup and enabled-session context invalidation unchanged.

## Draft validity with completion metadata

- Ignore non-model custom entries when checking whether a pending draft is stale. Previously pi-ui's completion timing changed the raw session leaf during the debounce and prevented the suggestion request.
- Retain message/context-edit invalidation, lifecycle cancellation and Notes-window checks, including a window change during the debounce.

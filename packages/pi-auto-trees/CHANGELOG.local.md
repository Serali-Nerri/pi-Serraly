# Local changes

- Reject non-object config files with a path-bearing error and validate each summary setting independently so invalid values keep their defaults.

- Match the Pi host's Node 22.19.0 floor and pin the workspace's TypeScript and formatter versions for repeatable checks.

- Align standalone 0.1.19 with Pi 1.8.0 and optional PCC 5.2.0. With PCC's voice split, `/end` announcements work through an active `pi-live-voice` session; the existing EventBus emission is unchanged.

- Align the host and optional PCC dependency floors with the Pi 1.7.0 workspace and PCC 5.1.3; keep the standalone 0.1.19 command implementation.

- Use the standalone wording for `/prime`, `/end git` and voice announcements with or without PCC. PCC 5.1.2 removed its prompt-mode API; marker, navigation, summary model and voice event behavior are unchanged.

### Authoring or modifying a skill

**You own the skill's voice.**

1. Follow the [Agent Skills specification](https://agentskills.io/specification). Write `<name>/SKILL.md` with agent-facing instructions and relative references to any supporting files. For a new project skill, use `.pi/skills/`; for a user skill, use `$PI_CODING_AGENT_DIR/skills/` (normally `~/.pi/agent/skills/`).
2. Validate the skill: frontmatter has `name` and `description`, referenced files exist, cross-skill links resolve.
3. Test cases if structural. Skip if subjective.
4. Run **Opening a PR**.

When in doubt, delete. Keep only prose that changes a decision. Tell it to do the thing and skip the reason. Explain only when the rule is confusing without one. Match tone to scope. Point at structural sources (types, READMEs, config) per the **encode-lessons-in-structure** principle skill. Delegate to other skills by path. Don't restate. A workflow you keep hitting but isn't captured → propose a new skill.

**Reply:** summary of the skill, key design decisions, validation notes.

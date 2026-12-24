# Changelog

## [0.1.1]

**FIXES**

- Auto reasoning no longer breaks the prompt cache with Roam's OpenAI provider signed in with ChatGPT. That sign-in can't change effort in the middle of a chat, so the agent doesn't get the tool there.

## [0.1.0]

- **First release.** Gives every model Codex's way of working.

  - The agent works through short TypeScript cells that call its tools and keep their variables, so ten steps can be one.
  - PCC Notebook keeps scripts and values for a project in `.pi/notebook.ts`. You and the agent share them in every chat.
  - It edits with patches, runs background and interactive commands, and looks at images, audio and video.
  - It can think harder when a task turns out to be hard. Choose **Persistent** to have it keep going until the goal is done.
  - Short instructions, to leave more room for your work.

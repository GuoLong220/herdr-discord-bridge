# Changelog

## 1.0.0-beta.1

First public release.

- Agent state notifications to Discord through a webhook: needs you, error,
  done, working, idle, exited. Covers local, remote and sub-agents.
- Per-state and per-agent filters, optional message details, English and
  Traditional Chinese.
- Remote control through a Discord bot (off by default): option buttons and a
  reply box on notifications, allowlisted users only, checked against the
  agent's live state before acting, with an action log.

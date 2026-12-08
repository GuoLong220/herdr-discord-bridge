# Security

Discord Bridge lets people in a Discord channel act on coding agents running on
your machines. Read this before you turn remote control on.

## What it can do

- **Notifications only (webhook):** sends agent state changes to one Discord
  channel. Nothing comes back.
- **Remote control (bot, off by default):** a bot posts the same notifications
  with buttons. A click chooses an option the agent is showing, or sends it a
  line of text. That text is typed into the agent's terminal, so an authorized
  user can make the agent do anything the agent itself can do.

## How actions are checked

A notification gets controls only if, when it is posted, the agent is still in
the state the notification reports (same terminal, turn, state and herdr-core
status stamp). Any later change of that agent, sent or not, retires them.

Every click then goes through these checks, in order, before a key reaches a
terminal. The allowlist is read from your settings at the moment of the click.

1. The Discord user ID is on your allowlist. Anyone else gets a private
   "not allowed" reply and nothing happens.
2. The control belongs to this Herdr and came from the message it was sent on,
   and it hasn't been used or retired.
3. herdr-core reports the same terminal (creation time) and the same turn.
4. For an option: the agent is still blocked in the same wait (herdr-core's
   status stamp is unchanged), showing the same question and the same options,
   and the option exists. The keys are sent right after this check.
5. For a reply: the agent has stopped (done, idle or error). A reply is refused
   for a question, a working agent or a terminal back at its shell. Questions
   without options are answered on your computer. For an idle agent
   herdr-core checks the state again as it types.
6. One action at a time per agent.

If any check fails, the message says why and the agent is left alone.

## What it stores

`~/.config/herdr-app/data/discord-bridge/` (folder mode 700):

- `config.json`: your webhook URL and bot token. Both are secrets: anyone with
  the bot token can post as your bot and answer clicks.
- `state.json`: recent notifications and an action log (time, Discord user ID,
  control, agent, result). No tokens.

The bot uses no privileged intents and connects with intents 0, so it never
receives the messages in your server. Agent text sent to Discord is escaped so
it can't mention people or turn into links.

## Limits

- It only runs while the Herdr window is open. A click while Herdr is closed or
  asleep fails in Discord ("This interaction failed") and does nothing.
- Discord, and whoever controls the allowlisted accounts, sit in the trust path.
  Use two-factor authentication on those accounts.
- Herdr mods are trusted code, not sandboxed. Read the source before installing.
- A reply waits, up to a minute, for someone's unfinished draft in that
  terminal (herdr-core's rule, `draft_wait`). The checks above run before that
  wait. herdr-core re-checks the state as it types only for an idle agent: it
  can't be asked to check for "done" or "error". So if a person at the computer
  is typing in that same terminal and quits the agent within that minute, the
  text reaches the shell. A reply never answers a question (herdr-core refuses
  to type into one).
- An option's keys are sent right after its checks. A new question that
  appears in those milliseconds could receive them.
- The "same wait" check relies on herdr-core giving each wait a new status
  stamp, as observed with herdr-core 0.1.23. The turn, the question and the
  options are checked as well.
- Use one Herdr per bot token. Another Herdr on the same token ignores clicks
  on messages it didn't send, but both post notifications.
- On Windows, the folder permissions above are not set by the mod (untested).

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting on this repository
(Security → Report a vulnerability) rather than a public issue.

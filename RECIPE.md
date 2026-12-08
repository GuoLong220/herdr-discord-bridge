# Discord Bridge

Discord Bridge posts a Discord message whenever a Herdr agent changes state: it needs you, it hit an error, it finished, it started working, it went idle, or it exited. It covers every agent herdr-core reports, on this computer and on added machines, helpers included. With remote control on, a Discord bot posts the messages instead and adds buttons: the agent's own options on a question, and a **Reply…** box that types text into the agent's terminal. The person sees one settings dialog, opened from the command palette, and the messages in their channel.

![Discord Bridge](preview.png)

## What you see

The settings dialog is 560 px wide and 85% of the window tall, on the theme's `popover` color. From top to bottom:

- **Header**, 18 px padding. The title "Discord Bridge" is 15 px semibold. Under it, "Posts to your channel whenever an agent's status changes." is 12 px in `muted`. On the right, a 36×20 px switch with a 16 px knob turns everything on and off. A switch that is on fills with `accent` and its knob is `accent_foreground`. A switch that is off is `hover` with a `muted` knob.
- **Body**, which scrolls between the fixed header and footer. It has 18 px side padding and 18 px between groups. Each group has a 13 px semibold title, then a card with an 11 px radius, a 1 px `border` line, and a `surface` fill. Rows in a card are at least 48 px tall, with 16×10 px padding, a 13.5 px title, and a 12 px `muted` description at a 17 px line height. Rows are separated by 1 px `border` lines. Some groups end with a 12 px `muted` caption.
	- **Language**: one row with a segmented control of two buttons, "English" and "繁體中文". The chosen one fills with `solid`.
	- **Webhook**: before a URL is saved, a masked 32 px input with the placeholder `https://discord.com/api/webhooks/…` and a **Save** button. After a URL is saved, the row shows `Webhook …<last 6 digits of its id> ••••••` with **Send test** (primary), **Change**, and **Remove**. The caption gives the Discord path to make a webhook. A note in `done` (success) or `blocked` (failure) appears under the group after Save or Send test.
	- **Notifications**: **States to notify** with a summary ("All 6 states", "3 / 6: Needs you, Error, Done", or "All off"), a "Customize ▸" hint, and a master switch. Clicking the row unfolds one row per state, indented 32 px, each with its emoji, label, description, and switch. Clicking a state row lists the running agents, indented 56 px on the `background` color, each with its own switch, plus **Select all** and **Select none**. The last row is **Helper agents**.
	- **Remote control (Discord bot)**: the **Control agents from Discord** switch, three inputs (**Bot token**, masked; **Channel ID (notifications go here)**; **Discord user IDs allowed to act**), then a status note, **Invite bot** (shown once the bot's ID is known), and **Save and check** (primary). The caption gives the Developer Portal path and how to copy IDs.
	- **Privacy**: **Include what the agent said**, off by default.
- **Footer**, 12 px text above a 1 px `border` line, 20×12 px padding. It shows "Paste a webhook URL to start.", "Off. No messages will be sent.", "Watching N agents across all machines. Last sent: HH:MM:SS.", or "Last send failed: …" in `blocked`.

Buttons are 12×5 px padded with a 7 px radius and 13 px text. A primary button is `solid` with `solid_foreground` text. Others are `raised` with a `border` line.

A Discord message has a first line like `🟠 **Needs you** · Claude Code · my-project · my-machine`, posted as "Herdr". Under it is an embed:

- The embed color depends on the state: Needs you `#e8912d` 🟠, Error `#d9453b` 🔴, Done `#3fa45b` 🟢, Working `#4c8ee8` 🔵, Idle `#9aa0a6` ⚪, Exited `#5f6368` ⚫.
- The title is "<state> · <agent>". A helper shows as "<agent> (helper of <parent>)".
- The description has the terminal's title in bold, then the question (bot only) or the agent's latest message (with the privacy switch on), then a Discord timestamp in absolute and relative form.
- The inline fields are **Project**, **Machine**, **Tab** (when known), **Terminal** (the address in code font), and **Exit code** (Exited only).
- The footer is `herdr · <address> · <event id>`.

From the bot, a message also has buttons. On a question, there is one button per option, up to 20, in rows of 5. Options that start with no, deny, reject, cancel, or exit are red. Options that start with yes, allow, approve, continue, or proceed are green. Others are grey. On Done, Idle and Error there is one blue **Reply…** button instead.

## How it behaves

Every state, and what it sends:

- **Needs you** (`blocked`): waiting for an answer or approval. With the bot, 800 ms after the change it reads the agent's screen and turns a cursor list into option buttons. With no list, or if the agent has moved on since the change, it gets no buttons.
- **Error**: the agent reported an error. Gets **Reply…**.
- **Done**: finished a round of work. Gets **Reply…**.
- **Working**: started working. No buttons.
- **Idle**: waiting for input. Gets **Reply…**. Done followed by Idle means someone looked at the agent, so it is not sent.
- **Exited**: the terminal finished, the agent disappeared from a reachable machine, or it stopped reporting for 5 seconds. No buttons. A machine that goes offline does not make its agents exit.

Delivery:

- Each change is sent once. Its event id is `<address>@<ms>:<state>`, and the last 200 sent ids survive restarts.
- On the first look after Herdr starts, changes older than 10 minutes are recorded, not sent.
- HTTP 429 waits for `retry_after`. A 5xx response or a network error retries after 2, 5, and 15 seconds. A 401, 403, or 404 response gives up with a plain reason in the footer.
- Undelivered events are saved, so a reload doesn't drop them. The queue holds at most 100.
- If the bot can't post and a webhook is saved, the message goes out by webhook without buttons, and the footer says "Bot send failed, used the webhook instead: …".

Dialog actions:

- **Save** checks the webhook URL format. **Send test** posts "Herdr test message" with the details on.
- **Save and check** validates the IDs (17 to 20 digits), saves, then calls Discord. It reports `Saved. Bot “<name>” can see #<channel>.` or the reason the check failed. The token field clears after saving, and its label becomes "Bot token (set; leave blank to keep)".
- **Invite bot** opens `https://discord.com/oauth2/authorize?client_id=<bot id>&scope=bot&permissions=19456` (View Channel, Send Messages, and Embed Links) in the browser.
- Turning on **Control agents from Discord** before the three fields are filled shows "Fill in the bot token, channel ID and user ID first, then press “Save and check”."
- The remote note shows "Connecting…", "Connected: <bot>. Notifications now go through the bot, with buttons.", or "Wrong bot token. Remote control stopped."
- Escape cancels an open webhook edit. Otherwise it closes the dialog.
- Changing the language rebuilds the dialog and the Discord messages in English or Traditional Chinese.

Clicks from Discord:

- A user not on the allowlist gets a private "You aren't allowed to control these agents." reply.
- **Option button**: the bot acknowledges at once. It then checks the notification's record, that it is unused, that the terminal still exists with the same `created_ms` and `turn`, that the agent is still blocked with the same `status_ms`, and that the screen still shows the same question and options. It sends arrow keys and Enter, waits 1.5 seconds, and reads the state again. The message is edited to add `✅ @user Chose “<label>”. The agent continued (now: <state>).` and its buttons are removed. A failed check edits the message with ⚠️ and the reason, or replies privately if the buttons can still work.
- **Reply…**: opens a box titled "Reply to <address> · <terminal title>" (45 characters at most) with a field "Message for the agent" (1 to 2000 characters). After the same identity checks, and only if the agent is done, idle or error (`--if idle` for idle), the text goes to the terminal, and the reply shows `✅ Sent to <agent>:` with the text quoted. A blocked agent with options says "The agent is waiting for a choice. Use the buttons on the notification."
- One action runs at a time per agent. A second one gets "Still handling the previous action for this agent."
- Controls are attached only if the agent is still in the event's moment (`created_ms`, `turn`, state, `status_ms`). Any later event for that agent retires them. Clicks on messages this Herdr didn't send get no response.
- Every action is logged in `state.json` under `actions`: the last 100, with time, user ID, control, agent, and result.

## Built from

- **Layout**: none. It is a single mod, `mods/discord-bridge/`, with `mod.json` set to `{"place": "none", "title": "Discord Bridge", "overlay": {"kind": "dialog", "width": 560, "height": 0.85}}` and a `palette` entry that runs `mod.open {name: "discord-bridge"}`.
- **`main.js`**: one default-exported `View` with two roles chosen by `props().role`.
	- The settings dialog, with no role.
	- A watcher with `role: "watcher"`, in an invisible kept window: `openOverlay({kind: "window", key: "discord-bridge", keep: true, frame: "none", mod: "discord-bridge", props: {role: "watcher"}, at: {x: 0, y: 0}})`. Herdr re-renders it whenever `terminals()` changes. Its `render` diffs states and returns an empty `div()`. There is no polling.
- **`model.js`**: pure logic with no `herdr` import, so Node can test it. It has the config normalizer, the state diff, filters, the Discord payload, response handling, the prompt parser, the key sequence for an option, the pre-action checks (`verdict`), the buttons, and the reply box.
- **`discord.js`**: REST calls to `https://discord.com/api/v10` with `Authorization: Bot <token>`, and the Gateway session at `wss://gateway.discord.gg/?v=10&encoding=json` through `import { WebSocket } from "websocket"`. It identifies with intents 0, sends heartbeats, and handles `INTERACTION_CREATE`.
- **`remote.js`**: turns clicks into terminal input with `hc`.
- **`strings.js`**: every visible string in `en` and `zh-TW`, with `t(lang, key, vars)`.
- **`herdr` functions**: `props`, `theme`, `terminals`, `spaces`, `machines`, `openOverlay`, `closeOverlay`, `shared`, `setShared`, `exec`, `hc`, `appHome`, `checking`, and `window`.
- **Shared keys**: `discord-bridge.rev` (the config changed), `discord-bridge.status` (the last delivery), and `discord-bridge.remote` (the Gateway state).
- **Programs**: `hc get <address> --json` (identity, turn, and state), `hc read <address> --lines 0` (the screen), `hc keys --json -- <address> down… enter` (60 s timeout), `hc send --json [--if idle] -- <address> <text>` (150 s timeout, success only when `started` is true), `hostname`, `chmod 700`, and `open`, `xdg-open`, or `rundll32 url.dll,FileProtocolHandler` for the invite link.
- **Files**: `~/.config/herdr-app/data/discord-bridge/config.json` (webhook, token, channel, users, filters, language) and `state.json` (last state per agent, sent ids, pending events, open questions, the action log), through `fs/promises`.
- **Tests**: `mods/discord-bridge/test/*.test.mjs` with screen fixtures in `test/fixtures/`. `scripts/scan.mjs` fails on tokens, webhooks, emails, home paths, or real Discord IDs in the tree or history.
- **Art**: none. It uses state emojis only.

## Watch out

- Only one watcher may run per process. Keep it in a module variable and check `checking()`, so `herdr-app check` never starts one or touches the data folder.
- Herdr closes windows on a layout switch, and kept ones come back with their layout. The watcher runs only in the layout where it was turned on, until the dialog is opened in another layout.
- Two Herdr apps that watch the same machines with the same webhook both post.
- Claude Code stops reporting for a moment when it restarts after a trust prompt. Wait 5 seconds of quiet before calling an agent exited.
- The core's `status_ms` can keep a turn's start time from blocked through working. Stamp live changes with the time they were seen. Otherwise two changes in one turn can get the same event id, and the second is dropped as a duplicate.
- A screen line that starts with `>` is quoted output, not a menu. Only `❯`, `›`, and `▶` mark a cursor. A row of 20 or more `─`, `━`, or `═` characters ends the question text.
- `hc send` can wait up to a minute for the person's unfinished draft. The 30 s default `exec` timeout would report a false failure. Pass `--force` to answer a blocked free-text question.
- Discord expects an answer to a click within 3 seconds. Acknowledge first, then act, then edit the message. A click while Herdr is closed fails in Discord with "This interaction failed".
- Escape agent text before sending: Markdown characters, `<`, and `@` (a zero-width space after it). Send `allowed_mentions: {parse: []}` so nothing pings anyone.
- Discord allows 1000 identifies a day. Reset the reconnect backoff (2, 5, 15, 30, and 60 seconds) only after a session lasted a minute. On a close before READY, ask REST, and stop on 401.
- `InputState` placeholders are fixed when the state is made, so a language change rebuilds the inputs and keeps their values.
- `chmod` fails on Windows, which is ignored.
- Limits: 20 option buttons, 80 characters per button label, 1900 characters in the first line, 1500 in the question or message, and 2000 in a reply.
- Tested only on macOS (Apple Silicon) with Claude Code agents, on this computer and a remote machine. Windows, Linux, other agents' option menus, and the Error state are untested.

## Done when

- `herdr-app check ~/.config/herdr-app/mods/discord-bridge` passes, `cd mods/discord-bridge && node --test` passes, and `node scripts/scan.mjs` prints `scan: clean`.
- **Discord Bridge** in the command palette opens the dialog. The footer says "Paste a webhook URL to start."
- An invalid URL shows the webhook error. A valid one saves, and **Send test** puts "Herdr test message" in the channel.
- Starting an agent posts Working, and its finishing posts Done, in the right colors. Looking at the agent does not post Idle.
- Turning a state off, or muting one agent for a state, stops those posts. **Helper agents** off stops posts for helpers.
- After **Save and check**, **Invite bot**, and **Save and check** again, the note names the bot and the channel. Turning on **Control agents from Discord** shows "Connected: <bot>."
- A Claude Code permission prompt posts Needs you with its options as buttons. Pressing one picks it in the terminal and edits the message with the choice and the new state.
- **Reply…** on a Done message opens the box, and the text appears in the agent's terminal.
- After any later change of the agent, an option button on an older message says "This question was already answered." A user not on the allowlist gets the private denial.
- Switching **Language** to 繁體中文 changes the dialog and the next message.
- Closing a terminal posts Exited.

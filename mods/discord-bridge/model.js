// Pure logic: no "herdr" imports, so node can test it (test/model.test.mjs).
import { LANGUAGES, t } from "./strings.js";

// Every state an agent can report (OSC 7501 via herdr-core), plus "exited":
// the agent stopped reporting, its terminal finished, or it went away.
export const KINDS = {
  blocked: { emoji: "🟠", color: 0xe8912d },
  error: { emoji: "🔴", color: 0xd9453b },
  done: { emoji: "🟢", color: 0x3fa45b },
  working: { emoji: "🔵", color: 0x4c8ee8 },
  idle: { emoji: "⚪", color: 0x9aa0a6 },
  exited: { emoji: "⚫", color: 0x5f6368 },
};

export const kindLabel = (lang, kind) => (KINDS[kind] ? t(lang, `kind.${kind}`) : kind);

export const DEFAULT_CONFIG = {
  language: "en",
  enabled: true,
  webhook: "",
  kinds: { blocked: true, error: true, done: true, working: true, idle: true, exited: true },
  helpers: true,
  details: false,
  mute: {},
  remote: { enabled: false, token: "", channel: "", users: [] },
};

// A change older than this when first seen (Herdr or the mod was off) is recorded, not sent.
export const CATCH_UP_MS = 10 * 60 * 1000;

// An agent that stops reporting but keeps its terminal is "exited" only after this long:
// agents go quiet for a moment when they restart themselves (Claude Code after a trust prompt).
export const EXIT_GRACE_MS = 5000;

const WEBHOOK = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api(?:\/v\d+)?\/webhooks\/\d+\/[\w-]+\/?$/;

export function validWebhook(url) {
  return WEBHOOK.test(String(url ?? "").trim());
}

export function maskWebhook(url) {
  const m = /webhooks\/(\d+)\//.exec(url ?? "");
  return m ? `Webhook …${m[1].slice(-6)} ••••••` : "";
}

export function normalizeConfig(raw) {
  const c = raw && typeof raw === "object" ? raw : {};
  return {
    language: Object.hasOwn(LANGUAGES, c.language) ? c.language : "en",
    enabled: c.enabled !== false,
    webhook: typeof c.webhook === "string" && validWebhook(c.webhook) ? c.webhook : "",
    kinds: Object.fromEntries(Object.keys(KINDS).map((k) => [k, c.kinds?.[k] !== false])),
    helpers: c.helpers !== false,
    details: c.details === true,
    // Per state, the agents (terminal addresses) left out. New agents are always in.
    mute: Object.fromEntries(Object.keys(KINDS).map((k) => [k,
      Array.isArray(c.mute?.[k]) ? c.mute[k].filter((a) => typeof a === "string") : []])),
    remote: normalizeRemote(c.remote),
  };
}

// The state a terminal reports now, or null when it is not (or no longer) an agent.
function reported(t) {
  if (!t || t.state === "finished") return null;
  const s = typeof t.status === "string" ? t.status : t.report?.state;
  return s || null;
}

function machineOf(address) {
  const i = address.lastIndexOf("/");
  return i < 0 ? null : address.slice(0, i);
}

/**
 * Compares the last observed agent states with the terminals Herdr reports now.
 * prev: { [address]: { s: state, at: ms } } (agents only).
 * ctx: { now, first, catchUp, reachable(machine) }. `first`: no saved state yet, so only record.
 * `catchUp`: the first look after starting; a change then may have happened while nobody watched,
 * so one older than CATCH_UP_MS is only recorded. Live changes always count, stamped `now`:
 * the core's status_ms can lag a change (it kept a turn's start through blocked → working).
 * Returns the new map, one event per real change, and whether to look again soon.
 */
export function diff(prev, terminals, ctx) {
  const next = {};
  const events = [];
  const seen = new Set();
  let recheck = false; // someone went quiet: look again after EXIT_GRACE_MS
  for (const t of terminals) {
    if (!t?.address) continue;
    seen.add(t.address);
    const s = reported(t);
    const p = prev[t.address];
    if (!s) {
      if (!p) continue;
      if (t.state === "finished" || (p.quiet && ctx.now - p.quiet >= EXIT_GRACE_MS)) {
        events.push(event(t.address, p.s, "exited", ctx.now, t));
      } else {
        next[t.address] = { ...p, quiet: p.quiet ?? ctx.now };
        recheck = true;
      }
      continue;
    }
    const at = typeof t.status_ms === "number" ? t.status_ms : ctx.now;
    next[t.address] = { s, at };
    if (ctx.first || p?.s === s) continue;
    if (ctx.catchUp && ctx.now - at > CATCH_UP_MS) continue; // happened while Herdr (or this mod) was off
    if (p?.s === "done" && s === "idle") continue; // someone looked at it: nothing new happened
    events.push(event(t.address, p?.s ?? null, s, ctx.catchUp ? at : ctx.now, t));
  }
  for (const [address, p] of Object.entries(prev)) {
    if (seen.has(address)) continue;
    if (!ctx.reachable(machineOf(address))) { next[address] = p; continue; } // offline, not gone
    events.push(event(address, p.s, "exited", ctx.now, null));
  }
  return { next, events, recheck };
}

export function event(address, prev, kind, at, t) {
  const labels = t?.labels ?? {};
  return {
    id: `${address}@${at}:${kind}`,
    kind,
    prev,
    at,
    address,
    machine: machineOf(address),
    terminal: address.slice(address.lastIndexOf("/") + 1),
    parent: t?.parent ?? null,
    space: labels["herdr.space"] ?? null,
    tab: labels["herdr.tab"] ?? null,
    where: labels.where ?? null,
    cwd: t?.foreground?.cwd ?? t?.cwd ?? null,
    app: t?.report?.app ?? null,
    program: t?.program?.name ?? null,
    title: t?.title || null,
    message: t?.report?.msg ?? null,
    exit_code: t?.exit_code ?? null,
    created_ms: t?.created_ms ?? null,
    turn: t?.turn ?? null,
    status_ms: t?.status_ms ?? null,
  };
}

/** The live terminal is still in the moment the event recorded: same agent, turn, state and stamp. */
export const sameMoment = (e, term) => Boolean(term) && term.state !== "finished"
  && term.created_ms === e.created_ms && term.turn === e.turn && stateOf(term) === e.kind
  && typeof e.status_ms === "number" && term.status_ms === e.status_ms;

/** Whether the person asked for this event. */
export function wanted(e, cfg) {
  if (!cfg.kinds[e.kind]) return false;
  if (e.parent && !cfg.helpers) return false;
  if (cfg.mute[e.kind].includes(e.address)) return false;
  return true;
}

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
// Agent text is data: no markdown, links, headings or mentions in Discord.
export const plain = (s) => String(s).replace(/[*_`~|>\\[\]()#<]/g, "\\$&").replace(/@/g, "@\u200b")
  .replace(/\b([a-z][a-z\d+.-]*):\/\//gi, "$1\u200b://"); // no bare links either

// Error text can carry a request URL, and a webhook URL is its own secret: never store or show one.
export const redact = (s) => String(s).replace(/[a-z][a-z\d+.-]*:\/\/\S+/gi, "<url>");

/**
 * The webhook body for one event.
 * names: { project, tab, machine, agent } resolved by the caller from Herdr's live model.
 */
export function payload(e, names, cfg, question = null) {
  const lang = cfg.language;
  const k = KINDS[e.kind] ?? { emoji: "•", color: 0x9aa0a6 };
  const label = kindLabel(lang, e.kind);
  const where = names.machine ? `${names.project} · ${names.machine}` : names.project;
  const fields = [
    { name: t(lang, "field.project"), value: clip(plain(names.project || "—"), 1000), inline: true },
    { name: t(lang, "field.machine"), value: clip(plain(names.machine || "—"), 1000), inline: true },
  ];
  if (names.tab) fields.push({ name: t(lang, "field.tab"), value: clip(plain(names.tab), 1000), inline: true });
  fields.push({ name: t(lang, "field.terminal"), value: `\`${e.address}\``, inline: true });
  if (e.kind === "exited" && e.exit_code != null) fields.push({ name: t(lang, "field.exitCode"), value: String(e.exit_code), inline: true });
  const lines = [];
  if (e.title) lines.push(`**${clip(plain(e.title), 240)}**`);
  if (question) lines.push(clip(plain(question), 1500));
  else if (cfg.details && e.message) lines.push(clip(plain(e.message), 1500));
  const unix = Math.floor(e.at / 1000);
  lines.push(`<t:${unix}:T> · <t:${unix}:R>`);
  return {
    username: "Herdr",
    content: clip(`${k.emoji} **${label}** · ${plain(names.agent)} · ${plain(where || e.address)}`, 1900),
    embeds: [{
      color: k.color,
      title: clip(`${label} · ${plain(names.agent)}`, 250),
      description: lines.join("\n"),
      fields,
      timestamp: new Date(e.at).toISOString(),
      footer: { text: `herdr · ${e.address} · ${e.id}` },
    }],
    allowed_mentions: { parse: [] },
  };
}

/** How to treat a webhook response: ok, retry after ms, or give up with a reason. */
export function outcome(status, body, lang = "en") {
  if (status >= 200 && status < 300) return { ok: true };
  if (status === 429) {
    const s = Number(body?.retry_after);
    return { retry: Math.min(Math.max(Number.isFinite(s) ? s * 1000 : 2000, 250), 60000) };
  }
  if (status >= 500) return { retry: 5000 };
  if (status === 401) return { fail: t(lang, "outcome.401") };
  if (status === 403) return { fail: t(lang, "outcome.403") };
  if (status === 404) return { fail: t(lang, "outcome.404") };
  return { fail: body?.message ? t(lang, "outcome.otherMsg", { status, message: body.message }) : t(lang, "outcome.other", { status }) };
}

// ---------------------------------------------------------------- remote control (Phase 2)

const SNOWFLAKE = /^\d{17,20}$/;
const LOOPBACK = /^(https?|wss?):\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/;

function normalizeRemote(r) {
  const o = r && typeof r === "object" ? r : {};
  const users = (Array.isArray(o.users) ? o.users : String(o.users ?? "").split(/[\s,]+/))
    .map((u) => String(u).trim()).filter((u) => SNOWFLAKE.test(u));
  const out = {
    enabled: o.enabled === true,
    token: typeof o.token === "string" ? o.token.trim() : "",
    channel: SNOWFLAKE.test(String(o.channel ?? "").trim()) ? String(o.channel).trim() : "",
    users: [...new Set(users)],
  };
  // Test hooks, set by hand in config.json: a stand-in for Discord on this computer only,
  // so a config edit can't send the bot token anywhere else.
  if (typeof o.api === "string" && LOOPBACK.test(o.api)) out.api = o.api;
  if (typeof o.gateway === "string" && LOOPBACK.test(o.gateway)) out.gateway = o.gateway;
  return out;
}

export const isSnowflake = (s) => SNOWFLAKE.test(String(s ?? "").trim());

/** Remote control can run: on, with a token, a channel and someone allowed to act. */
export function remoteReady(cfg) {
  const r = cfg.remote;
  return cfg.enabled && r.enabled && Boolean(r.token) && Boolean(r.channel) && r.users.length > 0;
}

// States whose message gets controls: blocked asks something, the others can take a reply.
export const ANSWERABLE = new Set(["blocked", "done", "idle", "error"]);

const MARK = /^(\s*)([❯›▶])(\s+)(?=\S)/; // not ">": quoted output isn't a menu
const RULE = /^[\s─━═]{20,}$/; // a box edge: the question can't be above it
const SPACER = /^[\s╌┄┈\-·]*$/;

/**
 * The choice an agent's screen is asking for: a list with a cursor (❯ Yes / No),
 * numbered or not, as Claude Code, Codex and most TUIs draw them. Null if there is none.
 * { question, options: ["1. Yes", ...], cursor }
 */
export function parsePrompt(screen) {
  const lines = String(screen ?? "").split(/\r?\n/).map((l) => l.replace(/\s+$/, ""));
  let c = -1;
  for (let i = lines.length - 1; i >= 0; i--) if (MARK.test(lines[i])) { c = i; break; }
  if (c < 0) return null;
  const [, lead, mark, gap] = MARK.exec(lines[c]);
  const col = lead.length + mark.length + gap.length;
  const kind = (l) => {
    if (!l.trim()) return "blank";
    const head = l.slice(0, col);
    if (head.trim() && !(head.trim() === mark && head.indexOf(mark) === lead.length)) return "other";
    if (l.length <= col) return "other";
    return l[col] === " " ? "more" : "option";
  };
  let top = c;
  while (top > 0 && ["option", "more"].includes(kind(lines[top - 1]))) top--;
  while (kind(lines[top]) === "more") top++;
  let end = c;
  while (end + 1 < lines.length && ["option", "more"].includes(kind(lines[end + 1]))) end++;
  const options = [];
  let cursor = 0;
  for (let i = top; i <= end; i++) {
    const text = lines[i].slice(col).trim();
    if (kind(lines[i]) === "more") options[options.length - 1] += ` ${text}`;
    else { if (i === c) cursor = options.length; options.push(text); }
  }
  if (options.length < 2) return null;
  const above = [];
  for (let i = top - 1; i >= 0 && above.length < 8; i--) {
    if (RULE.test(lines[i])) break;
    if (SPACER.test(lines[i])) continue;
    above.unshift(lines[i].trim());
  }
  return { question: above.join("\n"), options, cursor };
}

/** Keys that move a list's cursor from one option to another and choose it. */
export function keysFor(cursor, target) {
  const d = target - cursor;
  return [...Array(Math.abs(d)).fill(d > 0 ? "down" : "up"), "enter"];
}

/** A terminal's reported state word, from `hc get --json` (status may be an object). */
export const stateOf = (t) => (typeof t?.status === "string" ? t.status : t?.status?.state) ?? null;

/**
 * Whether an action from Discord may still be applied to the agent as it is now.
 * ask: what the notification offered. t: the terminal from the core now (null: gone).
 * prompt: parsePrompt of its screen now. action: { type: "option", index } | { type: "reply" }.
 * Returns { ok: true } or { ok: false, error, final } (final: the message's controls are dead).
 */
export function verdict(ask, term, prompt, action, lang = "en") {
  const no = (key, final = true, vars) => ({ ok: false, error: t(lang, key, vars), final });
  if (!ask) return no("v.missing");
  if (ask.used) return no("v.used");
  if (!term || term.state === "finished") return no("v.finished");
  if (ask.created_ms == null || ask.turn == null) return no("v.unconfirmed");
  if (term.created_ms !== ask.created_ms) return no("v.replaced");
  const s = stateOf(term);
  if (term.turn !== ask.turn) return no("v.stale");
  if (action.type === "option") {
    if (!ask.options) return no("v.noOptions");
    if (s !== "blocked") return no("v.notWaiting", true, { state: KINDS[s] ? kindLabel(lang, s) : t(lang, "state.unknown") });
    if (!sameWait(ask, term)) return no("v.changed");
    if (!prompt || prompt.options.join("\n") !== ask.options.join("\n") || (prompt.question || null) !== ask.question) {
      return no("v.changed");
    }
    if (!Number.isInteger(action.index) || action.index < 0 || action.index >= ask.options.length) return no("v.badOption");
    return { ok: true };
  }
  // A reply is a new message to an agent that has stopped: never typing into a question or a shell.
  if (ask.kind === "blocked") return no("v.useComputer");
  if (s === "blocked") return no(prompt ? "v.useButtons" : "v.otherQuestion", false);
  if (!s) return no("v.finished");
  if (!REPLYABLE.has(s)) return no("v.notWaiting", true, { state: KINDS[s] ? kindLabel(lang, s) : t(lang, "state.unknown") });
  return { ok: true };
}

const REPLYABLE = new Set(["done", "idle", "error"]);

// The core stamps status_ms each time an agent starts waiting, so the same value means the same
// wait: a later question, even one worded the same, has a new stamp. Unknown counts as different.
const sameWait = (ask, term) => typeof ask.status_ms === "number" && term.status_ms === ask.status_ms;

/** custom_id of a Discord control, and back. */
export const controlId = (action, key, index) => (index == null ? `hd:${action}:${key}` : `hd:${action}:${key}:${index}`);
export function readControl(id) {
  const m = /^hd:([orm]):([a-z0-9]{4,24})(?::(\d{1,2}))?$/.exec(String(id ?? ""));
  return m ? { action: m[1], key: m[2], index: m[3] == null ? null : Number(m[3]) } : null;
}

function style(label) {
  const l = label.replace(/^\d+[.)]\s*/, "");
  if (/^(no|deny|reject|cancel|exit|拒絕|取消)\b/i.test(l)) return 4; // danger
  if (/^(yes|allow|approve|continue|proceed|核准|同意)\b/i.test(l)) return 3; // success
  return 2;
}

/** Buttons for a notification: the agent's options, or a reply button. */
export function components(ask, lang = "en") {
  const rows = [];
  const opts = (ask.options ?? []).slice(0, 20);
  for (let i = 0; i < opts.length; i += 5) {
    rows.push({ type: 1, components: opts.slice(i, i + 5).map((label, j) => ({
      type: 2, style: style(label), label: clip(label, 80), custom_id: controlId("o", ask.key, i + j),
    })) });
  }
  if (!ask.options && ask.kind !== "blocked") rows.push({ type: 1, components: [{ type: 2, style: 1, label: t(lang, "control.reply"), custom_id: controlId("r", ask.key) }] });
  return rows;
}

/** The text box a reply button opens. */
export function replyModal(ask, agent, lang = "en") {
  return {
    custom_id: controlId("m", ask.key),
    title: clip(t(lang, "modal.title", { agent }), 45), // agent: "t27 · task title", so the box says who gets it
    components: [{ type: 1, components: [{
      type: 4, custom_id: "text", style: 2, label: t(lang, "modal.label"), min_length: 1, max_length: 2000, required: true,
    }] }],
  };
}

/** The text typed into a reply modal (legacy action rows, or label components). */
export function modalText(data) {
  for (const row of data?.components ?? []) {
    for (const c of [...(row.components ?? []), row.component].filter(Boolean)) if (c.custom_id === "text") return String(c.value ?? "");
  }
  return "";
}

// Discord Bridge: Discord notifications for agent status changes, and control of agents from Discord.
// One mod, two roles: the settings dialog (palette: "Discord Bridge"), and a
// watcher in an invisible kept window that re-renders whenever Herdr's terminals change.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import {
  props, theme, terminals, spaces, machines, openOverlay, closeOverlay,
  shared, setShared, exec, appHome, checking, window as hostWindow,
} from "herdr";
import * as fs from "fs/promises";
import {
  KINDS, kindLabel, normalizeConfig, validWebhook, maskWebhook, diff, wanted, payload, outcome, event, remoteReady, isSnowflake, EXIT_GRACE_MS, redact } from "./model.js";
import { Remote } from "./remote.js";
import { rest, checkBot } from "./discord.js";
import { LANGUAGES, t as text } from "./strings.js";

const NAME = "discord-bridge";
const REV = `${NAME}.rev`; // bumped when the config file changes
const STATUS = `${NAME}.status`; // the watcher's last delivery, for the dialog
const REMOTE = `${NAME}.remote`; // the bot's Gateway connection, for the dialog
const SENT_KEEP = 200; // Discord message ids kept for replies (Phase 2)
const QUEUE_MAX = 100;

const dir = () => `${appHome()}/data/${NAME}`;
const CONFIG = () => `${dir()}/config.json`;
const STATE = () => `${dir()}/state.json`;

// The live watcher in this process, so the dialog doesn't restart a running one.
let watcher = null;

async function readJson(path) {
  try { return JSON.parse(await fs.readFile(path, "utf8")); } catch { return null; }
}

// The webhook URL is a credential: its folder is private to this user.
let madePrivate = false;
async function writePrivate(path, value) {
  if (!madePrivate) {
    await fs.mkdir(dir(), { recursive: true });
    await exec("chmod", ["700", dir()]).catch(() => {}); // Windows: the profile folder is already per-user
    madePrivate = true;
  }
  await fs.writeFile(path, JSON.stringify(value, null, 2));
}

async function post(url, body, lang) {
  try {
    const r = await fetch(`${url}${url.includes("?") ? "&" : "?"}wait=true`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    let json = null;
    try { json = JSON.parse(await r.text()); } catch {}
    return { ...outcome(r.status, json, lang), message: json };
  } catch (err) {
    return { retry: 5000, network: redact(err?.message ?? err) };
  }
}

const clock = (ms) => { const d = new Date(ms); return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":"); };
const sleep = (cx, ms) => new Promise((resolve) => cx.timer.after(ms, () => resolve()));

// Where notifications go: the bot when remote control is on (it can add buttons), else the webhook.
const viaBot = (cfg) => remoteReady(cfg);
const canNotify = (cfg) => cfg.enabled && (viaBot(cfg) || Boolean(cfg.webhook));

function startWatcher() {
  if (watcher) return;
  openOverlay({ kind: "window", key: NAME, keep: true, frame: "none", mod: NAME, props: { role: "watcher" }, at: { x: 0, y: 0 } });
}

function stopWatcher() {
  watcher?.stop();
}

// Names people know for an event, from Herdr's live model, falling back to the core's labels.
function names(e, host, lang) {
  const spaceId = e.space && (e.machine ? `${e.machine}/${e.space}` : e.space);
  const tabId = e.tab && (e.machine ? `${e.machine}/${e.tab}` : e.tab);
  const space = spaceId ? spaces().find((s) => s.id === spaceId) : null;
  const tab = space?.tabs.find((t) => t.id === tabId);
  const [wSpace, wTab] = (e.where ?? "").split(" / ");
  const folder = e.cwd?.split(/[\\/]/).filter(Boolean).pop();
  const agent = e.program ?? e.app ?? "Agent";
  return {
    agent: e.parent ? text(lang, "agent.helper", { agent, parent: e.parent }) : agent,
    project: space?.name ?? (wSpace || folder || e.address),
    tab: tab?.name ?? (wTab || null),
    machine: e.machine ?? host ?? text(lang, "host"),
  };
}

// ---------------------------------------------------------------- watcher

class Watcher {
  init(cx) {
    watcher = this;
    this.overlay = props()?.overlay;
    this.queue = [];
    this.state = null; // { agents: {address: {s, at}}, sent: [...], pending: [...], asks: {key: ask} }
    this.remote = new Remote(this, (s) => setShared(REMOTE, { ...s, at: Date.now() }));
    if (!checking()) setShared(REMOTE, { state: "off", at: Date.now() }); // until sync() says otherwise
    this.rev = undefined;
    this.cfg = null;
    this.latest = {}; // each agent's latest change seen this session: only it can get controls
    this.host = null; // this computer's hostname, once known
    this.stopped = false;
    cx.spawn(async (cx) => {
      const saved = await readJson(STATE());
      this.state = { agents: saved?.agents ?? {}, sent: saved?.sent ?? [], asks: saved?.asks ?? {}, actions: saved?.actions ?? [] };
      this.queue = Array.isArray(saved?.pending) ? saved.pending : []; // not yet delivered before a reload
      this.first = !saved;
      this.catchUp = true;
      this.cfg = normalizeConfig(await readJson(CONFIG()));
      const h = await exec("hostname", []).catch(() => null);
      if (h?.code === 0 && h.stdout.trim()) this.host = h.stdout.trim();
      cx.notify();
      await this.loop(cx);
    });
  }

  stop() {
    this.stopped = true;
    this.kick();
  }

  kick() {
    this.pending = true;
    this.wake?.();
  }

  // Called on every render: every change to Herdr's terminals re-renders this view.
  observe() {
    if (!this.state || this.stopped) return;
    const rev = shared(REV);
    if (rev !== this.rev) {
      if (this.rev !== undefined) this.reload = true;
      this.rev = rev;
    }
    const online = new Map(machines().map((m) => [m.name, m.layout]));
    const { next, events, recheck } = diff(this.state.agents, terminals(), {
      now: Date.now(),
      first: this.first,
      catchUp: this.catchUp,
      reachable: (m) => m === null || online.get(m) === "ready",
    });
    this.first = false;
    this.catchUp = false;
    if (recheck && !this.recheck) { this.recheck = true; this.kick(); }
    const changed = JSON.stringify(next) !== JSON.stringify(this.state.agents);
    this.state.agents = next;
    if (changed) this.dirty = true;
    // Any change ends what older notifications were about: their controls stop working at once,
    // whether or not this change is sent.
    for (const e of events) {
      for (const a of Object.values(this.state.asks)) if (a.address === e.address && !a.used) a.used = true;
      this.latest[e.address] = e.id;
    }
    this.queue.push(...events);
    if (this.queue.length > QUEUE_MAX) this.queue.splice(0, this.queue.length - QUEUE_MAX);
    if (events.length) this.dirty = true;
    if (changed || events.length || this.reload) this.kick();
  }

  async loop(cx) {
    while (!this.stopped) {
      if (this.reload) {
        this.reload = false;
        await this.refreshConfig();
      }
      if (!canNotify(this.cfg)) break;
      this.remote.sync(cx);
      if (this.dirty) {
        this.dirty = false;
        await this.save().catch(() => { this.dirty = true; });
        continue;
      }
      if (this.queue.length) {
        // One event that can't be delivered must not stop the ones behind it.
        await this.deliver(cx, this.queue[0]).catch((err) => console.log(`discord-bridge: dropped ${this.queue[0]?.id}: ${redact(err?.message ?? err)}`));
        this.queue.shift();
        this.dirty = true;
        continue;
      }
      if (this.pending) { this.pending = false; continue; }
      const look = this.recheck; // an agent went quiet: look again once the grace period is over
      await new Promise((resolve) => { this.wake = resolve; if (look) cx.timer.after(EXIT_GRACE_MS + 200, () => resolve()); });
      this.wake = null;
      if (look) { this.recheck = false; cx.notify(); }
    }
    this.remote.stop();
    if (this.dirty) await this.save().catch(() => {});
    if (watcher === this) watcher = null;
    if (!this.closing && this.overlay) closeOverlay(this.overlay); // turned off: the kept window stays closed
  }

  save() {
    return writePrivate(STATE(), { ...this.state, pending: this.queue });
  }

  // A read that fails (the dialog is mid-save) keeps the last good settings.
  async refreshConfig() {
    const raw = await readJson(CONFIG());
    if (raw) this.cfg = normalizeConfig(raw);
  }

  async deliver(cx, e) {
    if (!wanted(e, this.cfg)) return;
    if (this.state.sent.some((s) => s.id === e.id)) return; // already delivered (dedup across restarts)
    const bot = viaBot(this.cfg);
    const ask = bot ? await this.remote.ask(cx, e) : null;
    const question = ask ? (ask.question ?? (e.kind === "blocked" ? e.message : null)) : null;
    const lang = this.cfg.language;
    const base = payload(e, names(e, this.host, lang), this.cfg, question);
    const send = bot
      ? async () => { const r = await rest(this.cfg.remote, "POST", `/channels/${this.cfg.remote.channel}/messages`, this.remote.body(base, ask && this.latest[e.address] === e.id ? ask : null), lang); return { ...r, message: r.data }; }
      : () => post(this.cfg.webhook, base, lang);
    const waits = [2000, 5000, 15000];
    for (let attempt = 0; ; attempt++) {
      const r = await send();
      if (r.ok) {
        this.state.sent.push({
          id: e.id, address: e.address, machine: e.machine, terminal: e.terminal, kind: e.kind, at: e.at,
          message_id: r.message?.id ?? null, channel_id: r.message?.channel_id ?? null,
        });
        if (this.state.sent.length > SENT_KEEP) this.state.sent.splice(0, this.state.sent.length - SENT_KEEP);
        // A change while this was retrying ends its moment: its controls (if posted) stay unknown.
        if (ask && this.latest[e.address] === e.id) this.remote.keep(ask, r.message);
        setShared(STATUS, { ok: true, at: Date.now(), kind: e.kind, error: null });
        return;
      }
      const retryable = r.retry !== undefined && attempt < waits.length;
      if (!retryable && bot && this.cfg.webhook) {
        // The bot can't post (permissions, channel gone): the notification still goes out, without controls.
        const w = await post(this.cfg.webhook, base, lang);
        setShared(STATUS, { ok: false, at: Date.now(), kind: e.kind, error: text(lang, "status.botFailed", { error: r.fail ?? r.network ?? text(lang, "err.noResponse") }) });
        if (w.ok) return;
      }
      if (!retryable) {
        setShared(STATUS, { ok: false, at: Date.now(), kind: e.kind, error: r.fail ?? r.network ?? text(lang, "err.noAnswer") });
        return;
      }
      await sleep(cx, Math.max(r.retry, waits[attempt]));
    }
  }

  /** The agent's name for Discord replies. */
  agentLabel(ask) {
    const term = terminals().find((x) => x.address === ask.address);
    return term ? names(event(term.address, null, "", 0, term), this.host, this.cfg.language).agent : ask.address;
  }

  /** Who a reply box sends to: the terminal and its task, e.g. "t27 · Fix login". */
  modalLabel(ask) {
    const term = terminals().find((x) => x.address === ask.address);
    return term?.title ? `${ask.address} · ${term.title}` : this.agentLabel(ask);
  }

  async close() {
    this.closing = true;
    this.remote.stop();
    this.stop();
    if (this.dirty) await this.save().catch(() => {});
  }
}

// ---------------------------------------------------------------- settings

class Settings {
  init(cx) {
    this.cfg = null;
    this.note = null; // { ok, text } after Save or Send test
    this.editing = false;
    this.expanded = false; // per-state toggles, folded under one row
    this.openKind = null; // the state whose agent list is shown
    this.input = InputState.new({ placeholder: "https://discord.com/api/webhooks/…" });
    this.input.set_masked(true);
    this.input.on("submit", (_e, cx) => this.saveWebhook(cx));
    this.input.on("focus", (_e, cx) => { this.inputFocused = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.inputFocused = false; cx.notify(); });
    this.handle = cx.focus_handle();
    this.remoteNote = null;
    this.botId = null; // from the last check: the invite link needs it
    cx.spawn(async (cx) => {
      this.cfg = normalizeConfig(await readJson(CONFIG()));
      this.remoteInputs({ channel: this.cfg.remote.channel, users: this.cfg.remote.users.join(", ") });
      this.editing = !this.cfg.webhook;
      if (this.editing) this.input.focus();
      else this.handle.focus();
      if (canNotify(this.cfg) && !checking()) startWatcher();
      cx.notify();
    });
  }

  // The remote fields' placeholders are fixed at creation, so a language change rebuilds them with their values.
  remoteInputs(values) {
    const lang = this.cfg.language;
    for (const k of ["token", "channel", "users"]) this[k]?.release();
    this.token = InputState.new({ placeholder: text(lang, "remote.tokenPlaceholder"), value: values.token });
    this.token.set_masked(true);
    this.channel = InputState.new({ placeholder: text(lang, "remote.channelPlaceholder"), value: values.channel });
    this.users = InputState.new({ placeholder: text(lang, "remote.usersPlaceholder"), value: values.users });
  }

  setLanguage(cx, language) {
    if (language === this.cfg.language) return;
    const keep = { token: this.token.value(), channel: this.channel.value(), users: this.users.value() };
    this.cfg = { ...this.cfg, language };
    this.remoteInputs(keep);
    this.note = null;
    this.remoteNote = null;
    this.change(cx, (n) => { n.language = language; });
  }

  change(cx, edit) {
    const next = normalizeConfig(this.cfg);
    edit(next);
    this.cfg = next;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await writePrivate(CONFIG(), next);
      } catch (err) {
        this.note = { ok: false, text: text(this.cfg.language, "save.failed", { error: err?.message ?? err }) };
        cx.notify();
        return;
      }
      setShared(REV, Date.now());
      if (canNotify(next)) startWatcher();
      else stopWatcher();
    });
  }

  saveWebhook(cx) {
    const url = this.input.value().trim();
    if (!validWebhook(url)) {
      this.note = { ok: false, text: text(this.cfg.language, "webhook.invalid") };
      cx.notify();
      return;
    }
    this.input.set_value("");
    this.editing = false;
    this.note = { ok: true, text: text(this.cfg.language, "webhook.saved") };
    this.handle.focus();
    this.change(cx, (c) => { c.webhook = url; });
  }

  test(cx) {
    const url = this.cfg?.webhook;
    if (!url) return;
    const lang = this.cfg.language;
    this.note = { ok: true, text: text(lang, "test.sending") };
    cx.notify();
    cx.spawn(async (cx) => {
      const now = Date.now();
      const e = {
        id: `test@${now}`, kind: "done", prev: "working", at: now, address: "test", machine: null, terminal: "test",
        parent: null, title: text(lang, "test.title"), message: text(lang, "test.message"), exit_code: null,
      };
      const host = (await exec("hostname", []).catch(() => null))?.stdout?.trim() || text(lang, "host");
      const r = await post(url, payload(e, { agent: "Herdr", project: text(lang, "test.project"), tab: null, machine: host }, { ...this.cfg, details: true }), lang);
      this.note = r.ok ? { ok: true, text: text(lang, "test.sent") }
        : { ok: false, text: r.fail ?? (r.network ? text(lang, "err.network", { error: r.network }) : text(lang, "test.busy")) };
      cx.notify();
    });
  }

  saveRemote(cx) {
    const token = this.token.value().trim() || this.cfg.remote.token;
    const channel = this.channel.value().trim();
    const users = this.users.value().split(/[\s,]+/).filter(Boolean);
    const lang = this.cfg.language;
    const bad = !token ? text(lang, "remote.needToken")
      : !isSnowflake(channel) ? text(lang, "remote.badChannel")
      : !users.length || !users.every(isSnowflake) ? text(lang, "remote.badUsers") : null;
    if (bad) { this.remoteNote = { ok: false, text: bad }; cx.notify(); return; }
    this.token.set_value("");
    this.remoteNote = { ok: true, text: text(lang, "remote.checking") };
    this.change(cx, (n) => { n.remote = { ...n.remote, token, channel, users }; });
    cx.spawn(async (cx) => {
      const r = await checkBot({ ...this.cfg.remote, token, channel, users }, lang);
      if (r.bot?.id) this.botId = r.bot.id;
      this.remoteNote = r.ok
        ? { ok: true, text: text(lang, "remote.savedOk", { bot: r.bot.username, channel: r.channel?.name ?? channel, hint: this.cfg.remote.enabled ? "" : text(lang, "remote.turnOn") }) }
        : { ok: false, text: text(lang, "remote.savedBut", { error: r.error }) };
      cx.notify();
    });
  }

  invite() {
    const id = this.botId ?? shared(REMOTE)?.bot?.id;
    if (!id) return;
    // View Channel + Send Messages + Embed Links. No message reading: the bot only gets its own buttons.
    const url = `https://discord.com/oauth2/authorize?client_id=${id}&scope=bot&permissions=19456`;
    const os = hostWindow()?.platform;
    const [cmd, args] = os === "windows" ? ["rundll32", ["url.dll,FileProtocolHandler", url]] : os === "linux" ? ["xdg-open", [url]] : ["open", [url]];
    exec(cmd, args).catch(() => {});
  }

  key(e, cx) {
    if (e.key === "escape") {
      if (this.editing && this.cfg?.webhook) { this.editing = false; this.input.set_value(""); this.handle.focus(); cx.notify(); }
      else closeOverlay(props().overlay);
      cx.stop_propagation();
    }
  }

  render() {
    const t = theme();
    const c = this.cfg;
    const L = (key, vars) => text(c?.language, key, vars);
    const root = v_flex().id("dn-settings").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .size_full().bg(t.popover).text_color(t.foreground);
    if (!c) return root.p(18).child(div().text_size(13).text_color(t.muted).child(L("ui.loading")));

    const toggle = (id, on, onClick) => div().id(id).w(36).h(20).rounded(10).p(2).flex_none().cursor_pointer()
      .bg(on ? t.accent : t.hover).flex().when(on, (el) => el.justify_end()).on_click(onClick)
      .child(div().w(16).h(16).rounded(8).bg(on ? t.accent_foreground : t.muted));
    const button = (id, label, onClick, primary) => div().id(id).px(12).py(5).rounded(7).border_1()
      .border_color(primary ? t.solid : t.border).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).cursor_pointer().text_size(13)
      .hover((s) => s.opacity(0.88)).on_click(onClick).child(label);
    // When the control doesn't fit beside the text (narrow window, long words), it wraps under it.
    const row = (title, about, control) => h_flex().w_full().flex_wrap().min_h(48).px(16).py(10).gap(12).items_center()
      .child(v_flex().flex_1().min_w(160).gap(3)
        .child(div().text_size(13.5).child(title))
        .when(Boolean(about), (el) => el.child(div().text_size(12).line_height("17px").text_color(t.muted).child(about))))
      .child(div().flex_none().ml_auto().child(control));
    const group = (title, rows, caption) => v_flex().w_full()
      .child(div().px(2).pb(8).text_size(13).font_semibold().child(title))
      .child(v_flex().w_full().rounded(11).border_1().border_color(t.border).bg(t.surface)
        .children(rows.map((r, i) => (i ? r.border_t(1).border_color(t.border) : r))))
      .when(Boolean(caption), (el) => el.child(div().px(2).pt(8).text_size(12).line_height("17px").text_color(t.muted).child(caption)));

    const header = h_flex().items_center().gap(12)
      .child(v_flex().flex_1().min_w(0).gap(3)
        .child(div().text_size(15).font_semibold().child(L("ui.title")))
        .child(div().text_size(12).text_color(t.muted).child(L("ui.subtitle"))))
      .child(toggle("dn-enabled", c.enabled, (_e, cx) => this.change(cx, (n) => { n.enabled = !c.enabled; })));

    const webhook = this.editing
      ? h_flex().w_full().px(16).py(12).gap(8).items_center()
        .child(Input.new(this.input).flex_1().min_w(0).h(32).px(10).rounded(8).border_1()
          .border_color(this.inputFocused ? t.accent : t.input).bg(t.background).text_size(12.8))
        .when(Boolean(c.webhook), (el) => el.child(button("dn-cancel", L("ui.cancel"), (_e, cx) => { this.editing = false; this.input.set_value(""); cx.notify(); })))
        .child(button("dn-save", L("ui.save"), (_e, cx) => this.saveWebhook(cx), true))
      : row(maskWebhook(c.webhook), null, h_flex().flex_wrap().justify_end().gap(8)
        .child(button("dn-test", L("ui.test"), (_e, cx) => this.test(cx), true))
        .child(button("dn-change", L("ui.change"), (_e, cx) => { this.editing = true; this.note = null; this.input.focus(); cx.notify(); }))
        .child(button("dn-remove", L("ui.remove"), (_e, cx) => { this.editing = true; this.note = null; this.change(cx, (n) => { n.webhook = ""; }); })));

    const kinds = Object.keys(KINDS);
    const on = kinds.filter((k) => c.kinds[k]);
    const all = on.length === kinds.length;
    const label = (k) => kindLabel(c.language, k);
    const summary = all ? L("notify.summaryAll", { n: kinds.length })
      : on.length ? L("notify.summarySome", { on: on.length, n: kinds.length, labels: on.map(label).join(L("list.sep")) }) : L("notify.summaryNone");
    const master = toggle("dn-kinds-all", all, (_e, cx) => {
      cx.stop_propagation();
      this.change(cx, (n) => { for (const k of kinds) n.kinds[k] = !all; });
    });
    const kindsRow = row(L("notify.states"), summary, h_flex().gap(12).items_center()
      .child(div().text_size(12).text_color(t.muted).child(this.expanded ? L("notify.collapse") : L("notify.customize")))
      .child(master))
      .id("dn-kinds").cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { this.expanded = !this.expanded; cx.notify(); });
    // Agents running now, for choosing per state which of them notify.
    const live = terminals().filter((x) => x.state !== "finished" && x.status && (c.helpers || !x.parent));
    const agentName = (x) => {
      const n = names(event(x.address, null, "", 0, x), null, c.language);
      return { title: `${n.project} · ${x.title || n.agent}`, about: `${n.agent} · ${n.machine} · ${x.address}` };
    };
    const setMute = (k, list) => (n) => { n.mute[k] = list; };
    const kindRow = (k) => {
      const muted = live.filter((x) => c.mute[k].includes(x.address)).length;
      const open = this.openKind === k;
      const which = !live.length ? "" : muted ? L("notify.someAgents", { n: live.length - muted, total: live.length }) : L("notify.allAgents");
      const head = row(`${KINDS[k].emoji}  ${label(k)}`, L(`about.${k}`), h_flex().gap(12).items_center()
        .when(c.kinds[k] && Boolean(which), (el) => el.child(div().text_size(12).text_color(t.muted).child(`${which} ${open ? "▾" : "▸"}`)))
        .child(toggle(`dn-k-${k}`, c.kinds[k], (_e, cx) => { cx.stop_propagation(); this.change(cx, (n) => { n.kinds[k] = !c.kinds[k]; }); })))
        .pl(32).id(`dn-kr-${k}`).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.openKind = open ? null : k; cx.notify(); });
      if (!open || !c.kinds[k] || !live.length) return [head];
      const pick = live.map((x) => {
        const on = !c.mute[k].includes(x.address);
        const { title, about } = agentName(x);
        return row(title, about, toggle(`dn-a-${k}-${x.address}`, on, (_e, cx) => this.change(cx,
          setMute(k, on ? [...c.mute[k], x.address] : c.mute[k].filter((a) => a !== x.address))))).pl(56).bg(t.background);
      });
      const bulk = h_flex().w_full().flex_wrap().px(16).py(8).pl(56).gap(8).items_center().bg(t.background)
        .child(div().flex_1().min_w(160).text_size(12).text_color(t.muted).child(L("notify.which", { label: label(k) })))
        .child(h_flex().ml_auto().gap(8)
          .child(button(`dn-all-${k}`, L("ui.selectAll"), (_e, cx) => this.change(cx, setMute(k, []))))
          .child(button(`dn-none-${k}`, L("ui.selectNone"), (_e, cx) => this.change(cx, setMute(k, live.map((x) => x.address))))));
      return [head, bulk, ...pick];
    };

    const status = shared(STATUS);
    const count = terminals().filter((x) => x.state !== "finished" && x.status).length;
    const footer = !c.webhook ? L("footer.start")
      : !c.enabled ? L("footer.off")
      : status?.error ? L("footer.failed", { error: status.error })
      : [L("footer.watching", { count }), status?.at ? L("footer.last", { time: clock(status.at) }) : ""].filter(Boolean).join(L("sentence.sep"));

    // Header and footer stay; the settings between them scroll (the dialog is a fixed share of the window).
    const body = v_flex().id("dn-body").flex_1().min_h(0).overflow_y_scrollbar().px(18).pb(18).gap(18)
      .child(group(L("lang.title"), [row(L("lang.row"), L("lang.about"), this.languageChoice(t, c))]))
      .child(group(L("webhook.title"), [webhook], L("webhook.caption")))
      .when(Boolean(this.note), (el) => el.child(div().w_full().px(2).text_size(12).text_color(this.note.ok ? t.done : t.blocked).child(this.note.text)))
      .child(group(L("notify.title"), [
        kindsRow,
        ...(this.expanded ? kinds.flatMap(kindRow) : []),
        row(L("notify.helpers"), L("notify.helpersAbout"),
          toggle("dn-helpers", c.helpers, (_e, cx) => this.change(cx, (n) => { n.helpers = !c.helpers; }))),
      ]))
      .child(this.remoteGroup(t, c, { group, row, toggle, button }))
      .child(group(L("privacy.title"), [
        row(L("privacy.details"), L("privacy.detailsAbout"),
          toggle("dn-details", c.details, (_e, cx) => this.change(cx, (n) => { n.details = !c.details; }))),
      ]));
    return root
      .child(header.flex_none().p(18))
      .child(body)
      .child(div().flex_none().px(20).py(12).border_t(1).border_color(t.border).text_size(12)
        .text_color(status?.error && c.enabled ? t.blocked : t.muted).child(footer));
  }
}

// One row, one button per language: the chosen one is filled like a primary button.
Settings.prototype.languageChoice = function (t, c) {
  return h_flex().rounded(8).border_1().border_color(t.border).bg(t.raised).p(2).gap(2)
    .children(Object.entries(LANGUAGES).map(([code, name]) => {
      const on = c.language === code;
      return div().id(`dn-lang-${code}`).px(12).py(4).rounded(6).text_size(13).cursor_pointer()
        .bg(on ? t.solid : t.raised).text_color(on ? t.solid_foreground : t.foreground)
        .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => this.setLanguage(cx, code)).child(name);
    }));
};

// The remote control section of the dialog.
Settings.prototype.remoteGroup = function (t, c, { group, row, toggle, button }) {
  const r = c.remote;
  const L = (key, vars) => text(c.language, key, vars);
  const conn = shared(REMOTE);
  const field = (label, state) => v_flex().w_full().px(16).py(8).gap(6)
    .child(div().text_size(12).text_color(t.muted).child(label))
    .child(Input.new(state).w_full().h(32).px(10).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(12.8));
  const ready = Boolean(r.token && r.channel && r.users.length);
  const live = !r.enabled ? null
    : !c.enabled ? { ok: false, text: L("remote.paused") }
    : conn?.state === "connected" ? { ok: true, text: L("remote.connected", { bot: conn.bot?.username ?? L("remote.botName") }) }
    : conn?.state === "error" ? { ok: false, text: conn.error }
    : { ok: true, text: conn?.error ? L("remote.connectingErr", { error: conn.error }) : L("remote.connecting") };
  const note = this.remoteNote ?? live;
  const botId = this.botId ?? conn?.bot?.id;
  return group(L("remote.title"), [
    row(L("remote.row"), L("remote.about"),
      toggle("dn-remote", r.enabled, (_e, cx) => {
        if (!r.enabled && !ready) { this.remoteNote = { ok: false, text: L("remote.fillFirst") }; cx.notify(); return; }
        this.remoteNote = null;
        this.change(cx, (n) => { n.remote.enabled = !r.enabled; });
      })),
    v_flex().w_full().py(6)
      .child(field(r.token ? L("remote.tokenSet") : L("remote.token"), this.token))
      .child(field(L("remote.channel"), this.channel))
      .child(field(L("remote.users"), this.users))
      // The note has its own line, so a long message wraps instead of pushing the buttons out.
      .when(Boolean(note?.text), (el) => el.child(div().w_full().px(16).pt(8).text_size(12).line_height("17px")
        .text_color(note.ok === false ? t.blocked : t.muted).child(note.text)))
      .child(h_flex().w_full().flex_wrap().justify_end().px(16).py(8).gap(8)
        .when(Boolean(botId), (el) => el.child(button("dn-invite", L("remote.invite"), () => this.invite())))
        .child(button("dn-remote-save", L("remote.saveCheck"), (_e, cx) => this.saveRemote(cx), true))),
  ], L("remote.caption"));
};

// ---------------------------------------------------------------- view

export default class DiscordBridge extends View {
  init(_props, cx) {
    this.role = props()?.role === "watcher" ? new Watcher() : new Settings();
    if (this.role instanceof Watcher && checking()) { this.role = null; return; }
    this.role.init(cx);
  }

  render() {
    if (this.role instanceof Watcher) { this.role.observe(); return div(); }
    return this.role ? this.role.render() : div();
  }

  async close() {
    if (this.role instanceof Watcher) await this.role.close();
  }
}

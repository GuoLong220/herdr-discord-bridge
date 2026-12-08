// Remote control (Phase 2): notifications sent by the bot carry the agent's options as
// buttons and a reply button; clicks come back over the Gateway and are applied to the
// agent's terminal with `hc`, after checking it is still the same agent asking the same thing.
import { hc, exec } from "herdr";
import { rest, sleep, Gateway } from "./discord.js";
import {
  KINDS, kindLabel, ANSWERABLE, parsePrompt, keysFor, verdict, components, readControl, replyModal, modalText, stateOf, remoteReady, plain, redact, sameMoment, CATCH_UP_MS
} from "./model.js";
import { t } from "./strings.js";

const ASKS_KEEP = 200;
const EPHEMERAL = 64;

const newKey = () => `${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 4).toString(36).padStart(4, "0")}`;
// What hc said went wrong, for the person: its JSON error message, else its output.
function hcError(lang, r, out = null) {
  if (out?.error?.message) return out.error.message;
  if (out && out.started === false) return t(lang, "r.notAccepted", { reason: out.reason ?? out.status ?? t(lang, "err.unknownReason") });
  try { const j = JSON.parse(r?.stdout ?? ""); if (j?.error?.message) return j.error.message; } catch {}
  return (r?.stderr || r?.stdout || t(lang, "err.noResponse")).trim();
}

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

async function live(address) {
  const r = await hc(["get", address, "--json"]).catch(() => null);
  if (r?.code !== 0) return null;
  try { return JSON.parse(r.stdout); } catch { return null; }
}

// hc that may wait: `send` holds for a person's unfinished draft (up to a minute) and a remote
// machine's round trip. The default exec timeout (30 s) would cut it off and look like a failure.
async function hcLong(args, timeout) {
  try { return await exec("hc", args, { timeout }); } catch (err) { return { code: -1, stdout: "", stderr: redact(err?.message ?? err) }; }
}

async function screen(address) {
  const r = await hc(["read", address, "--lines", "0"]).catch(() => null);
  return r?.code === 0 ? r.stdout : null;
}

/**
 * w: the watcher. Uses w.cfg, w.state.asks, w.dirty, w.kick(), w.agentLabel(ask).
 * onState: the Gateway's state, for the settings dialog.
 */
export class Remote {
  constructor(w, onState) {
    this.w = w;
    this.onState = onState;
    this.gateway = null;
    this.token = null;
    this.busy = new Set(); // agents (addresses) being acted on: one action at a time per agent
  }

  get lang() {
    return this.w.cfg.language;
  }

  /** Start, restart or stop the Gateway to match the config. */
  sync(cx) {
    const cfg = this.w.cfg;
    const want = remoteReady(cfg) ? cfg.remote.token : null;
    if (want === this.token) return;
    this.gateway?.stop();
    this.gateway = null;
    this.token = want;
    if (!want) return;
    this.gateway = new Gateway(cfg.remote, {
      onInteraction: (cx, d) => this.interact(cx, d).catch((err) => this.audit(d, null, { ok: false, text: t(this.lang, "r.internal", { error: redact(err?.message ?? err) }) })),
      onState: this.onState,
      lang: () => this.lang,
    });
    this.gateway.start(cx);
  }

  stop() {
    this.gateway?.stop();
    this.gateway = null;
    this.token = null;
  }

  /** What a notification for this event offers, read from the agent's screen. Null: nothing. */
  async ask(cx, e) {
    if (!ANSWERABLE.has(e.kind) || !remoteReady(this.w.cfg)) return null;
    // Identity and turn from the core itself: the checks before an action compare against these.
    // Controls belong to the moment of the change: this must still be the agent's latest change
    // (Herdr's data has no status stamp, so the watcher's own record decides), and the core must
    // agree. Otherwise, or if it's old or restored after a reload, it goes without them.
    if (Date.now() - e.at > CATCH_UP_MS || this.w.latest[e.address] !== e.id) return null;
    const first = await live(e.address);
    if (!sameMoment(e, first)) return null;
    const ask = {
      key: newKey(), address: e.address, kind: e.kind, at: e.at, created_ms: first.created_ms, turn: first.turn, status_ms: first.status_ms,
      options: null, cursor: 0, question: null, used: false,
    };
    if (e.kind === "blocked") {
      await sleep(cx, 800); // let the dialog finish drawing
      const p = parsePrompt(await screen(e.address));
      const again = await live(e.address);
      // A question without options would need typing into it: no controls, answer on the computer.
      // The screen must have been read inside the same wait.
      if (!p || !sameMoment(e, again) || again.status_ms !== first.status_ms || this.w.latest[e.address] !== e.id) return null;
      Object.assign(ask, { options: p.options, cursor: p.cursor, question: p.question || null });
    }
    return ask;
  }

  /** Remember an ask once its message is in Discord. */
  keep(ask, message) {
    ask.message_id = message?.id ?? null;
    ask.channel_id = message?.channel_id ?? null;
    const asks = this.w.state.asks;
    // A newer notification for the same agent retires the older ones' controls.
    for (const a of Object.values(asks)) if (a.address === ask.address) a.used = true;
    asks[ask.key] = ask;
    const keys = Object.keys(asks);
    for (const k of keys.slice(0, Math.max(0, keys.length - ASKS_KEEP))) delete asks[k];
    this.w.dirty = true;
  }

  /** Message body for the bot: the webhook payload plus controls. */
  body(base, ask) {
    const { username: _, ...body } = base;
    if (ask) body.components = components(ask, this.lang);
    return body;
  }

  // ------------------------------------------------------------ clicks and replies

  /** Every action from Discord, kept in state.json (no secrets): who, what, on which agent, and how it went. */
  audit(d, ask, result) {
    const log = (this.w.state.actions ??= []);
    log.push({
      at: Date.now(), user: d?.member?.user?.id ?? d?.user?.id ?? null, control: d?.data?.custom_id ?? null,
      address: ask?.address ?? null, ok: Boolean(result?.ok), text: result?.text ?? null,
    });
    if (log.length > 100) log.splice(0, log.length - 100);
    this.w.dirty = true;
    this.w.kick();
  }

  async interact(cx, d) {
    await this.w.refreshConfig(); // the allowlist and the on/off switch as they are now
    const remote = this.w.cfg.remote;
    const callback = async (body) => {
      const r = await rest(remote, "POST", `/interactions/${d.id}/${d.token}/callback`, body, this.lang);
      if (!r.ok) this.audit(d, null, { ok: false, text: t(this.lang, "r.discordRejected", { status: r.status, detail: JSON.stringify(r.data ?? r.network ?? "").slice(0, 300) }) });
      return r.ok;
    };
    const original = (body) => rest(remote, "PATCH", `/webhooks/${d.application_id}/${d.token}/messages/@original`, body);
    const followup = (content) => rest(remote, "POST", `/webhooks/${d.application_id}/${d.token}`, { content, flags: EPHEMERAL, allowed_mentions: { parse: [] } });
    const user = d.member?.user?.id ?? d.user?.id;
    if (!remoteReady(this.w.cfg) || !remote.users.includes(user)) {
      return callback({ type: 4, data: { content: t(this.lang, "r.notAllowed"), flags: EPHEMERAL } });
    }
    const control = readControl(d.data?.custom_id);
    if (!control) return callback({ type: 4, data: { content: t(this.lang, "r.unknownAction"), flags: EPHEMERAL } });
    const found = this.w.state.asks[control.key] ?? null;
    // Not one of ours (another Herdr on the same bot, or forgotten): leave it for its owner.
    if (!found) return;
    // Controls only act from the message they were sent on.
    const ask = found && found.message_id && d.message?.id === found.message_id ? found : null;

    if (control.action === "r") {
      if (!ask || ask.used) return callback({ type: 4, data: { content: t(this.lang, "r.inactive"), flags: EPHEMERAL } });
      return callback({ type: 9, data: replyModal(ask, this.w.modalLabel(ask), this.lang) });
    }

    if (control.action === "o") {
      if (!(await callback({ type: 6 }))) return; // not acknowledged (expired, or answered elsewhere): do nothing
      const r = await this.choose(cx, ask, control.index);
      this.audit(d, ask, r);
      const note = `${r.ok ? "✅" : "⚠️"} <@${user}> ${r.text}`;
      if (r.ok || r.final) {
        await original({ content: clip([d.message?.content, note].filter(Boolean).join("\n"), 2000), components: [], allowed_mentions: { parse: [] } });
      } else {
        await followup(r.text);
      }
      return;
    }

    if (control.action === "m") {
      if (!(await callback({ type: 5 }))) return; // "Herdr is thinking…", then the result in its place
      const text = modalText(d.data).trim();
      const r = text ? await this.reply(ask, text) : { ok: false, text: t(this.lang, "r.empty") };
      this.audit(d, ask, r);
      const agent = ask ? this.w.agentLabel(ask) : "Agent";
      await original({
        content: r.ok ? t(this.lang, "r.sentTo", { agent: plain(agent), text: clip(plain(text), 1800) }) : `⚠️ ${r.text}`,
        allowed_mentions: { parse: [] },
      });
    }
  }

  /** Choose option `index` of the question `ask` showed. { ok, final, text } */
  async choose(cx, ask, index) {
    if (ask && this.busy.has(ask.address)) return { ok: false, final: false, text: t(this.lang, "r.busy") };
    if (ask) this.busy.add(ask.address);
    try {
      const term = ask ? await live(ask.address) : null;
      const prompt = term ? parsePrompt(await screen(ask.address)) : null;
      const v = verdict(ask, term, prompt, { type: "option", index }, this.lang);
      if (!v.ok) return { ok: false, final: v.final, text: v.error };
      const label = plain(ask.options[index]);
      ask.used = true;
      this.w.dirty = true;
      this.w.kick();
      const sent = await hcLong(["keys", "--json", "--", ask.address, ...keysFor(prompt.cursor, index)], 60000);
      if (sent?.code !== 0) {
        ask.used = false;
        return { ok: false, final: false, text: t(this.lang, "r.keysFailed", { error: clip(plain(hcError(this.lang, sent)), 200) }) };
      }
      await sleep(cx, 1500);
      const after = await live(ask.address);
      const moved = stateOf(after) !== "blocked" || after?.turn !== ask.turn;
      return {
        ok: true, final: true,
        text: moved ? t(this.lang, "r.chose", { label, state: KINDS[stateOf(after)] ? kindLabel(this.lang, stateOf(after)) : (stateOf(after) ? t(this.lang, "state.unknown") : kindLabel(this.lang, "exited")) })
          : t(this.lang, "r.choseWaiting", { label }),
      };
    } finally {
      if (ask) this.busy.delete(ask.address);
    }
  }

  /** Send text to the agent the notification was about. { ok, text } */
  async reply(ask, text) {
    if (ask && this.busy.has(ask.address)) return { ok: false, text: t(this.lang, "r.busy") };
    if (ask) this.busy.add(ask.address);
    try {
      const term = ask ? await live(ask.address) : null;
      const prompt = stateOf(term) === "blocked" ? parsePrompt(await screen(ask.address)) : null;
      const v = verdict(ask, term, prompt, { type: "reply" }, this.lang);
      if (!v.ok) return { ok: false, text: v.error };
      // hc refuses to type into a blocked program. For an idle agent the core also re-checks the
      // state as it types (done can't be expressed to --if; the check above covers it).
      const args = ["send", "--json", ...(stateOf(term) === "idle" ? ["--if", "idle"] : []), "--", ask.address, text];
      const r = await hcLong(args, 150000);
      let out = null;
      try { out = JSON.parse(r?.stdout ?? ""); } catch {}
      if (r?.code !== 0 || out?.started !== true) {
        return { ok: false, text: t(this.lang, "r.sendFailed", { error: clip(plain(hcError(this.lang, r, out)), 200) }) };
      }
      ask.used = true;
      this.w.dirty = true;
      this.w.kick();
      return { ok: true };
    } finally {
      if (ask) this.busy.delete(ask.address);
    }
  }
}

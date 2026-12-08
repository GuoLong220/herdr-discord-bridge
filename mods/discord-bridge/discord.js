// Discord's bot API: REST calls, and the Gateway connection that delivers button clicks
// and reply boxes (INTERACTION_CREATE). Intents 0: the bot reads no messages.
import { WebSocket } from "websocket";
import { outcome, redact } from "./model.js";
import { t } from "./strings.js";

const API = "https://discord.com/api/v10";
const GATEWAY = "wss://gateway.discord.gg/?v=10&encoding=json";

export const sleep = (cx, ms) => new Promise((resolve) => cx.timer.after(ms, () => resolve()));

/** One REST call with the bot's token. Resolves to outcome() plus { status, data }. */
export async function rest(remote, method, path, body, lang = "en") {
  try {
    const r = await fetch(`${remote.api ?? API}${path}`, {
      method,
      headers: { Authorization: `Bot ${remote.token}`, "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let data = null;
    try { data = JSON.parse(await r.text()); } catch {}
    return { ...outcome(r.status, data, lang), status: r.status, data };
  } catch (err) {
    return { retry: 5000, network: redact(err?.message ?? err), status: 0, data: null };
  }
}

/** Who the token belongs to, and whether it can see the channel. { ok, bot, error } */
export async function checkBot(remote, lang = "en") {
  const me = await rest(remote, "GET", "/users/@me", undefined, lang);
  if (!me.ok) return { ok: false, error: me.status === 401 ? t(lang, "bot.badToken") : (me.fail ?? t(lang, "err.network", { error: me.network ?? me.status })) };
  const ch = await rest(remote, "GET", `/channels/${remote.channel}`, undefined, lang);
  if (!ch.ok) return { ok: false, bot: me.data, error: ch.status === 404 || ch.status === 403 ? t(lang, "bot.noChannel") : (ch.fail ?? t(lang, "bot.channelFailed")) };
  return { ok: true, bot: me.data, channel: ch.data };
}

const IDENTIFY = (token) => ({
  op: 2,
  d: { token, intents: 0, properties: { os: "herdr", browser: "herdr-discord-bridge", device: "herdr-discord-bridge" } },
});

/**
 * The Gateway session: hello, identify, heartbeat; reconnects with backoff until stopped.
 * onInteraction(cx, d) runs in its own task for each click or reply box.
 * onState({ state: "connecting" | "connected" | "error" | "off", bot?, error? }).
 */
export class Gateway {
  constructor(remote, { onInteraction, onState, lang = () => "en" }) {
    this.lang = lang;
    this.remote = remote;
    this.onInteraction = onInteraction;
    this.onState = onState;
    this.stopped = false;
  }

  start(cx) {
    cx.spawn((cx) => this.run(cx));
  }

  stop() {
    this.stopped = true;
    this.ws?.close().catch(() => {});
    this.onState({ state: "off" });
  }

  async run(cx) {
    const waits = [2000, 5000, 15000, 30000, 60000];
    for (let failures = 0; !this.stopped;) {
      this.onState({ state: "connecting" });
      let ready = false;
      const began = Date.now();
      try {
        ready = await this.session(cx);
      } catch (err) {
        if (this.stopped) break;
        this.onState({ state: "connecting", error: redact(err?.message ?? err) });
      }
      if (this.stopped) break;
      // Each reconnect identifies afresh (Discord allows 1000 a day): only a session that
      // lasted resets the backoff, so a flapping connection can't burn through them.
      if (ready && Date.now() - began > 60000) failures = 0;
      else {
        // Closed before READY: a bad token closes the socket at once; ask REST why, and stop if so.
        const me = await rest(this.remote, "GET", "/users/@me");
        if (me.status === 401) { if (!this.stopped) this.onState({ state: "error", error: t(this.lang(), "bot.badTokenStopped") }); return; }
      }
      await sleep(cx, waits[Math.min(failures++, waits.length - 1)]);
    }
  }

  // One connection. Resolves true if it reached READY before it ended.
  async session(cx) {
    const ws = (this.ws = await WebSocket.connect(this.remote.gateway ?? GATEWAY));
    if (this.stopped) { ws.close().catch(() => {}); return false; } // stopped while connecting
    let ready = false;
    let alive = true;
    let acked = true;
    let seq = null;
    const send = (m) => ws.write(JSON.stringify(m));
    try {
      const hello = JSON.parse(await ws.read());
      const every = hello?.d?.heartbeat_interval ?? 41250;
      const beat = cx.spawn(async (cx) => {
        await sleep(cx, Math.floor(every * Math.random()));
        while (alive) {
          if (!acked) { ws.close().catch(() => {}); return; } // zombie connection
          acked = false;
          await send({ op: 1, d: seq }).catch(() => {});
          await sleep(cx, every);
        }
      });
      await send(IDENTIFY(this.remote.token));
      try {
        while (!this.stopped) {
          const raw = await ws.read();
          const m = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw));
          if (m.s != null) seq = m.s;
          if (this.stopped) break;
          if (m.op === 11) acked = true;
          else if (m.op === 1) await send({ op: 1, d: seq });
          else if (m.op === 7) return ready; // Discord asks for a reconnect
          else if (m.op === 9) { await sleep(cx, 1000 + Math.floor(Math.random() * 4000)); return ready; }
          else if (m.op === 0 && m.t === "READY") {
            ready = true;
            if (!this.stopped) this.onState({ state: "connected", bot: m.d?.user ?? null });
          } else if (m.op === 0 && m.t === "INTERACTION_CREATE") {
            const d = m.d;
            cx.spawn((cx) => this.onInteraction(cx, d));
          }
        }
      } finally {
        beat.cancel();
      }
      return ready;
    } catch (err) {
      if (ready || this.stopped) return ready;
      throw err;
    } finally {
      alive = false;
      ws.close().catch(() => {});
    }
  }
}

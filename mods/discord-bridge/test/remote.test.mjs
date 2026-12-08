// cd mods/discord-bridge && node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  plain, parsePrompt, keysFor, verdict, components, readControl, controlId, replyModal, modalText,
  normalizeConfig, remoteReady, sameMoment, diff,
} from "../model.js";
import { t } from "../strings.js";

const fixture = (n) => readFileSync(new URL(`./fixtures/${n}.txt`, import.meta.url), "utf8");

test("reads Claude Code's numbered permission prompt", () => {
  const p = parsePrompt(fixture("perm"));
  assert.equal(p.options.length, 4);
  assert.equal(p.options[0], "1. Yes");
  assert.equal(p.options[3], "4. No");
  assert.equal(p.cursor, 0);
  assert.match(p.question, /touch \/tmp\/demo\/fx\/touched.txt/);
  assert.match(p.question, /Do you want to proceed\?$/);
});

test("reads an unnumbered list (folder trust) and ignores the prompt echo above it", () => {
  const p = parsePrompt(fixture("trust"));
  assert.deepEqual(p.options, ["No, exit", "Yes, I trust this folder"]);
  assert.equal(p.cursor, 0);
});

test("a moved cursor and wrapped options", () => {
  const screen = ["  Pick one:", "    1. Short", "  ❯ 2. A long option that", "       wraps onto a second line", "    3. Last", "", " Esc to cancel"].join("\n");
  const p = parsePrompt(screen);
  assert.deepEqual(p.options, ["1. Short", "2. A long option that wraps onto a second line", "3. Last"]);
  assert.equal(p.cursor, 1);
  assert.equal(p.question, "Pick one:");
});

test("an idle input box or a single line is not a prompt", () => {
  assert.equal(parsePrompt("────────\n❯ \n────────"), null);
  assert.equal(parsePrompt("❯ only one"), null);
  assert.equal(parsePrompt(""), null);
});

test("keys move the cursor to the choice, then enter", () => {
  assert.deepEqual(keysFor(0, 0), ["enter"]);
  assert.deepEqual(keysFor(0, 3), ["down", "down", "down", "enter"]);
  assert.deepEqual(keysFor(2, 0), ["up", "up", "enter"]);
});

const ask = { key: "abc123", address: "mac/t1b", kind: "blocked", created_ms: 5, turn: 3, status_ms: 900, options: ["1. Yes", "2. No"], cursor: 0, question: "Run ls?", used: false };
const live = (o = {}) => ({ state: "live", created_ms: 5, turn: 3, status_ms: 900, status: { state: "blocked" }, ...o });
const prompt = { options: ["1. Yes", "2. No"], cursor: 0, question: "Run ls?" };

test("an option is applied only to the same agent, same turn, still asking the same thing", () => {
  assert.deepEqual(verdict(ask, live(), prompt, { type: "option", index: 1 }), { ok: true });
  const bad = [
    [null, live(), prompt, "v.missing"],
    [{ ...ask, used: true }, live(), prompt, "v.used"],
    [ask, null, prompt, "v.finished"],
    [ask, live({ state: "finished" }), prompt, "v.finished"],
    [ask, live({ created_ms: 6 }), prompt, "v.replaced"],
    [ask, live({ turn: 4 }), prompt, "v.stale"],
    [ask, live({ status: { state: "working" } }), prompt, "v.notWaiting"],
    [ask, live(), { ...prompt, options: ["1. Yes", "2. Yes, always", "3. No"] }, "v.changed"],
    [ask, live(), null, "v.changed"],
    // A later question in the same turn with the same options (review finding 1).
    [ask, live(), { ...prompt, question: "Run rm -rf build?" }, "v.changed"],
    // Unknown identity is never assumed to match (review finding 7).
    [{ ...ask, created_ms: null }, live(), prompt, "v.unconfirmed"],
    [{ ...ask, turn: null }, live(), prompt, "v.unconfirmed"],
    // The same question asked again in the same turn: a new wait, so old buttons don't answer it.
    [ask, live({ status_ms: 950 }), prompt, "v.changed"],
    [{ ...ask, status_ms: null }, live(), prompt, "v.changed"],
    [ask, live({ status_ms: undefined }), prompt, "v.changed"],
  ];
  for (const [a, term, p, key] of bad) {
    const v = verdict(a, term, p, { type: "option", index: 0 });
    assert.equal(v.ok, false);
    assert.equal(v.error, t("en", key, { state: "Working" }));
  }
  assert.equal(verdict(ask, live(), prompt, { type: "option", index: 2 }).error, t("en", "v.badOption"));
  assert.equal(verdict(null, live(), prompt, { type: "option", index: 0 }, "zh-TW").error, t("zh-TW", "v.missing"));
  assert.notEqual(t("zh-TW", "v.missing"), t("en", "v.missing"));
});

test("a reply goes to an agent that finished this turn, not to one asking with buttons", () => {
  const done = { ...ask, kind: "done", options: null };
  assert.equal(verdict(done, live({ status: { state: "done" } }), null, { type: "reply" }).ok, true);
  assert.equal(verdict(done, live({ status: { state: "idle" } }), null, { type: "reply" }).ok, true);
  assert.equal(verdict(done, live({ status: { state: "done" }, turn: 4 }), null, { type: "reply" }).ok, false);
  const v = verdict(done, live(), prompt, { type: "reply" });
  assert.equal(v.ok, false);
  assert.equal(v.final, false);
  // A free-text question (blocked, nothing to click) is answered on the computer.
  assert.equal(verdict({ ...ask, options: null }, live(), null, { type: "reply" }).ok, false);
});

test("controls: one button per option (colored), or a reply button; ids round-trip", () => {
  const rows = components({ ...ask, options: ["1. Yes", "2. Yes, always", "3. No", "4", "5", "6"] });
  assert.equal(rows.length, 2);
  const [yes, , no] = rows[0].components;
  assert.equal(yes.style, 3);
  assert.equal(no.style, 4);
  assert.deepEqual(readControl(no.custom_id), { action: "o", key: "abc123", index: 2 });
  const [reply] = components({ ...ask, kind: "done", options: null })[0].components;
  assert.deepEqual(readControl(reply.custom_id), { action: "r", key: "abc123", index: null });
  assert.equal(readControl("hd:x:abc123"), null);
  assert.equal(readControl("hd:o:../../x:1"), null);
  assert.equal(controlId("m", "abc123"), "hd:m:abc123");
});

test("the reply modal's text is read from either component shape", () => {
  const m = replyModal(ask, "Claude Code");
  assert.equal(readControl(m.custom_id).action, "m");
  assert.equal(m.title, "Reply to Claude Code");
  assert.equal(replyModal(ask, "Claude Code", "zh-TW").title, "回覆 Claude Code");
  assert.equal(modalText({ components: [{ type: 1, components: [{ custom_id: "text", value: "go on" }] }] }), "go on");
  assert.equal(modalText({ components: [{ type: 18, component: { custom_id: "text", value: "hi" } }] }), "hi");
});

test("remote control is off by default and needs token, channel and an allowed user", () => {
  const c = normalizeConfig({});
  assert.equal(c.remote.enabled, false);
  assert.equal(remoteReady(c), false);
  const r = normalizeConfig({ remote: { enabled: true, token: "x", channel: "123456789012345678", users: "123456789012345678, nope" } });
  assert.deepEqual(r.remote.users, ["123456789012345678"]);
  assert.equal(remoteReady(r), true);
  assert.equal(remoteReady({ ...r, enabled: false }), false);
  assert.equal(normalizeConfig({ remote: { channel: "abc" } }).remote.channel, "");
});

test("agent text can't become links, headings or mentions in Discord", () => {
  const out = plain("# Title [docs](https://evil) <@123> @everyone");
  assert.doesNotMatch(out, /(^|[^\\])[\[\]()#<]/);
  assert.doesNotMatch(out, /@everyone/);
});

test("quoted '>' output is not taken for a menu", () => {
  assert.equal(parsePrompt("> 1. Yes\n  2. No"), null);
});

test("a reply goes only to an agent that has stopped: never into a question, a busy agent or a shell", () => {
  const done = { ...ask, kind: "done", options: null, question: null };
  const r = (a, term, p = null) => verdict(a, term, p, { type: "reply" });
  assert.deepEqual(r(done, live({ status: { state: "done" } })), { ok: true });
  assert.deepEqual(r(done, live({ status: { state: "idle" }, status_ms: 999 })), { ok: true }); // someone looked
  // Review B1: each of these used to pass.
  assert.equal(r(done, live({ status: null })).error, t("en", "v.finished")); // quit to the shell
  assert.equal(r(done, live({ status: { state: "working" } })).ok, false);
  const q = { ...ask, options: null, question: "Which branch?" };
  assert.equal(r(q, live()).error, t("en", "v.useComputer")); // free-text question: on the computer
  assert.equal(r(q, live({ status: { state: "working" } })).ok, false);
  assert.equal(r(q, live({ status: { state: "idle" } })).ok, false);
  assert.equal(r(done, live({ turn: 4, status: { state: "done" } })).error, t("en", "v.stale"));
});

test("controls only for the moment the event recorded (review B2)", () => {
  const e = { kind: "blocked", created_ms: 5, turn: 3 };
  assert.ok(sameMoment(e, live()));
  assert.ok(!sameMoment(e, live({ status: { state: "working" } })));
  assert.ok(!sameMoment(e, live({ turn: 4 })));
  assert.ok(!sameMoment(e, live({ created_ms: 6 })));
  assert.ok(!sameMoment(e, live({ state: "finished" })));
  assert.ok(!sameMoment(e, live({ status_ms: null }))); // no stamp to hold the click to
  assert.ok(!sameMoment(e, null));
});

test("an event built from Herdr's data (no status_ms there) matches the core's live view", () => {
  // Herdr's terminals() carries status_ms: null; only hc get has it. Found in the real-Discord run.
  const herdr = { address: "t9", state: "live", status: "blocked", status_ms: null, created_ms: 5, turn: 3,
    report: { app: "claude-code", state: "blocked" }, labels: {} };
  const [e] = diff({ t9: { s: "working", at: 0 } }, [herdr], { now: 10, first: false, reachable: () => true }).events;
  assert.ok(sameMoment(e, live({ status_ms: 900 })));
});

test("a question without options gets no reply button", () => {
  assert.deepEqual(components({ key: "abc123", kind: "blocked", options: null }), []);
  assert.equal(components({ key: "abc123", kind: "done", options: null }).length, 1);
});

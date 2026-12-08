// cd mods/discord-bridge && node --test
import { test } from "node:test";
import assert from "node:assert/strict";
import { diff, payload, wanted, outcome, validWebhook, maskWebhook, normalizeConfig, CATCH_UP_MS, EXIT_GRACE_MS } from "../model.js";
import { t } from "../strings.js";

const NOW = 1_800_000_000_000;
const ctx = (o = {}) => ({ now: NOW, first: false, reachable: () => true, ...o });
const term = (address, status, o = {}) => ({
  address, state: "live", status, status_ms: NOW - 1000,
  report: status ? { app: "claude-code", state: status, msg: "all tests pass" } : null,
  labels: { "herdr.space": "sp1", "herdr.tab": "tb1", where: "proj / 1" }, title: "Fix login", ...o,
});

test("first run records every agent without sending", () => {
  const r = diff({}, [term("t1", "working"), term("t2", null)], ctx({ first: true }));
  assert.deepEqual(r.events, []);
  assert.deepEqual(Object.keys(r.next), ["t1"]);
});

test("a state change becomes one event; an unchanged state none", () => {
  const prev = { t1: { s: "working", at: NOW - 5000 } };
  assert.equal(diff(prev, [term("t1", "working")], ctx()).events.length, 0);
  const [e] = diff(prev, [term("t1", "blocked")], ctx()).events;
  assert.equal(e.kind, "blocked");
  assert.equal(e.prev, "working");
  assert.equal(e.id, `t1@${NOW}:blocked`);
});

test("remote addresses carry machine and terminal for later routing", () => {
  const [e] = diff({}, [term("macbook/t1b", "done")], ctx()).events;
  assert.equal(e.machine, "macbook");
  assert.equal(e.terminal, "t1b");
});

test("a new agent is announced; a change from while we were off is only recorded", () => {
  assert.equal(diff({}, [term("t9", "working")], ctx()).events.length, 1);
  const old = term("t9", "done", { status_ms: NOW - CATCH_UP_MS - 1 });
  assert.equal(diff({}, [old], ctx({ catchUp: true })).events.length, 0);
  assert.equal(diff({ t9: { s: "working", at: 0 } }, [old], ctx({ catchUp: true })).events.length, 0);
});

test("a live change counts even when the core's status_ms is old (blocked → working kept the turn start)", () => {
  const stale = NOW - 11 * 60 * 60 * 1000;
  const [e] = diff({ "mac/t1b": { s: "working", at: stale } }, [term("mac/t1b", "blocked", { status_ms: stale })], ctx()).events;
  assert.equal(e.kind, "blocked");
  assert.equal(e.at, NOW);
  const [w] = diff({ "mac/t1b": { s: "blocked", at: stale } }, [term("mac/t1b", "working", { status_ms: stale })], ctx({ now: NOW + 5 })).events;
  assert.notEqual(w.id, e.id);
});

test("an agent muted for one state still notifies for the others", () => {
  const cfg = normalizeConfig({ mute: { working: ["t1"] } });
  const [w] = diff({}, [term("t1", "working")], ctx()).events;
  const [d] = diff({ t1: { s: "working", at: 0 } }, [term("t1", "done")], ctx()).events;
  assert.equal(wanted(w, cfg), false);
  assert.equal(wanted(d, cfg), true);
});

test("done then idle (someone looked) sends nothing", () => {
  assert.equal(diff({ t1: { s: "done", at: 0 } }, [term("t1", "idle")], ctx()).events.length, 0);
  assert.equal(diff({ t1: { s: "working", at: 0 } }, [term("t1", "idle")], ctx()).events.length, 1);
});

test("a finished or vanished terminal exits at once; a quiet agent only after the grace period", () => {
  const prev = { t1: { s: "done", at: 0 }, t2: { s: "working", at: 0 }, t3: { s: "idle", at: 0 } };
  const r = diff(prev, [term("t1", null), term("t2", "working", { state: "finished", exit_code: 1 })], ctx());
  assert.deepEqual(r.events.map((e) => [e.address, e.kind]), [["t2", "exited"], ["t3", "exited"]]);
  assert.equal(r.events[0].exit_code, 1);
  assert.equal(r.recheck, true);
  assert.deepEqual(Object.keys(r.next), ["t1"]);
  const later = diff(r.next, [term("t1", null)], ctx({ now: NOW + EXIT_GRACE_MS }));
  assert.deepEqual(later.events.map((e) => [e.address, e.kind]), [["t1", "exited"]]);
  assert.deepEqual(later.next, {});
});

test("an agent that goes quiet for a moment and comes back is not exited (trust prompt restart)", () => {
  const a = diff({ t1: { s: "blocked", at: 0 } }, [term("t1", null)], ctx());
  assert.equal(a.events.length, 0);
  const b = diff(a.next, [term("t1", "working")], ctx({ now: NOW + 800 }));
  assert.deepEqual(b.events.map((e) => [e.kind, e.prev]), [["working", "blocked"]]);
  assert.equal(b.next.t1.quiet, undefined);
});

test("agents on an unreachable machine are kept, not exited", () => {
  const prev = { "vps/t4": { s: "working", at: 0 } };
  const r = diff(prev, [], ctx({ reachable: (m) => m !== "vps" }));
  assert.equal(r.events.length, 0);
  assert.deepEqual(r.next, prev);
});

test("filters follow the settings", () => {
  const cfg = normalizeConfig({ kinds: { working: false }, helpers: false });
  const [w] = diff({}, [term("t1", "working")], ctx()).events;
  const [d] = diff({}, [term("t2", "done", { parent: "t1" })], ctx()).events;
  const [b] = diff({}, [term("t3", "blocked")], ctx()).events;
  assert.equal(wanted(w, cfg), false);
  assert.equal(wanted(d, cfg), false);
  assert.equal(wanted(b, cfg), true);
});

test("payload names agent, project, machine, time; hides the message unless asked", () => {
  const [e] = diff({}, [term("mac/t1", "blocked")], ctx()).events;
  const names = { agent: "Claude Code", project: "herdr-app", tab: "1", machine: "mac" };
  const p = payload(e, names, normalizeConfig({}));
  assert.match(p.content, /Needs you.*Claude Code.*herdr-app · mac/);
  assert.deepEqual(p.allowed_mentions, { parse: [] });
  const embed = p.embeds[0];
  assert.ok(embed.fields.some((f) => f.name === "Terminal" && f.value === "`mac/t1`"));
  assert.match(embed.footer.text, /mac\/t1/);
  assert.match(embed.description, /<t:\d+:R>/);
  assert.doesNotMatch(embed.description, /all tests pass/);
  assert.match(payload(e, names, normalizeConfig({ details: true })).embeds[0].description, /all tests pass/);
});

test("payload neutralises mentions and markdown from agent text", () => {
  const [e] = diff({}, [term("t1", "done", { title: "@everyone *hi*" })], ctx()).events;
  const p = payload(e, { agent: "x", project: "p", tab: null, machine: null }, normalizeConfig({}));
  assert.doesNotMatch(p.embeds[0].description, /@everyone/);
  assert.match(p.embeds[0].description, /\\\*hi\\\*/);
});

test("webhook URLs are checked and masked", () => {
  assert.ok(validWebhook("https://discord.com/api/webhooks/123/abc-DEF_9"));
  assert.ok(validWebhook("https://canary.discordapp.com/api/v10/webhooks/1/x"));
  assert.ok(!validWebhook("http://discord.com/api/webhooks/1/x"));
  assert.ok(!validWebhook("https://evil.example/api/webhooks/1/x"));
  assert.equal(maskWebhook("https://discord.com/api/webhooks/123/secret"), "Webhook …123 ••••••");
});

test("responses: retry on 429 and 5xx, stop on a dead webhook", () => {
  assert.deepEqual(outcome(200, {}), { ok: true });
  assert.deepEqual(outcome(429, { retry_after: 1.5 }), { retry: 1500 });
  assert.ok(outcome(503, null).retry);
  assert.ok(outcome(404, {}).fail);
});

test("payload text follows the language, and an unknown language falls back to English", () => {
  const [e] = diff({}, [term("mac/t1", "blocked")], ctx()).events;
  const names = { agent: "Claude Code", project: "herdr-app", tab: "1", machine: "mac" };
  const zh = payload(e, names, normalizeConfig({ language: "zh-TW" }));
  assert.match(zh.content, /需要你/);
  assert.ok(zh.embeds[0].fields.some((f) => f.name === "終端"));
  assert.equal(normalizeConfig({ language: "xx" }).language, "en");
  assert.equal(normalizeConfig({ language: "zh-TW" }).language, "zh-TW");
  assert.equal(normalizeConfig({}).language, "en");
  assert.equal(outcome(404, {}, "zh-TW").fail, t("zh-TW", "outcome.404"));
  assert.notEqual(outcome(404, {}, "zh-TW").fail, outcome(404, {}).fail);
});

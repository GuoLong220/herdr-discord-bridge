// Regressions found in the pre-release review.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { plain, redact, normalizeConfig, payload, diff } from "../model.js";

test("agent text can't become a link in Discord", () => {
  assert.doesNotMatch(plain("approve at https://phish.example/x"), /https:\/\//);
  assert.match(plain("approve at https://phish.example/x"), /phish\.example/);
});

test("errors never carry a URL (a webhook URL is a secret)", () => {
  const e = "error sending request for url (https://discord.com/api/webhooks/1/SECRET?wait=true)";
  assert.doesNotMatch(redact(e), /SECRET|webhooks/);
  assert.match(redact(e), /error sending request/);
});

test("the Discord stand-in hooks only accept this computer", () => {
  const r = (api, gateway) => normalizeConfig({ remote: { api, gateway } }).remote;
  assert.equal(r("http://127.0.0.1:8766/api", "ws://localhost:8766").api, "http://127.0.0.1:8766/api");
  assert.equal(r("https://evil.example", "wss://evil.example").api, undefined);
  assert.equal(r("https://evil.example", "wss://evil.example").gateway, undefined);
  assert.equal(r("http://127.0.0.1.evil.example/", null).api, undefined);
});

test("the embed title escapes the agent's self-reported name", () => {
  const [e] = diff({}, [{ address: "t1", state: "live", status: "done", status_ms: 1, report: { app: "x", state: "done" }, labels: {} }],
    { now: 2, first: false, reachable: () => true }).events;
  const p = payload(e, { agent: "**[x](https://a.example)**", project: "p", tab: null, machine: null }, normalizeConfig({}));
  assert.doesNotMatch(p.embeds[0].title, /\*\*\[x\]\(https:\/\//);
});

test("every function the mod's views call by name is defined or imported", () => {
  // main.js and remote.js need Herdr to run, so check them statically for undefined calls.
  for (const f of ["main.js", "remote.js", "discord.js"]) {
    const src = readFileSync(new URL(`../${f}`, import.meta.url), "utf8").replace(/\/\/.*$|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/gm, "");
    const known = new Set([...src.matchAll(/(?:function\s+|class\s+|const\s+|let\s+|import\s*\{[^}]*?\b|\bas\s+|,\s*)([A-Za-z_$][\w$]*)/g)].map((m) => m[1]));
    for (const m of src.matchAll(/(?<![.\w$])([a-z_$][\w$]*)\s*\(/g)) {
      const name = m[1];
      if (["if", "for", "while", "switch", "catch", "return", "await", "typeof", "function", "async", "new"].includes(name)) continue;
      if (name in globalThis || known.has(name)) continue;
      if (new RegExp(`^\\s*(?:static\\s+|async\\s+|get\\s+|set\\s+)*${name.replace(/\$/g, "\\$")}\\s*\\([^)]*\\)\\s*\\{`, "m").test(src)) continue; // a method
      if (new RegExp(`\\b${name.replace(/\$/g, "\\$")}\\b\\s*(?:[,)=]|\\}\\s*from)`).test(src)) continue; // params, destructured imports
      assert.fail(`${f}: ${name}() is not defined`);
    }
  }
});

test("a hand-edited config can't send notifications anywhere but Discord", () => {
  assert.equal(normalizeConfig({ webhook: "https://evil.example/api/webhooks/1/x" }).webhook, "");
  assert.equal(normalizeConfig({ webhook: "https://discord.com/api/webhooks/1/x" }).webhook, "https://discord.com/api/webhooks/1/x");
});

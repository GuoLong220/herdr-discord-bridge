import { test } from "node:test";
import assert from "node:assert/strict";
import { LANGUAGES, STRINGS, t } from "../strings.js";

test("every language has exactly the keys English has", () => {
  const en = Object.keys(STRINGS.en).sort();
  for (const lang of Object.keys(LANGUAGES)) assert.deepEqual(Object.keys(STRINGS[lang]).sort(), en, lang);
});

test("placeholders match across languages", () => {
  const vars = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
  for (const [key, s] of Object.entries(STRINGS.en)) {
    for (const lang of Object.keys(LANGUAGES)) assert.deepEqual(vars(STRINGS[lang][key]), vars(s), `${lang} ${key}`);
  }
});

test("t fills {name}, and falls back to English", () => {
  assert.equal(t("en", "r.chose", { label: "Yes", state: "Done" }), "Chose “Yes”. The agent continued (now: Done).");
  assert.equal(t("xx", "kind.done"), "Done");
  assert.equal(t("zh-TW", "kind.done"), "完成");
});

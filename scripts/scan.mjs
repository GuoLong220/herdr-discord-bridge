// Fails if the working tree or any commit holds something private: a Discord token or
// webhook, an email, a home folder path, or a Discord ID that isn't one of the test fakes.
// node scripts/scan.mjs
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 1 << 28 });

const FAKE_IDS = new Set(["123456789012345678", "1234567890123456789"]);
const ALLOWED_EMAILS = /@users\.noreply\.github\.com$|^noreply@anthropic\.com$|@example\.(com|org)$/;

const RULES = [
  ["Discord bot token", /[MNO][A-Za-z\d_-]{23,27}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{27,40}/g],
  ["Discord webhook with token", /discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d+\/[A-Za-z\d_-]{20,}/g],
  ["email", /[A-Za-z\d._%+-]+@[A-Za-z\d-]+(?:\.[A-Za-z\d-]+)*\.[A-Za-z]{2,}/g, (m) => !ALLOWED_EMAILS.test(m)],
  ["home folder", /\/Users\/[A-Za-z\d._-]+|\/home\/[A-Za-z\d._-]+|[A-Z]:\\Users\\[A-Za-z\d._-]+/g, (m) => !/\/(?:you|me|runner|<[^>]*>)$/.test(m)],
  ["Discord ID", /(?<![\d.])\d{17,20}(?![\d.])/g, (m) => !FAKE_IDS.has(m) && !/^9+$/.test(m)],
];

function scan(where, text) {
  const hits = [];
  for (const [name, re, keep = () => true] of RULES) {
    for (const m of text.matchAll(re)) if (keep(m[0])) hits.push(`${where}: ${name}`);
  }
  return hits;
}

const blobs = new Map(); // blob id -> a path it appeared at
for (const line of git("rev-list", "--all", "--objects").split("\n")) {
  const [id, ...path] = line.split(" ");
  if (id && path.length) blobs.set(id, path.join(" "));
}
const hits = [];
for (const [id, path] of blobs) {
  if (git("cat-file", "-t", id).trim() !== "blob" || /\.(png|jpe?g|webp|gif)$/i.test(path)) continue;
  hits.push(...scan(`${path} (${id.slice(0, 7)})`, git("cat-file", "-p", id)));
}
for (const path of git("ls-files", "--cached", "--others", "--exclude-standard").split("\n").filter(Boolean)) {
  if (/\.(png|jpe?g|webp|gif)$/i.test(path)) continue;
  hits.push(...scan(path, readFileSync(path, "utf8")));
}
for (const msg of git("log", "--all", "--format=%H %an <%ae> %cn <%ce>%n%B").split("\n")) hits.push(...scan("commit metadata", msg));
hits.push(...scan("tag messages", git("for-each-ref", "--format=%(taggername) %(taggeremail) %(contents)", "refs/tags")));

const unique = [...new Set(hits)];
if (unique.length) {
  console.error(unique.join("\n"));
  process.exit(1);
}
console.log(`scan: clean (${blobs.size} objects, working tree, commit metadata)`);

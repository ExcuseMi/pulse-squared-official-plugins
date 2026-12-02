// node --test test/*.test.mjs  (runs github_notifications/index.js in a vm with stubs of the app's plugin API)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const dir = new URL("../github_notifications/", import.meta.url);
const code = fs.readFileSync(new URL("index.js", dir), "utf8");

// The en strings of manifest.yaml (the "  en:" block, "    key: value" lines).
function enStrings() {
  const out = {};
  let inEn = false;
  for (const line of fs.readFileSync(new URL("manifest.yaml", dir), "utf8").split("\n")) {
    if (/^  en:\s*$/.test(line)) { inEn = true; continue; }
    if (inEn && !/^    \S/.test(line)) break;
    if (inEn) { const m = /^    ([\w.]+): (.*)$/.exec(line); if (m) out[m[1]] = m[2].replace(/^"(.*)"$/, "$1"); }
  }
  return out;
}
const EN = enStrings();
const DEFAULTS = { token: "test-token", participating: true, skip_repos: "" };
const SOURCE_IDS = ["reviews", "updates", "ci"];

function plugin(settings = {}, store = {}) {
  const h = { timers: [], handlers: {}, sent: [], logs: [], requests: [], responses: [], skips: [], store };
  const ctx = {
    settings: { ...DEFAULTS, ...settings },
    storage: { get: (k) => (k in store ? JSON.parse(JSON.stringify(store[k])) : undefined), set: (k, v) => { store[k] = JSON.parse(JSON.stringify(v)); }, remove: (k) => { delete store[k]; }, keys: () => Object.keys(store) },
    t: (k, args) => String(EN[k] ?? k).replace(/\{(\w+)\}/g, (_, a) => String(args?.[a])),
    log: (s) => h.logs.push(s),
    watch: { notify: (title, message, opts) => h.sent.push({ title, message, ...opts }) },
    sources: {
      skipped: (source, reason) => h.skips.push({ source, reason }),
      setup: (source) => (SOURCE_IDS.includes(source) ? { on: true, remindOn: "watch", wait: 0, fields: {} } : null),
    },
    every: (m, fn) => h.timers.push({ m, fn }),
    on: (k, fn) => { h.handlers[k] = fn; },
    fetch: async (url, init) => {
      h.requests.push({ url, init });
      const r = h.responses.shift();
      if (!r) throw new Error("no response queued");
      return { status: r.status, ok: r.status >= 200 && r.status < 300, headers: r.headers || {}, json: async () => r.body, text: async () => JSON.stringify(r.body) };
    },
    Date: { now: () => h.now },
  };
  h.now = 1_000_000_000_000;
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  h.poll = async () => { await h.timers[0].fn(); await new Promise((r) => setImmediate(r)); };
  h.reply = (status, body, headers) => h.responses.push({ status, body, headers });
  h.later = (s) => { h.now += s * 1000; };
  return h;
}

function n(id, updated, extra = {}) {
  return { id: String(id), reason: "mention", updated_at: updated, subject: { title: "Fix the thing " + id, url: "https://api.github.com/repos/acme/widgets/pulls/" + id, type: "PullRequest" }, repository: { name: "widgets", full_name: "acme/widgets" }, ...extra };
}

test("registers a 15 minute timer and the connection event", () => {
  const h = plugin();
  assert.equal(h.timers.length, 1);
  assert.equal(h.timers[0].m, 15);
  assert.ok(h.handlers.WATCH_CONNECTION_CHANGED);
});

test("first run records and sends nothing", async () => {
  const h = plugin();
  h.reply(200, [n(1, "2026-12-01T10:00:00Z"), n(2, "2026-12-01T11:00:00Z")], { "last-modified": "Tue, 01 Dec 2026 11:00:00 GMT", "x-poll-interval": "60" });
  await h.poll();
  assert.equal(h.sent.length, 0);
  assert.deepEqual(Object.keys(h.store.seen).sort(), ["1", "2"]);
  assert.equal(h.store.mode, "participating");
  assert.equal(h.requests[0].init.headers["If-Modified-Since"], undefined);
  assert.match(h.requests[0].url, /participating=true/);
  assert.equal(h.requests[0].init.method, undefined); // GET only: nothing is marked read
});

test("parses title and text: repo short name with number, reason word with subject title", async () => {
  const h = plugin();
  h.reply(200, []);
  await h.poll();
  h.later(120);
  h.reply(200, [n(42, "2026-12-01T12:00:00Z", { reason: "review_requested", subject: { title: "Add a very long title that needs to be cut somewhere sensible for the watch", url: "https://api.github.com/repos/acme/a-really-long-repository-name/pulls/42" }, repository: { name: "a-really-long-repository-name", full_name: "acme/a-really-long-repository-name" } })]);
  await h.poll();
  assert.equal(h.sent.length, 1);
  const s = h.sent[0];
  assert.ok(s.title.endsWith(" #42"), s.title);
  assert.ok(s.title.length <= 20, s.title);
  assert.ok(s.message.startsWith("Review: Add a very long"), s.message);
  assert.ok(s.message.length <= 60, s.message);
  assert.equal(s.kind, "message");
  assert.equal(s.app, "GitHub");
});

test("no number without an issue or pull url", async () => {
  const h = plugin();
  h.reply(200, []);
  await h.poll();
  h.later(120);
  h.reply(200, [n(7, "2026-12-01T12:00:00Z", { reason: "state_change", subject: { title: "v1.2.0", url: "https://api.github.com/repos/acme/widgets/releases/99" } })]);
  await h.poll();
  assert.equal(h.sent[0].title, "widgets");
  assert.equal(h.sent[0].message, "State: v1.2.0");
});

test("dedupes by thread id and updated_at; a new update of a thread is sent", async () => {
  const h = plugin();
  h.reply(200, [n(1, "2026-12-01T10:00:00Z")]);
  await h.poll();
  h.later(120);
  h.reply(200, [n(1, "2026-12-01T10:00:00Z"), n(2, "2026-12-01T11:00:00Z")]);
  await h.poll();
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].title, "widgets #2");
  h.later(120);
  h.reply(200, [n(1, "2026-12-01T10:00:00Z"), n(2, "2026-12-01T11:00:00Z")]);
  await h.poll();
  assert.equal(h.sent.length, 1);
  h.later(120);
  h.reply(200, [n(1, "2026-12-01T13:00:00Z"), n(2, "2026-12-01T11:00:00Z")]);
  await h.poll();
  assert.equal(h.sent.length, 2);
  assert.equal(h.sent[1].title, "widgets #1");
});

test("caps at 3 per poll, the newest, with a +N more summary", async () => {
  const h = plugin();
  h.reply(200, []);
  await h.poll();
  h.later(120);
  h.reply(200, [1, 2, 3, 4, 5, 6].map((i) => n(i, "2026-12-01T1" + i + ":00:00Z")));
  await h.poll();
  assert.equal(h.sent.length, 4);
  assert.deepEqual(h.sent.slice(0, 3).map((s) => s.title), ["widgets #4", "widgets #5", "widgets #6"]);
  assert.equal(h.sent[3].message, "+3 more");
});

test("304 sends If-Modified-Since, changes nothing and sends nothing", async () => {
  const h = plugin();
  h.reply(200, [n(1, "2026-12-01T10:00:00Z")], { "last-modified": "Tue, 01 Dec 2026 10:00:00 GMT" });
  await h.poll();
  const before = JSON.stringify(h.store.seen);
  h.later(120);
  h.reply(304, null, { "x-poll-interval": "60" });
  await h.poll();
  assert.equal(h.requests[1].init.headers["If-Modified-Since"], "Tue, 01 Dec 2026 10:00:00 GMT");
  assert.equal(h.sent.length, 0);
  assert.equal(JSON.stringify(h.store.seen), before);
});

test("respects X-Poll-Interval: no request before it passed", async () => {
  const h = plugin();
  h.reply(200, [], { "x-poll-interval": "300" });
  await h.poll();
  h.later(120);
  await h.handlers.WATCH_CONNECTION_CHANGED({ fields: { connected: true } });
  assert.equal(h.requests.length, 1);
  h.later(200);
  h.reply(304, null);
  await h.handlers.WATCH_CONNECTION_CHANGED({ fields: { connected: true } });
  assert.equal(h.requests.length, 2);
});

test("skips listed repos (owner/name or name) and reports it once per source, no titles", async () => {
  const h = plugin({ skip_repos: "acme/widgets, Gadgets" });
  h.reply(200, []);
  await h.poll();
  h.later(120);
  h.reply(200, [
    n(1, "2026-12-01T10:00:00Z"),
    n(2, "2026-12-01T10:00:00Z", { repository: { name: "gadgets", full_name: "other/gadgets" } }),
    n(3, "2026-12-01T10:00:00Z", { repository: { name: "tools", full_name: "acme/tools" } }),
    n(4, "2026-12-01T10:00:00Z", { reason: "ci_activity" }),
  ]);
  await h.poll();
  assert.deepEqual(h.sent.map((s) => s.title), ["tools #3"]);
  assert.deepEqual(h.skips, [{ source: "reviews", reason: "skipped repo" }, { source: "ci", reason: "skipped repo" }]);
  assert.ok(h.skips.every((s) => !/Fix the thing|widgets|gadgets/.test(s.reason)));
});

test("each reason lands in its source", async () => {
  const h = plugin();
  h.reply(200, []);
  await h.poll();
  h.later(120);
  const want = {
    review_requested: "reviews", mention: "reviews", team_mention: "reviews", assign: "reviews",
    comment: "updates", author: "updates", state_change: "updates", subscribed: "updates", security_alert: "updates", manual: "updates",
    ci_activity: "ci",
  };
  let i = 0;
  for (const [reason, source] of Object.entries(want)) {
    i++;
    h.later(120);
    h.reply(200, [n(i, "2026-12-01T10:00:00Z", { reason })]);
    await h.poll();
    assert.equal(h.sent.length, i, reason);
    assert.equal(h.sent[i - 1].source, source, reason);
  }
});

test("sets a stable key per thread update; caps and +N more per source", async () => {
  const h = plugin();
  h.reply(200, []);
  await h.poll();
  h.later(120);
  h.reply(200, [
    ...[1, 2, 3, 4].map((i) => n(i, "2026-12-01T1" + i + ":00:00Z")),
    ...[5, 6, 7, 8, 9].map((i) => n(i, "2026-12-01T1" + i + ":00:00Z", { reason: "comment" })),
  ]);
  await h.poll();
  const reviews = h.sent.filter((s) => s.source === "reviews");
  const updates = h.sent.filter((s) => s.source === "updates");
  assert.deepEqual(reviews.map((s) => s.title), ["widgets #2", "widgets #3", "widgets #4", "GitHub"]);
  assert.equal(reviews[3].message, "+1 more");
  assert.deepEqual(updates.map((s) => s.title), ["widgets #7", "widgets #8", "widgets #9", "GitHub"]);
  assert.equal(updates[3].message, "+2 more");
  assert.equal(reviews[0].key, "2@2026-12-01T12:00:00Z");
  assert.ok(h.sent.every((s) => typeof s.key === "string" && s.key));
  assert.equal(new Set(h.sent.map((s) => s.key)).size, h.sent.length);
  assert.equal(h.skips.length, 0);
});

test("no token: no request; the token is never logged", async () => {
  const h = plugin({ token: "" });
  await h.poll();
  assert.equal(h.requests.length, 0);
  const h2 = plugin({ token: "ghp_secret" });
  h2.reply(401, { message: "Bad credentials" });
  await h2.poll();
  assert.ok(h2.logs.every((l) => !l.includes("ghp_secret")));
  assert.equal(h2.requests[0].init.headers.Authorization, "Bearer ghp_secret");
});

test("switching participating records again without sending", async () => {
  const store = {};
  const h = plugin({}, store);
  h.reply(200, [n(1, "2026-12-01T10:00:00Z")]);
  await h.poll();
  const h2 = plugin({ participating: false }, store);
  h2.now = h.now + 120_000;
  h2.reply(200, [n(1, "2026-12-01T10:00:00Z"), n(9, "2026-12-01T11:00:00Z")]);
  await h2.poll();
  assert.equal(h2.sent.length, 0);
  assert.doesNotMatch(h2.requests[0].url, /participating/);
  assert.equal(store.mode, "all");
});

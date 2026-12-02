// GitHub notifications on the watch. Read only: GET /notifications, never a PATCH or PUT (nothing is marked read).
// Polls every 15 minutes (the app's shortest timer) and when the watch connects (the app's start, a reconnect),
// never sooner than GitHub's X-Poll-Interval, with If-Modified-Since so an unchanged list is a free 304.
// Storage: "seen" {thread id: updated_at}, "mode" (what the first, silent run recorded), "lastModified", "next".
const API = "https://api.github.com/notifications";
const MAX_SENT = 3;
const TITLE_MAX = 20;
const TEXT_MAX = 60;
const SEEN_MAX = 200;
const MIN_POLL_S = 60;
const REVIEWS = ["review_requested", "mention", "team_mention", "assign"];
// Sources in manifest order; the person switches each one on or off in the app.
const SOURCES = ["reviews", "updates", "ci"];

function get(key, fallback) { const v = storage.get(key); return v === undefined ? fallback : v; }

function words(text) {
  return String(text || "").split(",").map((s) => s.trim().toLowerCase()).filter((s) => s);
}

// Cut at a word when that keeps at least half of it, else at the limit.
function cut(text, max) {
  const s = String(text || "").trim().replace(/\s+/g, " ");
  if (s.length <= max) return s;
  const head = s.slice(0, max);
  const space = s[max] === " " ? max : head.lastIndexOf(" ");
  return (space >= max / 2 ? head.slice(0, space) : head).replace(/[ ,;:\-]+$/, "");
}

// The issue or pull request number from subject.url (.../issues/12, .../pulls/12), else null.
function number(n) {
  const m = /\/(?:issues|pulls)\/(\d+)$/.exec(String((n.subject && n.subject.url) || ""));
  return m ? m[1] : null;
}

function sourceOf(n) {
  const r = String(n.reason || "");
  return REVIEWS.includes(r) ? "reviews" : r === "ci_activity" ? "ci" : "updates";
}

// Our own filter skipped some of this source's items: tell the app once per check, no titles.
function reportSkipped(source, reason) {
  if (typeof sources !== "undefined" && sources.skipped) sources.skipped(source, reason);
}

function skipped(n, skip) {
  const repo = n.repository || {};
  const full = String(repo.full_name || "").toLowerCase();
  const name = String(repo.name || "").toLowerCase();
  return skip.some((w) => w === full || w === name);
}

function titleOf(n) {
  const repo = String((n.repository && n.repository.name) || "GitHub");
  const num = number(n);
  if (!num) return cut(repo, TITLE_MAX);
  const tail = " #" + num;
  return cut(repo, Math.max(1, TITLE_MAX - tail.length)) + tail;
}

function textOf(n) {
  const r = String(n.reason || "");
  const key = ["review_requested", "mention", "assign", "team_mention", "author", "comment", "ci_activity", "state_change", "security_alert"].includes(r) ? r : "other";
  const subject = String((n.subject && n.subject.title) || "");
  return cut(t("word_" + key) + ": " + subject, TEXT_MAX);
}

async function poll(why) {
  const token = String(settings.token || "").trim();
  if (!token) { log("no token set"); return; }
  const now = Date.now();
  if (now < get("next", 0)) return;
  const mode = settings.participating === false ? "all" : "participating";
  const headers = {
    Accept: "application/vnd.github+json",
    Authorization: "Bearer " + token,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "pulse-squared-plugin",
  };
  const primed = get("mode", null) === mode;
  const since = primed ? get("lastModified", null) : null;
  if (since) headers["If-Modified-Since"] = since;
  let r;
  try {
    r = await fetch(API + "?per_page=50" + (mode === "participating" ? "&participating=true" : ""), { headers });
  } catch (e) {
    log("check failed: " + e.message);
    return;
  }
  const interval = Math.max(MIN_POLL_S, Number(r.headers["x-poll-interval"]) || MIN_POLL_S);
  let next = now + interval * 1000;
  if (r.status === 304) { storage.set("next", next); log("checked (" + why + "): nothing new"); return; }
  if (!r.ok) {
    // Over the rate limit: wait for its reset.
    if ((r.status === 403 || r.status === 429) && r.headers["x-ratelimit-remaining"] === "0") {
      next = Math.max(next, (Number(r.headers["x-ratelimit-reset"]) || 0) * 1000);
    }
    storage.set("next", next);
    log("check failed: http " + r.status + (r.status === 401 ? " (token refused)" : ""));
    return;
  }
  let list;
  try { list = await r.json(); } catch (e) { list = null; }
  if (!Array.isArray(list)) { storage.set("next", next); log("check failed: not a list"); return; }
  const seen = primed ? get("seen", {}) : {};
  const fresh = list.filter((n) => n && n.id && n.updated_at && seen[n.id] !== n.updated_at);
  for (const n of fresh) seen[n.id] = n.updated_at;
  // Keep the threads of this answer and the newest others, SEEN_MAX in all.
  const kept = {};
  for (const n of list) if (n && n.id && n.updated_at) kept[n.id] = n.updated_at;
  Object.keys(seen).filter((k) => !(k in kept)).sort((a, b) => (seen[b] > seen[a] ? 1 : seen[b] < seen[a] ? -1 : 0)).slice(0, Math.max(0, SEEN_MAX - Object.keys(kept).length)).forEach((k) => { kept[k] = seen[k]; });
  storage.set("seen", kept);
  storage.set("next", next);
  if (r.headers["last-modified"]) storage.set("lastModified", r.headers["last-modified"]);
  if (!primed) {
    storage.set("mode", mode);
    log("first check: " + list.length + " recorded, nothing sent");
    return;
  }
  const skip = words(settings.skip_repos);
  const send = fresh.filter((n) => !skipped(n, skip))
    .sort((a, b) => (a.updated_at > b.updated_at ? 1 : a.updated_at < b.updated_at ? -1 : 0));
  const skippedIn = {};
  for (const n of fresh) if (skipped(n, skip)) skippedIn[sourceOf(n)] = true;
  log("checked (" + why + "): " + list.length + " unread, " + fresh.length + " updated, " + send.length + " to send");
  // At most MAX_SENT per source, the newest, plus a "+N more" line in that source.
  for (const source of SOURCES) {
    if (skippedIn[source]) reportSkipped(source, "skipped repo");
    const items = send.filter((n) => sourceOf(n) === source);
    const shown = items.slice(-MAX_SENT);
    for (const n of shown) {
      watch.notify(titleOf(n), textOf(n), { source, key: n.id + "@" + n.updated_at, kind: "message", app: t("app"), reason: "GitHub " + String(n.reason || "notification").replace(/_/g, " ") });
    }
    const more = items.length - shown.length;
    if (more > 0) {
      const last = shown[shown.length - 1];
      watch.notify(t("app"), t("more", { count: more }), { source, key: "more:" + source + "@" + last.id + "@" + last.updated_at, kind: "message", app: t("app"), reason: "more GitHub notifications" });
    }
  }
}

every(15, () => poll("timer"));
on("WATCH_CONNECTION_CHANGED", (e) => { if (e.fields && e.fields.connected === true) poll("watch connected"); });

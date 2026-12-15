// node --test test/*.test.mjs  (runs stress/index.js in a vm with stubs of the app's plugin API)
// Made-up data only: a person who sleeps 23:00 to 07:00 at 55 bpm, sits still by day at 70 and on the couch in the
// evening at 80, with a few steps an hour. Runs in UTC on 2026-03-10; the last test runs this file again in other zones
// and on the days the clocks change (STRESS_TZ, STRESS_DAY).
process.env.TZ = process.env.STRESS_TZ || "UTC";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const dir = new URL("../stress/", import.meta.url);
const code = fs.readFileSync(new URL("index.js", dir), "utf8");
const MANIFEST = fs.readFileSync(new URL("manifest.yaml", dir), "utf8");

function strings(tag) {
  const out = {};
  let inside = false;
  for (const line of MANIFEST.split("\n")) {
    if (line === "  " + tag + ":") { inside = true; continue; }
    if (inside && !/^    \S/.test(line)) break;
    if (inside) { const m = /^    ([\w.]+): (".*")$/.exec(line); if (m) out[m[1]] = JSON.parse(m[2]); }
  }
  return out;
}
const EN = strings("en");
const NL = strings("nl");

const p2 = (n) => String(n).padStart(2, "0");
const DAY = process.env.STRESS_DAY || "2026-03-10";
const addDays = (date, n) => new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10) + n)).toISOString().slice(0, 10);
const localDate = (ms) => { const d = new Date(ms); return d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate()); };
// Local wall time to epoch ms.
const at = (h, m = 0, date = DAY) => new Date(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), h, m).getTime();

// The made-up person's usual heart rate at a minute of the day: asleep, by day, on the couch. A small wobble of -2 to +2.
function usual(min) {
  const h = Math.floor(min / 60);
  return (h < 7 || h >= 23 ? 55 : h >= 19 ? 80 : 70) + ((min / 2) % 5) - 2;
}
// days days up to `to` (to included, until `until` minutes into it): heart rate every 2 min, hours with 40 steps by
// day and none asleep, nights 23:00 to 07:00 with HRV 40. change(date, min, bpm) and steps(date, hour, steps) alter it.
function person({ days = 15, to = DAY, until = 1440, change, steps, night } = {}) {
  const data = { heart_rate: [], hours: [], nights: [], workouts: [] };
  for (let i = days - 1; i >= 0; i--) {
    const date = addDays(to, -i);
    const end = i === 0 ? until : 1440;
    for (let m = 0; m < end; m += 2) {
      let bpm = usual(m);
      if (change) bpm = change(date, m, bpm);
      if (bpm) data.heart_rate.push({ time: date + "T" + p2(Math.floor(m / 60)) + ":" + p2(m % 60), bpm });
    }
    for (let h = 0; h * 60 < end; h++) {
      let s = h < 7 || h >= 23 ? 0 : 40;
      if (steps) s = steps(date, h, s);
      data.hours.push({ start: date + "T" + p2(h) + ":00", steps: s, kcal: 90 });
    }
    // The night that ends on date (fell asleep the evening before), known once woken up.
    if (end >= 7 * 60) {
      const n = { date, fellAsleep: addDays(date, -1) + "T23:00", wokeUp: date + "T07:00", totalMin: 480, hrv: 40, stages: [], stagesConfirmed: false };
      data.nights.push(night ? night(date, n) : n);
    }
  }
  return data;
}

// The app's ui.show limits, as far as a plugin sees them.
function checkBlocks(b) {
  assert.ok(Array.isArray(b) && b.length <= 30, "at most 30 blocks");
  for (const x of b) {
    for (const k of ["text", "label", "sub", "title", "trailing"]) if (k in x) assert.ok(typeof x[k] === "string" && x[k].trim(), "blank " + k + " in " + JSON.stringify(x));
    if (x.type === "chart") {
      assert.ok(x.points.length <= 500, "at most 500 points");
      const ts = x.points.map((p) => p.t);
      assert.equal(new Set(ts).size, ts.length, "two points share a time in " + x.label);
    }
    if (x.type === "list") for (const i of x.items) assert.ok(i.title && String(i.title).trim(), "list item without title");
  }
}

const store = (o) => ({
  get: (k) => (k in o ? JSON.parse(JSON.stringify(o[k])) : undefined),
  set: (k, v) => { o[k] = JSON.parse(JSON.stringify(v)); },
  remove: (k) => { delete o[k]; }, keys: () => Object.keys(o),
});

function plugin(opts = {}) {
  const lang = opts.dutch ? NL : EN;
  const h = { now: opts.now ?? at(15), store: opts.store ?? {}, timers: [], handlers: {}, fired: [], facts: {}, factSets: 0, logs: [], shown: [], data: opts.data ?? {}, calls: [] };
  class FakeDate extends Date {
    constructor(...a) { if (a.length) super(...a); else super(h.now); }
    static now() { return h.now; }
  }
  const ctx = {
    Date: FakeDate,
    settings: {},
    storage: store(h.store),
    plugin: Object.freeze({ id: "js:stress", version: /^version: (.+)$/m.exec(MANIFEST)[1], watch: null }),
    t: (k, args) => {
      if (!(k in lang)) throw new Error("missing string " + k);
      return String(lang[k]).replace(/\{(\w+)\}/g, (_, a) => { if (args?.[a] === undefined) throw new Error("missing {" + a + "} for " + k); return String(args[a]); });
    },
    format: { time: (ms) => { const d = new Date(ms); return p2(d.getHours()) + ":" + p2(d.getMinutes()); }, date: (ms) => localDate(ms), number: (n) => String(n) },
    log: (s) => h.logs.push(s),
    facts: { set: (id, v, o) => { h.facts[id] = { value: v, ...(o || {}) }; h.factSets++; } },
    triggers: { fire: (id, f) => { if (h.fireThrows) throw new Error(h.fireThrows); h.fired.push({ id, f: JSON.parse(JSON.stringify(f)) }); } },
    // The args of the routines that are on with stress_hour, as the app gives them (texts).
    routines: { uses: (id) => (id === "stress_hour" ? (opts.uses ?? [{ minutes: "15" }]) : []) },
    ui: { show: (b, o) => { checkBlocks(b); h.shown.push({ blocks: b, ...o }); } },
    history: async (kind, r) => {
      h.calls.push(kind);
      if (h.historyFails && h.historyFails(kind)) throw new Error("over the limit of history requests");
      const key = { hours: "start", heart_rate: "time", nights: "date" }[kind];
      const all = (h.data[kind] || []).filter((x) => kind !== "nights" || x.wokeUp <= localIso(h.now));
      if (kind === "workouts") return all.filter((w) => { const d = localDate(w.start); return d >= r.from && d <= r.to; });
      const out = all.filter((x) => { const v = String(x[key]).slice(0, r.from.length); return v >= r.from && v <= r.to; });
      if (out.length > 5000) throw new Error("over 5000 records");
      return out;
    },
    every: (m, fn) => h.timers.push({ m, fn }),
    on: (k, fn) => { h.handlers[k] = fn; },
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  h.ctx = ctx;
  h.tick = async () => { await h.timers[0].fn(); };
  h.read = async () => { await h.handlers.WATCH_HEALTH_READ_DONE({}); };
  h.blocks = () => h.shown[h.shown.length - 1].blocks;
  h.day = (date = DAY) => h.store["d:" + date];
  return h;
}
const localIso = (ms) => localDate(ms) + "T" + p2(new Date(ms).getHours()) + ":" + p2(new Date(ms).getMinutes());
const fns = plugin().ctx;

// ---------------- Stress minutes ----------------

test("evening on the couch at the usual evening heart rate gives no stress minutes", async () => {
  // At 23:00 the whole evening (19:00 to 23:00, still, 80 bpm against 70 by day) is in.
  const h = plugin({ now: at(23, 0), data: person({ until: 23 * 60 }) });
  await h.tick();
  const d = h.day();
  assert.equal(d.min, 0);
  for (const hr of [19, 20, 21, 22]) assert.equal(d.hours[hr], 0, "hour " + hr);
  assert.equal(h.fired.length, 0);
});

test("a still stretch well above the hour's usual heart rate counts, in its hour and the day", async () => {
  const h = plugin({ now: at(15, 50), data: person({ until: 15 * 60 + 50, change: (date, m, bpm) => (date === DAY && m >= 15 * 60 && m < 15 * 60 + 30 ? 88 : bpm) }) });
  await h.tick();
  const d = h.day();
  assert.equal(d.hours[15], 30);
  assert.equal(d.min, 30);
  assert.equal(d.hours[14], 0);
  const b = h.blocks();
  assert.equal(b[0].label, "Stress today");
  assert.equal(b[0].value, 30);
  assert.equal(b[0].sub, "This hour: 30 min");
});

test("a short raise (under 3 samples), a raise beyond 35 bpm (effort) and a raise in an evening hour at the evening's usual do not count", () => {
  const base = fns.baselines(Array.from({ length: 5 }, () => Array.from({ length: 24 }, (_, h) => Array.from({ length: 30 }, (_, i) => (h >= 19 ? 80 : 70) + (i % 5) - 2))));
  assert.equal(base[15].mid, 70);
  assert.equal(base[15].raise, 10);
  assert.equal(base[20].mid, 80);
  const slots = (from, list) => list.map((bpm, i) => ({ m: fns.minutesOf(DAY) + from + 2 * i, len: 2, bpm, still: true }));
  assert.equal(fns.judgeDay(DAY, slots(15 * 60, [70, 85, 85, 70, 70]), base).min, 0);
  assert.equal(fns.judgeDay(DAY, slots(15 * 60, [70, 85, 85, 85, 70]), base).min, 6);
  assert.equal(fns.judgeDay(DAY, slots(15 * 60, [70, 110, 110, 110, 70]), base).min, 0);
  assert.equal(fns.judgeDay(DAY, slots(20 * 60, [85, 85, 85, 85]), base).min, 0);
});

test("walking hours, the 10 min after them, workouts and sleep are not still; kcal is not used", () => {
  const day0 = fns.minutesOf(DAY);
  const samples = Array.from({ length: 720 }, (_, i) => ({ time: DAY + "T" + p2(Math.floor(i / 30)) + ":" + p2((i % 30) * 2), bpm: 90 }));
  const hours = Array.from({ length: 24 }, (_, h) => ({ start: DAY + "T" + p2(h) + ":00", steps: h === 12 ? 2500 : 40, kcal: h === 16 ? 400 : 80 }));
  const workouts = [{ start: at(17), end: at(17, 30) }];
  const sleeps = [[day0 - 60, day0 + 7 * 60]];
  const { slots } = fns.stillDay({ date: DAY, samples, hours, workouts, sleeps });
  const still = (h, m) => slots.find((s) => s.m === day0 + h * 60 + m).still;
  assert.equal(still(3, 0), false, "asleep");
  assert.equal(still(12, 30), false, "walking hour");
  assert.equal(still(11, 56), false, "just before the walking hour");
  assert.equal(still(13, 4), false, "recovery");
  assert.equal(still(13, 10), true);
  assert.equal(still(16, 30), true, "high kcal but few steps is still");
  assert.equal(still(17, 36), false, "after the workout");
  assert.equal(still(17, 40), true);
});

test("learning: with too few days of still heart rate nothing shows and nothing fires", async () => {
  const h = plugin({ now: at(15, 50), data: person({ days: 3, until: 15 * 60 + 50, change: (date, m, bpm) => (date === DAY && m >= 15 * 60 ? 100 : bpm) }) });
  await h.tick();
  const d = h.day();
  assert.equal(d.min, null);
  assert.equal(d.learn, true);
  assert.ok(d.hours.every((x) => x === null));
  const b = h.blocks();
  assert.equal(b[0].value, "-");
  assert.equal(b[0].sub, EN.learning);
  assert.ok(b.find((x) => x.label === "Stress minutes per hour").points.every((p) => p.y === null));
  assert.equal(h.fired.length, 0);
  assert.equal(h.facts.hour_stress.value, 0);
});

test("without the night from the watch the morning is not still (it may be sleep) and stays out of the baseline", async () => {
  const data = person({ until: 10 * 60, change: (date, m, bpm) => (date === DAY && m >= 8 * 60 && m < 9 * 60 ? 90 : bpm) });
  data.nights = data.nights.filter((n) => n.date !== DAY);
  const h = plugin({ now: at(10), data });
  await h.tick();
  assert.equal(h.day().hours[8], null);
  assert.deepEqual(h.day().b.slice(0, 12).map((x) => x.length), new Array(12).fill(0));
  data.nights.push({ date: DAY, fellAsleep: addDays(DAY, -1) + "T23:00", wokeUp: DAY + "T07:00", totalMin: 480, stages: [] });
  await h.tick();
  assert.equal(h.day().hours[8], 60);
});

// ---------------- Night check ----------------

function nightData(lastNight) {
  // 14 nights at 55 bpm (53 to 57 with the wobble, so 55 as the lowest 30 min), the last at lastNight.
  const last = (date, m) => (date === DAY && m < 7 * 60) || (date === addDays(DAY, -1) && m >= 23 * 60);
  return person({ until: 9 * 60, change: (date, m, bpm) => (last(date, m) ? lastNight + ((m / 2) % 5) - 2 : bpm) });
}

test("night check: higher, normal and lower than the last 14 nights, with the difference", async () => {
  for (const [hr, verdict, diff] of [[62, "higher", 7], [56, "normal", 1], [49, "lower", -6]]) {
    const h = plugin({ now: at(9), data: nightData(hr) });
    await h.tick();
    const n = h.store.night;
    assert.equal(n.date, DAY);
    assert.equal(n.hrCheck.usual, 55);
    assert.equal(n.hrCheck.verdict, verdict, "at " + hr);
    assert.equal(n.hrCheck.diff, diff);
    assert.equal(h.facts.night_hr_higher.value, verdict === "higher");
    const list = h.blocks().find((x) => x.type === "list");
    assert.equal(list.label, "Last night");
    assert.equal(list.items[0].sub, "Usual: 55 bpm");
    assert.equal(list.items[0].trailing, hr + " bpm, " + (verdict === "normal" ? "normal" : Math.abs(diff) + " bpm " + verdict + " than usual"));
    assert.ok(h.logs.some((l) => l === "Stress: night check " + DAY + ": heart rate " + verdict + ", HRV normal"), h.logs.join("\n"));
  }
});

test("night check: the sleeping heart rate is the lowest 30 min asleep; fewer than 5 nights before is learning", () => {
  const night = { fellAsleep: DAY + "T00:00", wokeUp: DAY + "T06:00" };
  const s = Array.from({ length: 180 }, (_, i) => ({ time: DAY + "T" + p2(Math.floor(i / 30)) + ":" + p2((i % 30) * 2), bpm: i >= 60 && i < 80 ? 48 : i === 10 ? 30 : 60 }));
  assert.equal(fns.sleepingRate(s, night), 48);
  assert.equal(fns.againstUsual(60, [55, 56, 54, 55], 3), null);
  assert.equal(fns.againstUsual(60, [55, 56, 54, 55, 55], 3).verdict, "higher");
});

test("night check: HRV shows only when the watch gave it", async () => {
  const data = nightData(55);
  for (const n of data.nights) delete n.hrv;
  const h = plugin({ now: at(9), data });
  await h.tick();
  const list = h.blocks().find((x) => x.type === "list");
  assert.equal(list.items.length, 1);
  assert.equal(h.store.night.hrvCheck, null);
  const h2 = plugin({ now: at(9), data: person({ until: 9 * 60, night: (date, n) => ({ ...n, hrv: date === DAY ? 25 : 40 }) }) });
  await h2.tick();
  const l2 = h2.blocks().find((x) => x.type === "list");
  assert.equal(l2.items[1].title, "Heart rate variability");
  assert.equal(l2.items[1].trailing, "25 ms, 15 ms lower than usual");
});

// ---------------- For routines ----------------

test("stress_hour fires once an hour holds N stress minutes, once per hour and N, tagged with N; facts set; nothing sent", async () => {
  const change = (date, m, bpm) => (date === DAY && m >= 15 * 60 && m < 15 * 60 + 40 ? 88 : bpm);
  const h = plugin({ now: at(15, 10), data: person({ until: 15 * 60 + 10, change }), uses: [{ minutes: "15" }, { minutes: "30" }] });
  await h.tick();
  assert.equal(h.fired.length, 0);
  assert.equal(h.facts.hour_stress.value, 10);
  assert.equal(h.facts.hour_stress.validMinutes, 70, "the rest of the hour and 20 min");
  h.now = at(15, 20);
  h.data = person({ until: 15 * 60 + 20, change });
  await h.read();
  assert.deepEqual(h.fired, [{ id: "stress_hour", f: { key: DAY + "T15/15", attrs: { minutes: ["15"] }, values: { minutes: 20 } } }]);
  assert.equal(h.facts.hour_stress.value, 20);
  h.now = at(15, 40);
  h.data = person({ until: 15 * 60 + 40, change });
  await h.tick();
  assert.deepEqual(h.fired.map((f) => f.f.key), [DAY + "T15/15", DAY + "T15/30"]);
  h.now = at(15, 55);
  await h.tick();
  assert.equal(h.fired.length, 2, "once per hour and N");
  // The next hour starts at 0; the hour before still fires in its first 20 min when its samples come late.
  h.now = at(16, 5);
  const sets = h.factSets;
  await h.tick();
  assert.equal(h.facts.hour_stress.value, 0);
  assert.equal(h.factSets, sets + 1, "a new hour sets the fact again");
  // A new day sets night_hr_higher again even when its value is the same, so it never runs out.
  h.now = at(0, 10, addDays(DAY, 1));
  await h.tick();
  assert.equal(h.facts.night_hr_higher.value, false);
  assert.equal(h.facts.night_hr_higher.validMinutes, 1430 + 20);
  assert.equal(h.fired.length, 2);
  assert.ok(!("watch" in h.ctx) || !h.ctx.watch, "the plugin has no watch actions");
  assert.ok(h.logs.includes("Stress: 15 stress minutes in the hour from 15:00: fired"), h.logs.join("\n"));
});

test("stress_hour: late samples fire for the hour before in the first 20 min; no routine, no fire", async () => {
  const change = (date, m, bpm) => (date === DAY && m >= 14 * 60 + 30 && m < 15 * 60 ? 88 : bpm);
  const h = plugin({ now: at(15, 10), data: person({ until: 15 * 60 + 10, change }) });
  await h.tick();
  assert.deepEqual(h.fired.map((f) => f.f.key), [DAY + "T14/15"]);
  const none = plugin({ now: at(15, 10), data: person({ until: 15 * 60 + 10, change }), uses: [] });
  await none.tick();
  assert.equal(none.fired.length, 0);
});

test("a refused trigger or history request still shows the page and is logged; facts are set on change only", async () => {
  const change = (date, m, bpm) => (date === DAY && m >= 15 * 60 ? 88 : bpm);
  const h = plugin({ now: at(15, 30), data: person({ until: 15 * 60 + 30, change }) });
  h.fireThrows = "not allowed";
  await h.tick();
  assert.ok(h.logs.some((l) => l.startsWith("Stress: stress_hour 15 refused: not allowed")));
  assert.equal(h.shown.length, 1);
  const sets = h.factSets;
  await h.tick();
  assert.equal(h.factSets, sets);
  h.historyFails = (k) => k === "heart_rate";
  await h.tick();
  assert.ok(h.logs.some((l) => /timer run failed: over the limit/.test(l)));
  assert.equal(h.shown.length, 3);
});

// ---------------- Runs, storage, manifest ----------------

test("first run scores today and the 14 days before in parts of at most 5000 records; later runs only today and yesterday", async () => {
  const h = plugin({ now: at(15), data: person({ days: 31, until: 15 * 60 }) });
  await h.handlers.PLUGIN_STARTED({});
  assert.equal(Object.keys(h.store).filter((k) => k.startsWith("d:")).length, 16);
  assert.ok(h.calls.filter((k) => k === "heart_rate").length >= 4);
  h.calls.length = 0;
  h.now = at(15, 15);
  await h.tick();
  assert.equal(Object.keys(h.store).filter((k) => k.startsWith("d:")).length, 30);
  h.calls.length = 0;
  h.now = at(15, 30);
  await h.tick();
  assert.deepEqual(h.calls.filter((k) => k === "heart_rate"), ["heart_rate"]);
});

test("the card: stress today, last night, stress per hour first; no energy anywhere", async () => {
  const h = plugin({ now: at(15), data: person({ until: 15 * 60 }) });
  await h.tick();
  const b = h.blocks();
  assert.equal(h.shown[0].today, true);
  assert.deepEqual([...b.slice(0, 3).map((x) => x.label)], ["Stress today", "Last night", "Stress minutes per hour"]);
  assert.ok(b.some((x) => x.label === "Stress minutes per day" && x.ranges.join() === "week,month"));
  assert.doesNotMatch(JSON.stringify(b) + MANIFEST, /energy|energie|hrRest|BODY_PROFILE/i);
});

test("manifest: beta, version 0.3.0, one trigger, two conditions on facts, a suggestion off until turned on, no settings", () => {
  assert.match(MANIFEST, /^version: 0\.3\.0$/m);
  assert.match(MANIFEST, /^beta: true$/m);
  assert.match(MANIFEST, /^spi: 0\.5\.0$/m);
  assert.doesNotMatch(MANIFEST, /^settings:/m);
  assert.doesNotMatch(MANIFEST, /stress_high|energy/);
  assert.match(MANIFEST, /- \{id: hour_stress, type: number, unit: "min"/);
  assert.match(MANIFEST, /- \{id: night_hr_higher, type: bool/);
  assert.match(MANIFEST, /- \{id: stress_hour_above, fact: hour_stress, op: gt,[^]*?params: \[\{id: n, type: number/);
  assert.match(MANIFEST, /- \{id: night_hr_higher, fact: night_hr_higher, name: c_night/);
  assert.match(MANIFEST, /- id: stress_hour\n      group: health\n      shape: event\n[^]*?params: \[\{id: minutes, type: duration, picks: \[10, 15, 20, 30\][^\n]*match: plugin/);
  assert.match(MANIFEST, /trigger: \{key: stress_hour, args: \{minutes: 20\}\}\n        conditions: \[\{key: "app:sleep\/asleep", not: true\}/);
  assert.match(MANIFEST, /history: \[hours, heart_rate, nights, workouts\]/);
});

test("Dutch texts, the manifest's strings match and no em-dash", async () => {
  assert.deepEqual(Object.keys(EN).sort(), Object.keys(NL).sort());
  assert.ok(!MANIFEST.includes("\u2014") && !code.includes("\u2014"));
  for (const k of Object.keys(EN)) assert.deepEqual((EN[k].match(/\{\w+\}/g) || []).sort(), (NL[k].match(/\{\w+\}/g) || []).sort(), k);
  // Every key the code uses is in the strings.
  for (const m of code.matchAll(/\bt\("(\w+)"/g)) assert.ok(m[1] in EN, m[1]);
  const h = plugin({ now: at(9), data: nightData(62), dutch: true });
  await h.tick();
  const b = h.blocks();
  assert.equal(b[0].label, "Stress vandaag");
  assert.equal(b[1].items[0].trailing, "62 bpm, 7 bpm hoger dan gewoonlijk");
});

// Once, from the run in UTC: this file again in other zones, on the days the clocks change there.
if (!process.env.STRESS_TZ) {
  const file = fileURLToPath(import.meta.url);
  for (const [tz, day] of [["Europe/Amsterdam", "2026-03-10"], ["Europe/Amsterdam", "2026-03-29"], ["Europe/Amsterdam", "2026-10-25"],
    ["America/Los_Angeles", "2026-03-08"], ["Pacific/Auckland", "2026-04-05"], ["Asia/Kolkata", "2026-03-10"]]) {
    test("the whole file in " + tz + " on " + day, () => {
      const r = spawnSync(process.execPath, ["--test", "--test-reporter=dot", file], { env: { ...process.env, STRESS_TZ: tz, STRESS_DAY: day }, encoding: "utf8" });
      assert.equal(r.status, 0, r.stdout + r.stderr);
    });
  }
}

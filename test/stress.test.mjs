// node --test test/*.test.mjs  (runs stress/index.js in a vm with stubs of the app's plugin API)
// Made-up days only: a person with resting heart rate 60 and maximum 180 (reserve 120), a day and the nights before.
// Runs in UTC on 2026-03-10; the last test runs this file again in other zones and on the days the clocks change
// (STRESS_TZ, STRESS_DAY).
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
// The shipped defaults of manifest.yaml's settings.
const DEFAULTS = {};
for (const m of MANIFEST.matchAll(/  - key: (\w+)\n(?:    .*\n)*?    default: (.*)\n/g)) DEFAULTS[m[1]] = JSON.parse(m[2]);

const p2 = (n) => String(n).padStart(2, "0");
const DAY = process.env.STRESS_DAY || "2026-03-10";
const addDays = (date, n) => new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10) + n)).toISOString().slice(0, 10);
const localDate = (ms) => { const d = new Date(ms); return d.getFullYear() + "-" + p2(d.getMonth() + 1) + "-" + p2(d.getDate()); };
// Local wall time to epoch ms.
const at = (h, m = 0, date = DAY) => new Date(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), h, m).getTime();
const hhmm = (h, m, date = DAY) => date + "T" + p2(h) + ":" + p2(m);

// Heart rate samples every `every` min (2) from h0:m0 for `min` minutes at bpm.
function samples(h0, m0, min, bpm, date = DAY, every = 2) {
  const out = [];
  for (let i = 0; i < min; i += every) {
    const t = h0 * 60 + m0 + i;
    out.push({ time: date + "T" + p2(Math.floor(t / 60)) + ":" + p2(t % 60), bpm: typeof bpm === "function" ? bpm(i) : bpm });
  }
  return out;
}
// Still hours (100 steps, 80 kcal) from 0 to 23, with some changed (null: no record for that hour).
function hours(changes = {}, date = DAY) {
  return Array.from({ length: 24 }, (_, h) => (changes[h] === null ? null : { start: date + "T" + p2(h) + ":00", steps: 100, kcal: 80, ...(changes[h] || {}) })).filter(Boolean);
}

// The app's ui.show limits, as far as a plugin sees them.
function checkBlocks(b) {
  assert.ok(Array.isArray(b) && b.length <= 30, "at most 30 blocks");
  for (const x of b) {
    for (const k of ["text", "label", "sub", "title"]) if (k in x) assert.ok(typeof x[k] === "string" && x[k].trim(), "blank " + k + " in " + JSON.stringify(x));
    if (x.type === "chart") {
      for (const pts of x.series ? x.series.map((s) => s.points) : [x.points]) {
        assert.ok(pts.length <= 500, "at most 500 points");
        const ts = pts.map((p) => p.t);
        assert.equal(new Set(ts).size, ts.length, "two points share a time in " + x.label);
      }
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
  const h = { now: opts.now ?? at(15), store: opts.store ?? {}, shared: opts.shared ?? {}, timers: [], handlers: {}, sent: [], logs: [], shown: [], data: opts.data ?? {}, calls: 0 };
  class FakeDate extends Date {
    constructor(...a) { if (a.length) super(...a); else super(h.now); }
    static now() { return h.now; }
  }
  const inRange = (key, r) => (x) => { const v = String(x[key]).slice(0, r.from.length); return v >= r.from && v <= r.to; };
  const ctx = {
    Date: FakeDate,
    settings: { ...DEFAULTS, ...(opts.settings || {}) },
    // As JsStorage: the instance's own store and storage.shared, one of all instances (pass the same opts.shared).
    storage: { ...store(h.store), shared: store(h.shared) },
    plugin: Object.freeze({ id: "js:stress", version: /^version: (.+)$/m.exec(MANIFEST)[1], watch: opts.watch ?? null }),
    t: (k, args) => {
      if (!(k in lang)) throw new Error("missing string " + k);
      return String(lang[k]).replace(/\{(\w+)\}/g, (_, a) => { if (args?.[a] === undefined) throw new Error("missing {" + a + "} for " + k); return String(args[a]); });
    },
    format: { time: (ms) => { const d = new Date(ms); return p2(d.getHours()) + ":" + p2(d.getMinutes()); }, date: (ms) => localDate(ms), number: (n) => String(n) },
    log: (s) => h.logs.push(s),
    context: () => ({ watches: opts.watches ?? [{ id: "w1", name: "Watch", model: "DW-H5600", connected: true, values: {}, profile: { birthDate: "1986-05-01" }, ...(opts.watchSettings ? { settings: opts.watchSettings } : {}) }], phone: opts.phone ?? {} }),
    watch: { notify: (title, message, o) => { if (h.notifyThrows) throw new Error(h.notifyThrows); h.sent.push({ title, message, ...o }); } },
    ui: { show: (b, o) => { checkBlocks(b); h.shown.push({ blocks: b, ...o }); } },
    history: async (kind, r) => {
      h.calls++;
      if (h.historyFails && h.historyFails(kind)) throw new Error("over the limit of history requests");
      const all = h.data[kind] || [];
      const key = { days: "date", nights: "date", hours: "start", heart_rate: "time", workouts: "start" }[kind];
      if (kind === "workouts") return all.filter((w) => { const d = localDate(w.start); return d >= r.from && d <= r.to; });
      return all.filter(inRange(key, r));
    },
    every: (m, fn) => h.timers.push({ m, fn }),
    on: (k, fn) => { h.handlers[k] = fn; },
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  h.ctx = ctx;
  h.tick = async () => { await h.timers[0].fn(); };
  h.read = async (e) => { await h.handlers.WATCH_HEALTH_READ_DONE(e || {}); };
  h.fire = async (k, e) => { await h.handlers[k](e || {}); };
  h.blocks = () => h.shown[h.shown.length - 1].blocks;
  return h;
}
const fns = plugin().ctx;

// ---------------- Scoring ----------------

test("reserve and levels: calm under 10 %, low, medium from 20 %, high from 35 %", () => {
  assert.equal(fns.reservePct(60, 60, 180), 0);
  assert.equal(fns.reservePct(50, 60, 180), 0);
  assert.equal(fns.reservePct(84, 60, 180), 20);
  assert.deepEqual([0, 9.9, 10, 19.9, 20, 34.9, 35, 80].map(fns.levelOf), [0, 0, 1, 1, 2, 2, 3, 3]);
});

test("maximum: age-predicted, raised to what was reached, else 190", () => {
  assert.equal(fns.maxHeartRate("1986-05-01", "2026-03-10", 0), 181); // 39: 208 - 27.3
  assert.equal(fns.maxHeartRate("1986-05-01", "2026-03-10", 186), 186);
  assert.equal(fns.maxHeartRate("1986-05-01", "2026-03-10", 250), 181); // implausible
  assert.equal(fns.maxHeartRate(null, DAY, 0), 190);
  assert.equal(fns.maxHeartRate(undefined, DAY, 175), 175);
});

test("R4 maximum: one spike of 219 raises it by at most 10", () => {
  assert.equal(fns.maxHeartRate("1986-05-01", "2026-03-10", 219), 191);
});

test("R5 resting heart rate: the middle of the 14 days before, the day's own only without those", () => {
  const days = [{ date: "2026-03-05", hrRest: 58 }, { date: "2026-03-07", hrRest: 62 }, { date: "2026-03-08", hrRest: 61 }];
  assert.equal(fns.restFor("2026-03-08", days), 60);
  assert.equal(fns.restFor("2026-03-10", days), 61);
  assert.equal(fns.restFor("2026-03-05", days), 58);
  assert.equal(fns.restFor("2026-03-10", []), null);
  // A day under load with a raised resting heart rate of its own is scored against the usual one.
  const usual = Array.from({ length: 10 }, (_, i) => ({ date: addDays("2026-03-10", -1 - i), hrRest: 58 }));
  const rest = fns.restFor("2026-03-10", [...usual, { date: "2026-03-10", hrRest: 68 }]);
  assert.equal(rest, 58);
  assert.equal(fns.levelOf(fns.reservePct(85, rest, 181)), 2, "85 bpm is medium against the usual 58");
});

test("stress minutes count a high heart rate while still, per hour", () => {
  // 10:00 to 10:30 at 110 bpm (42 %, high), 11:00 to 11:30 at 90 (25 %, medium), 12:00 to 12:30 at 70 (8 %, calm).
  const s = [...samples(10, 0, 30, 110), ...samples(11, 0, 30, 90), ...samples(12, 0, 30, 70)];
  const { day, slots } = fns.scoreDay({ date: DAY, samples: s, hours: hours(), rest: 60, max: 180 });
  assert.equal(day.hours[10], 30); // 15 samples of 2 min; the last of a stretch stands for the usual 2
  assert.equal(day.hours[11], 30);
  assert.equal(day.hours[12], 0);
  assert.equal(day.min, 60);
  assert.equal(slots[0].level, 3);
  assert.deepEqual(Array.from(day.lv), [30, 0, 30, 30]);
});

test("N2 an hour never holds more than 60 min; ':SS' times count", () => {
  const s = [...samples(10, 0, 60, 112), { time: DAY + "T11:08:30", bpm: 112 }];
  const { day } = fns.scoreDay({ date: DAY, samples: s, hours: hours(), rest: 60, max: 180 });
  assert.equal(day.hours[10], 60);
  assert.equal(day.hours[11], 10);
});

test("moving hours, the 15 min after them, workouts and sleep do not count", () => {
  const s = [...samples(9, 0, 60, 120), ...samples(10, 0, 30, 110), ...samples(14, 0, 60, 120), ...samples(1, 0, 60, 110)];
  const workouts = [{ start: at(14, 0), end: at(14, 40) }];
  const { day, slots } = fns.scoreDay({
    date: DAY, samples: s, hours: hours({ 9: { steps: 3000, kcal: 300 } }), workouts, sleeps: [[fns.minutesOf(hhmm(0, 0)), fns.minutesOf(hhmm(7, 0))]], rest: 60, max: 180,
  });
  assert.equal(day.hours[9], 0, "a moving hour");
  assert.equal(day.hours[1], 0, "asleep");
  assert.equal(day.hours[10], 14, "10:00 to 10:15 is after the moving hour");
  assert.ok(day.hours[14] > 0 && day.hours[14] <= 6, "the workout and 15 min after it: " + day.hours[14]);
  assert.equal(slots.find((x) => x.m === fns.minutesOf(hhmm(10, 10))).still, false);
  assert.equal(slots.find((x) => x.m === fns.minutesOf(hhmm(10, 16))).still, true);
});

test("an hour with high energy but few steps is not still (cycling)", () => {
  const { day } = fns.scoreDay({ date: DAY, samples: [...samples(16, 0, 60, 120), ...samples(18, 0, 10, 66)], hours: hours({ 16: { steps: 50, kcal: 400 } }), rest: 60, max: 180 });
  assert.equal(day.min, 0);
  assert.equal(day.hours[16], 0);
});

test("R3 without a resting heart rate or without samples the day is not known (null, not 0)", () => {
  assert.equal(fns.scoreDay({ date: DAY, samples: samples(10, 0, 30, 120), hours: hours(), rest: null, max: 180 }).day.min, null);
  assert.equal(fns.scoreDay({ date: DAY, samples: [], hours: hours(), rest: 60, max: 180 }).day.min, null);
});

// ---------------- Breathing prompt ----------------

function slotsOf(s, hs = hours()) { return fns.scoreDay({ date: DAY, samples: s, hours: hs, rest: 60, max: 180 }).slots; }

test("a prompt is due after 20 min of high stress while still, recent and without a gap", () => {
  const s = slotsOf(samples(14, 30, 24, 112));
  const now = fns.minutesOf(hhmm(14, 55));
  assert.deepEqual({ ...fns.promptDue(s, now, 20) }, { from: fns.minutesOf(hhmm(14, 34)), bpm: 112 });
  assert.equal(fns.promptDue(s, now, 30), null, "not long enough");
  assert.equal(fns.promptDue(s, fns.minutesOf(hhmm(15, 30)), 20), null, "too old");
  assert.equal(fns.promptDue(slotsOf(samples(14, 30, 24, (i) => (i === 10 ? 90 : 112))), now, 20), null, "one medium slot");
  assert.equal(fns.promptDue(slotsOf([...samples(14, 10, 10, 112), ...samples(14, 40, 14, 112)]), now, 20), null, "a gap");
});

test("R1 no prompt while the stretch's hour has no record yet (may be a walk)", () => {
  const upTo13 = hours(Object.fromEntries(Array.from({ length: 10 }, (_, i) => [14 + i, null])));
  const now = fns.minutesOf(hhmm(14, 56));
  assert.equal(fns.promptDue(slotsOf(samples(14, 30, 24, 112), upTo13), now, 20), null);
  assert.ok(fns.promptDue(slotsOf(samples(14, 30, 24, 112)), now, 20));
});

test("R6 the prompt's result: after 15 min, at least 3 samples, dropped from 3 bpm", () => {
  const atMin = fns.minutesOf(hhmm(14, 55));
  const one = slotsOf([{ time: hhmm(14, 58), bpm: 111 }]);
  assert.equal(fns.promptResult({ atMin, bpm: 112 }, one, atMin + 4), null, "one sample, too early");
  assert.equal(fns.promptResult({ atMin, bpm: 112 }, one, atMin + 20), null, "one sample");
  const lower = slotsOf(samples(14, 58, 10, 106));
  assert.equal(fns.promptResult({ atMin, bpm: 112 }, lower, atMin + 10), null, "15 min not over");
  assert.deepEqual({ ...fns.promptResult({ atMin, bpm: 112 }, lower, atMin + 16) }, { before: 112, after: 106, dropped: true });
  assert.equal(fns.promptResult({ atMin, bpm: 112 }, slotsOf(samples(14, 58, 10, 111)), atMin + 16).dropped, false, "1 bpm is no drop");
});

// ---------------- Morning check ----------------

function nightsAndDays(bad, day = DAY) {
  const nights = [], days = [];
  for (let i = 12; i >= 0; i--) {
    const date = addDays(day, -i);
    const isBad = i < bad;
    nights.push({ date, hrv: isBad ? 38 : 50 + (i % 3) * 2, heartRate: 55, stages: [], stagesConfirmed: false });
    days.push({ date, hrRest: isBad ? 64 : 58 + (i % 2) });
  }
  return { nights, days };
}

test("morning check: 2 days of low HRV and high resting heart rate give the advice", () => {
  const { nights, days } = nightsAndDays(2);
  const c = fns.morningCheck(nights, days, DAY);
  assert.equal(c.date, DAY);
  assert.equal(c.lowHrv, true);
  assert.equal(c.highRest, true);
  assert.equal(c.advice, true);
  assert.ok(c.hrvRange.low > 45 && c.hrvRange.high < 56, JSON.stringify(c.hrvRange));
});

test("morning check: 1 bad night is no advice; a normal night is neither low nor high", () => {
  assert.equal(fns.morningCheck(...Object.values(nightsAndDays(1)), DAY).advice, false);
  const c = fns.morningCheck(...Object.values(nightsAndDays(0)), DAY);
  assert.equal(c.lowHrv || c.highRest, false);
});

test("morning check: fewer than 7 nights before gives no range; an old last night gives nothing", () => {
  const { nights, days } = nightsAndDays(2);
  const c = fns.morningCheck(nights.slice(-5), days, DAY);
  assert.equal(c.hrvRange, null);
  assert.equal(c.advice, false);
  assert.equal(fns.morningCheck(nights.slice(0, 5), days, DAY), null);
});

test("B5 the resting series is hrRest only: the night's heart rate never stands in", () => {
  const nights = [], days = [];
  for (let i = 12; i >= 0; i--) {
    const date = addDays(DAY, -i);
    nights.push({ date, hrv: 50, heartRate: 66, stages: [], stagesConfirmed: false });
    if (i > 0) days.push({ date, hrRest: 58 + (i % 2) });
  }
  const c = fns.morningCheck(nights, days, DAY);
  assert.equal(c.highRest, false);
  assert.equal(c.rest, undefined);
});

// ---------------- Energy level ----------------

const night = (o = {}) => ({ date: DAY, totalMin: 480, rechargeLevel: 70, hrv: 50, hrvUsual: 50, stages: [], stagesConfirmed: false, ...o });
function energy(o) {
  const s = o.samples || [];
  const slots = fns.scoreDay({ date: DAY, samples: s, hours: o.hours || hours(), workouts: o.workouts, rest: 60, max: 180 }).slots;
  return fns.energyDay({ date: DAY, slots, hours: o.hours || hours(), workouts: o.workouts, wake: fns.minutesOf(hhmm(7, 0)), end: fns.minutesOf(hhmm(22, 0)), start: o.start ?? 90 });
}

test("energy, morning: a night refills a share of what the evening lacks; better HRV starts higher", () => {
  assert.equal(fns.morningStart(night(), 20, null).start, 88); // 20 + 80 x 0.85
  assert.equal(fns.morningStart(night(), 10, null).start, 87);
  assert.equal(fns.morningStart(night({ hrv: 55 }), 10, null).start, 92); // +10 % HRV: +5
  assert.equal(fns.morningStart(night({ hrv: 30 }), 10, null).start, 77); // capped at -10
  assert.equal(fns.morningStart(night({ rechargeLevel: 35 }), 10, null).start, 48); // a poor night gives half
  // Without a recharge level the nervous system charge counts.
  assert.equal(fns.morningStart(night({ rechargeLevel: undefined, totalMin: 240 }), 0, null).start, 43);
  assert.equal(fns.morningStart(night({ rechargeLevel: undefined, totalMin: 240, ansCharge: 5 }), 0, null).start, 51);
  assert.equal(fns.morningStart(night({ hrvUsual: undefined }), 10, 45).start, 92); // usual from the nights before
});

test("R8 energy, morning: three real-looking nights give clearly different starts", () => {
  const start = ([ev, min, re]) => fns.morningStart({ totalMin: min, rechargeLevel: re }, ev, null).start;
  assert.deepEqual([[20, 480, 70], [50, 360, 60], [60, 300, 50]].map(start), [88, 77, 75], "none saturates at 100");
  // The same evening: the night itself makes the difference.
  assert.deepEqual([[40, 480, 70], [40, 360, 60], [40, 300, 50]].map(start), [91, 73, 63]);
});

test("energy, short night: 4 h from a low evening starts lower than 8 h; no night, no start", () => {
  assert.equal(fns.morningStart(night({ totalMin: 240 }), 30, null).start, 60);
  assert.equal(fns.morningStart(night(), 30, null).start, 90);
  assert.deepEqual({ ...fns.morningStart(null, 30, null) }, { start: null, known: false });
});

test("energy, rest day: calm and still, it barely drops over the day", () => {
  const e = energy({ samples: samples(7, 0, 15 * 60, 66) });
  assert.ok(e.end >= 85 && e.end <= 100, "rest day ends at " + e.end);
  assert.equal(e.points[0].v, 90);
  assert.ok(e.points.length > 50 && e.points.length < 70);
});

test("energy, workout day: an hour's workout at 800 kcal takes much more than a rest day", () => {
  const rest = energy({ samples: samples(7, 0, 15 * 60, 66) }).end;
  const w = energy({ samples: samples(7, 0, 15 * 60, 66), hours: hours({ 17: { steps: 8000, kcal: 800 } }), workouts: [{ start: at(17), end: at(18) }] });
  assert.ok(rest - w.end >= 40, "rest " + rest + ", workout " + w.end);
  const plain = energy({ samples: samples(7, 0, 15 * 60, 66), hours: hours({ 17: { steps: 8000, kcal: 800 } }) });
  assert.ok(plain.end > w.end, "a workout counts more than the same energy without one");
});

test("energy, stressful day: 4 h of high stress while still drains it, more than medium", () => {
  const high = energy({ samples: samples(7, 0, 15 * 60, (i) => (i >= 180 && i < 420 ? 112 : 66)) });
  const medium = energy({ samples: samples(7, 0, 15 * 60, (i) => (i >= 180 && i < 420 ? 90 : 66)) });
  assert.ok(high.end < 60, "high " + high.end);
  assert.ok(medium.end > high.end, "medium " + medium.end + " above high " + high.end);
});

test("B3 energy: every stress minute counts, whatever the sample spacing", () => {
  const drop = (every) => {
    const slots = fns.scoreDay({ date: DAY, samples: samples(9, 0, 240, 112, DAY, every), hours: hours(), rest: 60, max: 180 }).slots;
    const still = slots.reduce((a, x) => a + (x.still ? x.len : 0), 0);
    const e = fns.energyDay({ date: DAY, slots, hours: [], wake: fns.minutesOf(hhmm(9, 0)), end: fns.minutesOf(hhmm(13, 0)), start: 100 });
    return { every, still, drop: 100 - e.end, expected: Math.round(still * 0.2 + 8) };
  };
  for (const r of [1, 2, 4, 6, 10].map(drop)) assert.equal(r.drop, r.expected, JSON.stringify(r));
  const one = fns.energyDay({ date: DAY, slots: [{ m: fns.minutesOf(hhmm(9, 3)), len: 10, bpm: 112, level: 3, still: true }], hours: [],
    wake: fns.minutesOf(hhmm(9, 0)), end: fns.minutesOf(hhmm(10, 0)), start: 50 });
  assert.equal(one.end, 50 - 2 - 2); // 10 min high: 2, an awake hour: 2
});

test("energy stays within 0 to 100", () => {
  const drained = energy({ start: 5, hours: hours(Object.fromEntries(Array.from({ length: 24 }, (_, h) => [h, { steps: 6000, kcal: 900 }]))) });
  assert.equal(drained.end, 0);
  assert.ok(energy({ start: 100, samples: samples(7, 0, 15 * 60, 62) }).points.every((p) => p.v <= 100));
});

// ---------------- The plugin as a whole ----------------

function data(bad = 2, day = DAY) {
  const { nights, days } = nightsAndDays(bad, day);
  for (const n of nights) { n.fellAsleep = addDays(n.date, -1) + "T23:00"; n.wokeUp = n.date + "T07:00"; n.totalMin = 450; n.rechargeLevel = 60; }
  for (const d of days) d.hrMax = 170;
  return {
    days, nights,
    hours: hours({ 8: { steps: 2500, kcal: 220 } }, day),
    heart_rate: [...samples(9, 0, 90, 70, day), ...samples(14, 30, 24, 112, day)],
    workouts: [],
  };
}
const warn = (b) => b.filter((x) => x.tone === "warn");

test("defaults: energy on, the prompt off, 20 min", () => {
  assert.deepEqual(DEFAULTS, { energy: true, prompt: false, prompt_minutes: "20" });
  assert.match(MANIFEST, /^version: 0\.1\.2$/m);
  assert.match(MANIFEST, /^spi: 0\.4\.28$/m);
  assert.match(MANIFEST, /^beta: true$/m);
});

test("a run shows the Today card and the page; the prompt stays off by default", async () => {
  const h = plugin({ now: at(14, 56), data: data() });
  await h.tick();
  assert.equal(h.shown.length, 1);
  const b = h.blocks();
  assert.equal(h.shown[0].today, true);
  assert.ok(b.some((x) => x.label === "Stress minutes per day" && x.ranges.join() === "week,month"));
  assert.ok(b.some((x) => x.label === "Energy per day" && x.series.length === 2));
  assert.equal(h.sent.length, 0);
  assert.ok(h.store["d:" + DAY].min > 0);
  assert.ok(!JSON.stringify(b).includes("—"), "no em-dash");
});

test("R7 with energy on the advice is on the Today card (first 3 blocks), then energy", async () => {
  const h = plugin({ now: at(14, 56), data: data() });
  await h.tick();
  const b = h.blocks();
  assert.deepEqual(Array.from(b.slice(0, 4), (x) => x.type + ":" + (x.label || x.tone)), ["note:warn", "value:Energy level", "chart:Energy today", "chart:Stress minutes per hour"]);
});

test("energy off: the advice, stress today and its hours", async () => {
  const h = plugin({ now: at(14, 56), data: data(), settings: { energy: false } });
  await h.tick();
  const b = h.blocks();
  assert.deepEqual(Array.from(b.slice(0, 3), (x) => x.type + ":" + (x.label || x.tone)), ["note:warn", "value:Stress today", "chart:Stress minutes per hour"]);
  assert.equal(h.store["d:" + DAY].energy, undefined);
});

// 0.4.28: drawn when the plugin starts, without waiting for the 15-minute timer.
test("the page is drawn on PLUGIN_STARTED", async () => {
  const h = plugin({ now: at(14, 56), data: data() });
  await h.fire("PLUGIN_STARTED");
  assert.equal(h.shown.length, 1);
  assert.ok(h.store["d:" + DAY].min > 0);
});

// 0.4.28: a changed setting recomputes at once; energy switched on scores the days scored without it again.
test("SETTINGS_CHANGED: energy switched on gives the older days their energy", async () => {
  const h = plugin({ now: at(14, 56), data: data(), settings: { energy: false } });
  for (let i = 0; i < 4; i++) await h.tick();
  const withEnergy = () => Object.keys(h.store).filter((k) => k.startsWith("d:") && h.store[k].energy).length;
  assert.equal(withEnergy(), 0);
  h.ctx.settings.energy = true;
  await h.fire("SETTINGS_CHANGED", { fields: { key: "energy" } });
  assert.equal(h.shown.length, 5, "drawn again");
  assert.ok(withEnergy() >= 6, "older days again, not only today and yesterday: " + withEnergy());
  assert.ok(h.blocks().some((x) => x.label === "Energy level"));
});

// 0.4.28: several watches at once, the body profile and night window are this instance's watch's.
test("the watch of this instance (plugin.watch), else the one of the health read", async () => {
  const watches = [{ id: "w1", connected: true, values: {}, profile: { birthDate: "1950-01-01" }, settings: { night_start: "23:00", night_end: "06:00" } },
    { id: "w2", connected: false, values: {}, profile: { birthDate: "1990-01-01" }, settings: { night_start: "01:00", night_end: "05:00" } }];
  const own = plugin({ watches, watch: { id: "w2", address: null, name: "Second", model: "GBX-100" } });
  assert.equal(own.ctx.profile().birthDate, "1990-01-01");
  assert.equal(own.ctx.watchSettings().night_start, "01:00");
  const one = plugin({ watches, data: data() });
  assert.equal(one.ctx.profile().birthDate, "1950-01-01", "one watch at a time: the connected one");
  await one.read({ watch: "w2" });
  assert.equal(one.ctx.profile().birthDate, "1990-01-01", "the watch the read was of");
});

test("B1 the advice is for today only and goes when no new night comes in", async () => {
  const h = plugin({ now: at(14, 56), data: data() });
  await h.tick();
  assert.equal(warn(h.blocks()).length, 1);
  h.now = at(15, 0, addDays(DAY, 3));
  await h.tick();
  assert.equal(warn(h.blocks()).length, 0, "3 days later, no nights since");
  assert.equal(h.store.morning, undefined);
  // The latest night is yesterday's: its advice is not today's.
  const d = data(2, addDays(DAY, -1));
  const y = plugin({ now: at(14, 56), data: d });
  await y.tick();
  assert.equal(warn(y.blocks()).length, 0);
});

test("B2 a day whose data comes in late is scored again on the next health read", async () => {
  const d = data();
  const D = addDays(DAY, -3);
  d.hours = [...hours({}, D), ...hours({}, addDays(DAY, -2)), ...hours({}, addDays(DAY, -1)), ...hours({}, DAY)];
  const late = samples(10, 0, 120, 112, D);
  const h = plugin({ now: at(20, 0, D), data: { ...d, heart_rate: [] } });
  await h.read();
  h.now = at(20, 0, addDays(D, 1)); await h.read();
  h.now = at(10, 0, DAY); h.data.heart_rate = late; await h.read();
  const fresh = fns.scoreDay({ date: D, samples: late, hours: hours({}, D), rest: h.store["d:" + D].rest, max: h.store["d:" + D].max }).day.min;
  assert.ok(fresh > 0);
  assert.equal(h.store["d:" + D].min, fresh);
  // Scored once: the next read leaves it (today, yesterday and 2 missing older days: at most 20 requests).
  const was = h.store["d:" + D].at, calls = h.calls;
  h.now += 60000; await h.read();
  assert.equal(h.store["d:" + D].at, was);
  assert.ok(h.calls - calls <= 20, "history requests a run: " + (h.calls - calls));
});

test("B2 a day stored without a resting heart rate is scored once one is known", async () => {
  const d = data();
  const h = plugin({ now: at(14, 56), data: { ...d, days: [] } });
  await h.tick();
  const D = addDays(DAY, -2);
  h.data.heart_rate.push(...samples(10, 0, 30, 112, D));
  assert.equal(h.store["d:" + D].min, null);
  h.data.days = d.days;
  await h.tick();
  assert.ok(h.store["d:" + D].min > 0, JSON.stringify(h.store["d:" + D]));
});

test("R3 no samples today, or no night: '-' rather than 0 or an energy of 100", async () => {
  const d = data(); d.heart_rate = []; d.nights = d.nights.filter((n) => n.date !== DAY);
  const h = plugin({ now: at(10), data: d });
  await h.tick();
  const b = h.blocks();
  const stress = b.find((x) => x.label === "Stress today"), en = b.find((x) => x.label === "Energy level");
  assert.equal(stress.value, "-");
  assert.equal(stress.sub, "No heart rate while still yet");
  assert.equal(en.value, "-");
  assert.equal(en.sub, "Waiting for last night's sleep from the watch");
  assert.equal(h.store["d:" + DAY].energy, undefined);
  // Before 07:00 without a night: no energy point in the future either.
  const e = data(); e.nights = e.nights.filter((n) => n.date !== DAY); e.heart_rate = samples(5, 0, 30, 62);
  const early = plugin({ now: at(5, 30), data: e });
  await early.tick();
  assert.equal(early.store["d:" + DAY].energy, undefined);
  assert.equal(early.blocks().find((x) => x.label === "Energy level").value, "-");
});

test("N3 first run with nothing: one energy note, no blank texts", async () => {
  const h = plugin({ now: at(10), data: {} });
  await h.tick();
  const b = h.blocks();
  assert.equal(b.filter((x) => x.text === EN.energy_how).length, 1);
  assert.equal(b.find((x) => x.label === "Stress today").sub, EN.no_rest);
});

test("N10 a workout from before midnight still counts after it", async () => {
  const d = data(0);
  d.nights = d.nights.map((n) => (n.date === DAY ? { ...n, fellAsleep: hhmm(1, 30), wokeUp: hhmm(8, 0) } : n));
  d.workouts = [{ id: "a", start: at(23, 30, addDays(DAY, -1)), end: at(0, 40), sport: 1, sportName: "Run" }];
  d.heart_rate = samples(0, 0, 40, 112);
  const h = plugin({ now: at(14, 56), data: d });
  await h.tick();
  assert.equal(h.store["d:" + DAY].hours[0], 0);
});

test("the breathing prompt: sent once when on and awake, with a deadline, then its result is logged", async () => {
  const h = plugin({ now: at(14, 56), data: data(), settings: { prompt: true } });
  await h.tick();
  assert.deepEqual(h.sent.map((s) => s.message), ["Take a minute to breathe calmly"]);
  assert.equal(h.sent[0].deadline, at(14, 56) + 10 * 60000);
  await h.tick();
  assert.equal(h.sent.length, 1, "at most once per 2 h");
  h.data.heart_rate.push(...samples(15, 0, 14, 92));
  h.now = at(15, 15);
  await h.tick();
  assert.ok(h.logs.some((l) => /Breathing prompt at 14:56: heart rate dropped$/.test(l)), h.logs.join("\n"));
  assert.deepEqual(h.store.prompts.map((p) => [p.before, p.after, p.dropped]), [[112, 92, true]]);
});

test("N4 a prompt of an earlier day shows its date", async () => {
  const h = plugin({ now: at(14, 56), data: data(), store: { prompts: [{ at: at(10, 0, addDays(DAY, -2)), before: 112, after: 100, dropped: true }] } });
  await h.tick();
  const list = h.blocks().find((x) => x.label === "Breathing prompts");
  assert.equal(list.items[0].title, addDays(DAY, -2) + ", 10:00");
});

test("B4 a refused watch message still updates the page, once, and is not retried every run", async () => {
  const h = plugin({ now: at(14, 56), data: data(), settings: { prompt: true } });
  h.notifyThrows = "not approved: watch.notify";
  await h.tick();
  assert.equal(h.shown.length, 1);
  await h.tick();
  assert.equal(h.shown.length, 2);
  assert.equal(h.logs.filter((l) => l.includes("refused")).length, 1, h.logs.join("\n"));
  assert.equal(h.store.prompt, undefined);
});

test("B4 a refused history request still shows the page; the next run recovers", async () => {
  const h = plugin({ now: at(14, 56), data: data() });
  h.historyFails = (k) => k === "hours";
  await h.tick();
  assert.equal(h.shown.length, 1);
  assert.ok(h.logs.some((l) => l.includes("run failed")));
  h.historyFails = null;
  await h.tick();
  assert.equal(h.shown.length, 2);
  assert.ok(h.store["d:" + DAY].min > 0);
});

test("R2 the prompt is not sent asleep, driving, on Do Not Disturb or at night", async () => {
  for (const phone of [{ asleep: true }, { driving: true }, { dnd: true }]) {
    const h = plugin({ now: at(14, 56), data: data(), settings: { prompt: true }, phone });
    await h.tick();
    assert.equal(h.sent.length, 0, JSON.stringify(phone));
  }
  const due = async (hh, mm, watchSettings) => {
    const d = data(0); const start = hh * 60 + mm - 26;
    d.heart_rate = samples(Math.floor(start / 60), start % 60, 26, 112);
    const h = plugin({ now: at(hh, mm), data: d, settings: { prompt: true }, watchSettings });
    await h.tick();
    return h;
  };
  // 22:00 to 09:00 always.
  assert.deepEqual(await Promise.all([[8, 58], [10, 30], [21, 30], [22, 0]].map(async ([hh, mm]) => (await due(hh, mm)).sent.length)), [0, 1, 1, 0]);
  const night = await due(22, 56);
  assert.ok(night.logs.some((l) => l.includes("not sent: night")));
  // The watch's own night window and bedtime as well.
  const ws = { night_start: "21:00", night_end: "07:00" };
  assert.equal((await due(21, 30, ws)).sent.length, 0);
  assert.equal((await due(10, 30, ws)).sent.length, 1);
  assert.equal((await due(20, 50, { bedtime: "20:30", wake_time: "06:30" })).sent.length, 0);
});

test("N1 a run logs on change only", async () => {
  const h = plugin({ now: at(22, 56), data: data(), settings: { prompt: true } });
  h.data.heart_rate.push(...samples(22, 30, 24, 112));
  await h.tick(); await h.tick(); await h.tick();
  assert.equal(h.logs.filter((l) => l.startsWith("Stress: ")).length, 1, h.logs.join("\n"));
  assert.equal(h.logs.filter((l) => l.includes("not sent")).length, 1);
});

test("N5 no two chart points share a time (also on the days the clocks change)", async () => {
  const d = data();
  d.heart_rate = [...samples(0, 0, 24 * 60, 66)];
  d.nights = d.nights.map((n) => (n.date === DAY ? { ...n, fellAsleep: hhmm(0, 30), wokeUp: hhmm(1, 0), totalMin: 30 } : n));
  const h = plugin({ now: at(23, 50), data: d });
  await h.tick(); // checkBlocks fails on a shared time
  assert.ok(h.blocks().find((x) => x.label === "Energy today"));
});

test("Dutch texts, the manifest's strings match and no em-dash", async () => {
  assert.deepEqual(Object.keys(EN).sort(), Object.keys(NL).sort());
  assert.ok(!MANIFEST.includes("—") && !code.includes("—"));
  for (const k of Object.keys(EN)) assert.deepEqual((EN[k].match(/\{\w+\}/g) || []).sort(), (NL[k].match(/\{\w+\}/g) || []).sort(), k);
  const h = plugin({ now: at(14, 56), data: data(), dutch: true, settings: { prompt: true } });
  await h.tick();
  const b = h.blocks();
  assert.equal(b[1].label, "Energie");
  assert.equal(b[0].text, NL.advice);
  assert.equal(h.sent[0].message, NL.prompt_text);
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

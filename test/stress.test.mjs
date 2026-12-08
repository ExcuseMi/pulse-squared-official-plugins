// node --test test/*.test.mjs  (runs stress/index.js in a vm with stubs of the app's plugin API)
// Made-up days only: a person with resting heart rate 60 and maximum 180 (reserve 120), 2026-03-10 and the nights before.
process.env.TZ = "UTC";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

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

const DAY = "2026-03-10";
const at = (h, m = 0, date = DAY) => Date.parse(date + "T" + String(h).padStart(2, "0") + ":" + String(m).padStart(2, "0") + ":00Z");
const hhmm = (h, m) => DAY + "T" + String(h).padStart(2, "0") + ":" + String(m).padStart(2, "0");

// Heart rate samples every 2 min from h0:m0 for `min` minutes at bpm.
function samples(h0, m0, min, bpm, date = DAY) {
  const out = [];
  for (let i = 0; i < min; i += 2) {
    const t = h0 * 60 + m0 + i;
    out.push({ time: date + "T" + String(Math.floor(t / 60)).padStart(2, "0") + ":" + String(t % 60).padStart(2, "0"), bpm: typeof bpm === "function" ? bpm(i) : bpm });
  }
  return out;
}
// Still hours (100 steps, 80 kcal) from 0 to 23, with some changed.
function hours(changes = {}, date = DAY) {
  return Array.from({ length: 24 }, (_, h) => ({ start: date + "T" + String(h).padStart(2, "0") + ":00", steps: 100, kcal: 80, ...(changes[h] || {}) }));
}

function plugin(opts = {}) {
  const lang = opts.dutch ? NL : EN;
  const h = { now: opts.now ?? at(15), store: opts.store ?? {}, timers: [], handlers: {}, sent: [], logs: [], shown: [], data: opts.data ?? {} };
  class FakeDate extends Date {
    constructor(...a) { if (a.length) super(...a); else super(h.now); }
    static now() { return h.now; }
  }
  const inRange = (key, r) => (x) => { const v = String(x[key]).slice(0, r.from.length); return v >= r.from && v <= r.to; };
  const ctx = {
    Date: FakeDate,
    settings: { energy: true, prompt: false, prompt_minutes: "20", ...(opts.settings || {}) },
    storage: {
      get: (k) => (k in h.store ? JSON.parse(JSON.stringify(h.store[k])) : undefined),
      set: (k, v) => { h.store[k] = JSON.parse(JSON.stringify(v)); },
      remove: (k) => { delete h.store[k]; }, keys: () => Object.keys(h.store),
    },
    t: (k, args) => String(lang[k] ?? k).replace(/\{(\w+)\}/g, (_, a) => String(args?.[a])),
    format: { time: (ms) => new Date(ms).toISOString().slice(11, 16), date: (ms) => new Date(ms).toISOString().slice(0, 10), number: (n) => String(n) },
    log: (s) => h.logs.push(s),
    context: () => ({ watches: [{ id: "w1", name: "Watch", model: "DW-H5600", connected: true, values: {}, profile: { birthDate: "1986-05-01" } }], phone: opts.phone ?? {} }),
    watch: { notify: (title, message, o) => h.sent.push({ title, message, ...o }) },
    ui: { show: (b, o) => h.shown.push({ blocks: b, ...o }) },
    history: async (kind, r) => {
      const all = h.data[kind] || [];
      const key = { days: "date", nights: "date", hours: "start", heart_rate: "time", workouts: "start" }[kind];
      if (kind === "workouts") return all.filter((w) => { const d = new Date(w.start).toISOString().slice(0, 10); return d >= r.from && d <= r.to; });
      return all.filter(inRange(key, r));
    },
    every: (m, fn) => h.timers.push({ m, fn }),
    on: (k, fn) => { h.handlers[k] = fn; },
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  h.ctx = ctx;
  h.tick = async () => { await h.timers[0].fn(); };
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
  assert.equal(fns.maxHeartRate("1986-05-01", DAY, 0), 181); // 39: 208 - 27.3
  assert.equal(fns.maxHeartRate("1986-05-01", DAY, 186), 186);
  assert.equal(fns.maxHeartRate("1986-05-01", DAY, 250), 181); // implausible
  assert.equal(fns.maxHeartRate(null, DAY, 0), 190);
  assert.equal(fns.maxHeartRate(undefined, DAY, 175), 175);
});

test("resting heart rate: the day's own, else the middle of the 14 days before", () => {
  const days = [{ date: "2026-03-05", hrRest: 58 }, { date: "2026-03-07", hrRest: 62 }, { date: "2026-03-08", hrRest: 61 }];
  assert.equal(fns.restFor("2026-03-08", days), 61);
  assert.equal(fns.restFor(DAY, days), 61);
  assert.equal(fns.restFor(DAY, []), null);
});

test("stress minutes count a high heart rate while still, per hour", () => {
  // 10:00 to 10:30 at 110 bpm (42 %, high), 11:00 to 11:30 at 90 (25 %, medium), 12:00 to 12:30 at 70 (8 %, calm).
  const s = [...samples(10, 0, 30, 110), ...samples(11, 0, 30, 90), ...samples(12, 0, 30, 70)];
  const { day, slots } = fns.scoreDay({ date: DAY, samples: s, hours: hours(), rest: 60, max: 180 });
  assert.equal(day.hours[10], 30); // 15 samples of 2 min; the last of a stretch stands for the usual 2
  assert.equal(day.hours[11], 30);
  assert.equal(day.hours[12], 0);
  assert.equal(day.min, day.hours.reduce((a, b) => a + b, 0));
  assert.equal(slots[0].level, 3);
  assert.ok(day.lv[0] > 0);
});

test("moving hours, the 15 min after them, workouts and sleep do not count", () => {
  const s = [...samples(9, 0, 60, 120), ...samples(10, 0, 30, 110), ...samples(14, 0, 60, 120), ...samples(1, 0, 60, 110)];
  const workouts = [{ start: at(14, 0), end: at(14, 40) }];
  const { day, slots } = fns.scoreDay({
    date: DAY, samples: s, hours: hours({ 9: { steps: 3000, kcal: 300 } }), workouts, sleeps: [[fns.minutesOf(hhmm(0, 0)), fns.minutesOf(hhmm(7, 0))]], rest: 60, max: 180,
  });
  assert.equal(day.hours[9], 0, "a moving hour");
  assert.equal(day.hours[1], 0, "asleep");
  assert.ok(day.hours[10] === 14, "10:00 to 10:15 is after the moving hour: " + day.hours[10]);
  assert.ok(day.hours[14] > 0 && day.hours[14] <= 6, "the workout and 15 min after it: " + day.hours[14]);
  assert.equal(slots.find((x) => x.m === fns.minutesOf(hhmm(10, 10))).still, false);
  assert.equal(slots.find((x) => x.m === fns.minutesOf(hhmm(10, 16))).still, true);
});

test("an hour with high energy but few steps is not still (cycling)", () => {
  const s = samples(16, 0, 60, 120);
  const { day } = fns.scoreDay({ date: DAY, samples: s, hours: hours({ 16: { steps: 50, kcal: 400 } }), rest: 60, max: 180 });
  assert.equal(day.min, 0);
});

test("without a resting heart rate nothing counts", () => {
  const { day } = fns.scoreDay({ date: DAY, samples: samples(10, 0, 30, 120), hours: hours(), rest: null, max: 180 });
  assert.equal(day.min, 0);
});

// ---------------- Breathing prompt ----------------

function slotsOf(s) { return fns.scoreDay({ date: DAY, samples: s, hours: hours(), rest: 60, max: 180 }).slots; }

test("a prompt is due after 20 min of high stress while still, recent and without a gap", () => {
  const s = slotsOf(samples(14, 30, 24, 112));
  const now = fns.minutesOf(hhmm(14, 55));
  assert.deepEqual({ ...fns.promptDue(s, now, 20) }, { from: fns.minutesOf(hhmm(14, 34)), bpm: 112 });
  assert.equal(fns.promptDue(s, now, 30), null, "not long enough");
  assert.equal(fns.promptDue(s, fns.minutesOf(hhmm(15, 30)), 20), null, "too old");
  assert.equal(fns.promptDue(slotsOf(samples(14, 30, 24, (i) => (i === 10 ? 90 : 112))), now, 20), null, "one medium slot");
  assert.equal(fns.promptDue(slotsOf([...samples(14, 10, 10, 112), ...samples(14, 40, 14, 112)]), now, 20), null, "a gap");
});

test("the prompt's result compares the heart rate 3 to 15 min after it", () => {
  const s = slotsOf(samples(15, 0, 20, 96));
  assert.deepEqual({ ...fns.promptResult({ atMin: fns.minutesOf(hhmm(14, 55)), bpm: 112 }, s) }, { before: 112, after: 96, dropped: true });
  assert.equal(fns.promptResult({ atMin: fns.minutesOf(hhmm(16, 0)), bpm: 112 }, s), null);
});

// ---------------- Morning check ----------------

function nightsAndDays(bad) {
  const nights = [], days = [];
  for (let i = 12; i >= 0; i--) {
    const date = new Date(Date.parse(DAY) - i * 86400000).toISOString().slice(0, 10);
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

// ---------------- Energy level ----------------

const night = (o = {}) => ({ date: DAY, totalMin: 480, rechargeLevel: 70, hrv: 50, hrvUsual: 50, stages: [], stagesConfirmed: false, ...o });
function energy(o) {
  const s = o.samples || [];
  const slots = fns.scoreDay({ date: DAY, samples: s, hours: o.hours || hours(), workouts: o.workouts, rest: 60, max: 180 }).slots;
  return fns.energyDay({ date: DAY, slots, hours: o.hours || hours(), workouts: o.workouts, naps: o.naps, wake: fns.minutesOf(hhmm(7, 0)), end: fns.minutesOf(hhmm(22, 0)), start: o.start ?? 90 });
}

test("energy, morning: a usual 8 h night fills from the evening, capped at 100; better HRV starts higher", () => {
  assert.equal(fns.morningStart(night(), 20, null).start, 100);
  assert.equal(fns.morningStart(night(), 10, null).start, 90);
  assert.equal(fns.morningStart(night({ hrv: 55 }), 10, null).start, 95); // +10 % HRV: +5
  assert.equal(fns.morningStart(night({ hrv: 30 }), 10, null).start, 80); // capped at -10
  assert.equal(fns.morningStart(night({ rechargeLevel: 35 }), 10, null).start, 50); // a poor night gives half
  assert.equal(fns.morningStart(night({ rechargeLevel: undefined, ansCharge: 5 }), 10, null).start, 106 > 100 ? 100 : 106);
  assert.equal(fns.morningStart(night({ hrvUsual: undefined }), 10, 45).start, 96); // usual from the nights before
});

test("energy, short night: 4 h from a low evening starts lower than 8 h", () => {
  const short = fns.morningStart(night({ totalMin: 240 }), 30, null).start;
  const full = fns.morningStart(night(), 30, null).start;
  assert.equal(short, 70);
  assert.equal(full, 100);
  assert.equal(fns.morningStart(null, 30, null).known, false);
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
  const base = samples(7, 0, 15 * 60, (i) => (i >= 180 && i < 420 ? 112 : 66));
  const high = energy({ samples: base });
  const medium = energy({ samples: samples(7, 0, 15 * 60, (i) => (i >= 180 && i < 420 ? 90 : 66)) });
  assert.ok(high.end < 60, "high " + high.end);
  assert.ok(medium.end > high.end, "medium " + medium.end + " above high " + high.end);
});

test("energy: a nap fills it up, and it stays within 0 to 100", () => {
  const nap = energy({ start: 40, naps: [[fns.minutesOf(hhmm(13, 0)), fns.minutesOf(hhmm(14, 0))]] });
  const none = energy({ start: 40 });
  assert.ok(nap.end - none.end >= 15, nap.end + " vs " + none.end);
  const drained = energy({ start: 5, hours: hours(Object.fromEntries(Array.from({ length: 24 }, (_, h) => [h, { steps: 6000, kcal: 900 }]))) });
  assert.equal(drained.end, 0);
  assert.ok(energy({ start: 100, samples: samples(7, 0, 15 * 60, 62) }).points.every((p) => p.v <= 100));
});

// ---------------- The plugin as a whole ----------------

function data() {
  const { nights, days } = nightsAndDays(2);
  for (const n of nights) { n.fellAsleep = n.date === DAY ? "2026-03-09T23:00" : undefined; n.wokeUp = n.date === DAY ? hhmm(7, 0) : undefined; n.totalMin = 450; n.rechargeLevel = 60; }
  for (const d of days) d.hrMax = 170;
  return {
    days, nights,
    hours: hours({ 8: { steps: 2500, kcal: 220 } }),
    heart_rate: [...samples(9, 0, 90, 70), ...samples(14, 30, 24, 112)],
    workouts: [],
  };
}

test("a run shows the Today card (energy, its line, stress per hour) and the page; the prompt stays off by default", async () => {
  const h = plugin({ now: at(14, 56), data: data() });
  await h.tick();
  assert.equal(h.shown.length, 1);
  const b = h.shown[0].blocks;
  assert.equal(h.shown[0].today, true);
  assert.deepEqual(Array.from(b.slice(0, 3), (x) => x.type + ":" + x.label), ["value:Energy level", "chart:Energy today", "chart:Stress minutes per hour"]);
  assert.ok(b.some((x) => x.type === "note" && x.tone === "warn" && x.text.startsWith("Your HRV has been low")));
  assert.ok(b.some((x) => x.label === "Stress minutes per day" && x.ranges.join() === "week,month"));
  assert.ok(b.some((x) => x.label === "Energy per day" && x.series.length === 2));
  assert.equal(h.sent.length, 0);
  assert.ok(h.store["d:" + DAY].min > 0);
  assert.ok(h.store["d:2026-03-08"], "backfills older days");
  assert.ok(!JSON.stringify(b).includes("—"), "no em-dash");
});

test("energy off: the Today card is stress today, its hours and the advice", async () => {
  const h = plugin({ now: at(14, 56), data: data(), settings: { energy: false } });
  await h.tick();
  const b = h.shown[0].blocks;
  assert.deepEqual(Array.from(b.slice(0, 3), (x) => x.type), ["value", "chart", "note"]);
  assert.equal(b[0].label, "Stress today");
  assert.equal(h.store["d:" + DAY].energy, undefined);
});

test("the breathing prompt: sent once when on and awake, then its result is logged", async () => {
  const h = plugin({ now: at(14, 56), data: data(), settings: { prompt: true } });
  await h.tick();
  assert.deepEqual(h.sent.map((s) => s.message), ["Take a minute to breathe calmly"]);
  await h.tick();
  assert.equal(h.sent.length, 1, "at most once per 2 h");
  h.data.heart_rate.push(...samples(15, 0, 14, 92));
  h.now = at(15, 15);
  await h.tick();
  assert.ok(h.logs.some((l) => /Breathing prompt at 14:56: heart rate dropped from 112 to 92 bpm/.test(l)), h.logs.join("\n"));
  assert.equal(h.store.prompts.length, 1);
});

test("the breathing prompt is not sent asleep, driving or at night", async () => {
  for (const [phone, now] of [[{ asleep: true }, at(14, 56)], [{ driving: true }, at(14, 56)]]) {
    const h = plugin({ now, data: data(), settings: { prompt: true }, phone });
    await h.tick();
    assert.equal(h.sent.length, 0, JSON.stringify(phone));
  }
  const d = data();
  d.heart_rate = samples(22, 30, 24, 112);
  const h = plugin({ now: at(22, 56), data: d, settings: { prompt: true } });
  await h.tick();
  assert.equal(h.sent.length, 0);
  assert.ok(h.logs.some((l) => l.includes("not sent: night")));
});

test("Dutch texts, the manifest's strings match and no em-dash", async () => {
  assert.deepEqual(Object.keys(EN).sort(), Object.keys(NL).sort());
  assert.ok(!MANIFEST.includes("—") && !code.includes("—"));
  const h = plugin({ now: at(14, 56), data: data(), dutch: true });
  await h.tick();
  assert.equal(h.shown[0].blocks[0].label, "Energie");
  assert.match(MANIFEST, /^beta: true$/m);
  assert.match(MANIFEST, /key: prompt\n    type: boolean\n.*\n.*\n    default: false/);
});

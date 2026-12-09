// Stress: an estimate from heart rate while still. The watch (H5600) has no beat-to-beat HRV by day, so a slot counts
// as stress when its heart rate is clearly above the person's own resting heart rate while they barely move.
// Score per heart rate sample: % of heart rate reserve above rest, (bpm - rest) / (max - rest). Levels: calm, low,
// medium, high; medium and high are stress minutes. Not counted: hours with many steps or high energy, the first
// 15 min after such an hour, workouts and 15 min after them, and sleep.
// Optional breathing prompt (setting, off): N min of high stress while still (each hour of it read from the watch), awake,
// not driving, not on Do Not Disturb, not at night (22:00 to 09:00 and the watch's night window and bedtime), at most once
// per 2 h; 15 min later a log line says whether the heart rate dropped.
// Morning check: last night's HRV and resting heart rate against the person's own normal range (7 to 30 nights
// before); 2 days in a row with low HRV and a high resting heart rate give one plain advice line, shown on that day only.
// Energy level (setting, on): our own 0 to 100 estimate from the night, activity and stress (constants E below).
// Storage: "d:<date>" one day ({min, hours[24], lv[4], rest, max, at, n (samples), hn (hours), night, en (energy on),
// energy: {start, end, p: [[minute, value]]}}; min null: nothing to score), "prompt" (a prompt waiting for its result),
// "prompts" (the last results), "lastPrompt" (ms), "morning" (the last check).

const BOUNDS = [10, 20, 35]; // % of heart rate reserve where low, medium and high start
const STRESS_LEVEL = 2; // medium and high count as stress minutes
const STILL_STEPS = 500; // steps an hour (about 8 a minute) still counts as sitting
const AFTER_ACTIVE_MIN = 15;
const SLOT_MAX_MIN = 10; // a sample stands for at most this long
const KEEP_DAYS = 60;
const CHART_DAYS = 30;
const BACKFILL_PER_RUN = 2, BACKFILL_SETTINGS = 6; // older days scored a run; more after a changed setting
const LATE_DAYS = 6; // on a health read, days 2 to 6 back are scored again when their data changed
const PROMPT_GAP_MS = 2 * 3600000;
const NIGHT_FROM = 22, NIGHT_TO = 9; // no prompt from 22:00 to 09:00, nor in the watch's own night
const PROMPT_DEADLINE_MS = 10 * 60000; // a prompt not on the watch within 10 min is dropped
const RESULT_AFTER_MIN = 15, RESULT_SAMPLES = 3, DROP_BPM = 3, DROP_PCT = 3;
const MAX_ABOVE_PREDICTED = 10; // a day's highest heart rate raises the maximum by at most this (one spike is no maximum)
const NORMAL_MIN = 7, NORMAL_MAX = 30;
const LEVELS = ["calm", "low", "medium", "high"];

// ---------------- Time: watch local "YYYY-MM-DDTHH:MM" as minutes, without time zones ----------------

function minutesOf(text) {
  const m = /^(\d{4})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d))?/.exec(String(text || ""));
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0)) / 60000 : null;
}
function localMinutes(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()) / 60000;
}
function dateOf(ms) {
  const d = new Date(ms);
  return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
}
function addDays(date, n) {
  const d = new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10) + n));
  return d.toISOString().slice(0, 10);
}
// Local midnight of a date, epoch ms (for chart points and format.*).
function msOf(date, minute = 0) { return new Date(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), 0, minute).getTime(); }

function median(xs) {
  const s = xs.filter((x) => typeof x === "number" && isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return null;
  const i = Math.floor(s.length / 2);
  return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2;
}
function quantile(xs, q) {
  const s = xs.filter((x) => typeof x === "number").sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : null;
}

// ---------------- Scoring (pure) ----------------

// % of heart rate reserve above rest, 0 when below rest.
function reservePct(bpm, rest, max) {
  if (!(max > rest)) return 0;
  return Math.max(0, Math.round(((bpm - rest) / (max - rest)) * 1000) / 10);
}
function levelOf(pct) { return pct >= BOUNDS[2] ? 3 : pct >= BOUNDS[1] ? 2 : pct >= BOUNDS[0] ? 1 : 0; }

// Age-predicted maximum (Tanaka, 208 - 0.7 x age), raised to the highest the person reached (90 days, plausible), by at
// most MAX_ABOVE_PREDICTED.
function maxHeartRate(birthDate, todayDate, observed) {
  let predicted = null;
  if (birthDate && /^\d{4}-\d\d-\d\d$/.test(birthDate)) {
    let age = +todayDate.slice(0, 4) - +birthDate.slice(0, 4);
    if (todayDate.slice(5) < birthDate.slice(5)) age--;
    if (age >= 10 && age <= 100) predicted = Math.round(208 - 0.7 * age);
  }
  const seen = typeof observed === "number" && observed >= 120 && observed <= 220 ? observed : null;
  if (predicted && seen) return Math.max(predicted, Math.min(seen, predicted + MAX_ABOVE_PREDICTED));
  return predicted || seen || 190;
}

// The resting heart rate a day is scored against: the middle of the 14 days before (a day under load has a raised one of
// its own, which would hide its stress), else the day's own.
function restFor(date, days) {
  const before = days.filter((d) => d.date < date && d.date >= addDays(date, -14)).map((d) => d.hrRest).filter((x) => x > 0);
  if (before.length) return Math.round(median(before));
  const own = days.find((d) => d.date === date);
  return own && own.hrRest > 0 ? own.hrRest : null;
}

// Which hours are still: few steps and energy near the quiet hours' level. hours: HourRecord[] of the day.
function hourStates(hours) {
  const byHour = {};
  for (const h of hours) { const m = minutesOf(h.start); if (m !== null) byHour[Math.floor(m / 60)] = h; }
  const kcals = hours.map((h) => h.kcal).filter((k) => typeof k === "number" && k > 0);
  const quiet = kcals.length >= 6 ? quantile(kcals, 0.25) : null;
  const kcalLimit = quiet === null ? null : Math.max(quiet * 1.6, quiet + 15);
  const state = {};
  for (const k of Object.keys(byHour)) {
    const h = byHour[k];
    const steps = h.steps || 0;
    state[k] = steps <= STILL_STEPS && (kcalLimit === null || !(h.kcal > kcalLimit));
  }
  state.quiet = quiet; // the quiet hours' energy, kcal an hour (null: too few hours)
  return state; // absolute hour -> true still, false active; absent: no record (counted as still, but no prompt)
}

// One day scored. input: {date, samples: HeartRateSample[], hours: HourRecord[], workouts: [{start, end}] (epoch ms),
// sleeps: [[fromMin, toMin]] (watch local minutes), rest, max}. Returns the day and its slots.
function scoreDay(input) {
  const { date, rest, max } = input;
  const day0 = minutesOf(date);
  const still = hourStates(input.hours || []);
  const busy = []; // [from, to) local minutes that do not count
  for (const k of Object.keys(still)) if (k !== "quiet" && still[k] === false) busy.push([+k * 60, +k * 60 + 60 + AFTER_ACTIVE_MIN]);
  for (const w of input.workouts || []) {
    if (!w.start) continue;
    const a = localMinutes(w.start);
    const b = w.end ? localMinutes(w.end) : a + Math.round((w.totalSec || 3600) / 60);
    busy.push([a, b + AFTER_ACTIVE_MIN]);
  }
  for (const s of input.sleeps || []) busy.push(s);
  const samples = (input.samples || [])
    .map((s) => ({ m: minutesOf(s.time), bpm: s.bpm }))
    .filter((s) => s.m !== null && s.m >= day0 && s.m < day0 + 1440 && s.bpm > 0)
    .sort((a, b) => a.m - b.m);
  const gaps = [];
  for (let i = 1; i < samples.length; i++) gaps.push(samples[i].m - samples[i - 1].m);
  const usual = Math.min(SLOT_MAX_MIN, Math.max(1, median(gaps) || 2));
  const hoursMin = new Array(24).fill(0);
  const lv = [0, 0, 0, 0];
  const slots = [];
  let minutes = 0, scored = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const gap = i + 1 < samples.length ? samples[i + 1].m - s.m : null;
    const len = gap !== null && gap <= SLOT_MAX_MIN ? Math.max(1, gap) : usual; // the last of a stretch: the usual gap
    const hourState = still[Math.floor(s.m / 60)];
    const ok = rest > 0 && hourState !== false && !busy.some(([a, b]) => s.m >= a && s.m < b);
    const pct = rest > 0 ? reservePct(s.bpm, rest, max) : 0;
    const level = levelOf(pct);
    slots.push({ m: s.m, len, bpm: s.bpm, pct, level, still: ok, read: hourState === true });
    if (!ok) continue;
    scored++;
    lv[level] += len;
    if (level >= STRESS_LEVEL) {
      minutes += len;
      // A slot that runs past the hour is split, so an hour never holds more than 60 min.
      const h = Math.floor((s.m - day0) / 60);
      const first = Math.min(len, (h + 1) * 60 - (s.m - day0));
      hoursMin[h] += first;
      if (h + 1 < 24 && len > first) hoursMin[h + 1] += len - first;
    }
  }
  // No still sample scored: nothing is known about the day, which is not the same as 0 stress minutes.
  return { day: { min: scored ? Math.round(minutes) : null, hours: hoursMin.map(Math.round), lv: lv.map(Math.round), rest, max, n: samples.length }, slots };
}

// A breathing prompt is due: the last `need` minutes of slots, ending within 15 min of nowMin, are all still and high,
// without a gap, and each slot's hour was read from the watch as still (an hour not read yet may be a walk).
// Gives {from, bpm} (the average heart rate of that stretch) or null.
function promptDue(slots, nowMin, need) {
  if (!slots.length) return null;
  const last = slots[slots.length - 1];
  if (last.m < nowMin - 15 || last.m > nowMin + 1) return null;
  const end = last.m + last.len;
  let covered = 0, sum = 0, n = 0;
  for (let i = slots.length - 1; i >= 0; i--) {
    const s = slots[i];
    if (!s.still || !s.read || s.level < 3) return null;
    if (i + 1 < slots.length && slots[i + 1].m - s.m > SLOT_MAX_MIN) return null;
    sum += s.bpm; n++;
    covered = end - s.m;
    if (covered >= need) return { from: s.m, bpm: Math.round(sum / n) };
  }
  return null;
}

// The result of a prompt at atMin: the average heart rate 3 to 15 min after it, against before. Only once those 15 min
// are over and with at least 3 samples; dropped from 3 bpm and 3 % down.
function promptResult(prompt, slots, nowMin) {
  if (nowMin < prompt.atMin + RESULT_AFTER_MIN) return null;
  const after = slots.filter((s) => s.m >= prompt.atMin + 3 && s.m <= prompt.atMin + RESULT_AFTER_MIN).map((s) => s.bpm);
  if (after.length < RESULT_SAMPLES) return null;
  const bpm = Math.round(after.reduce((a, b) => a + b, 0) / after.length);
  const drop = prompt.bpm - bpm;
  return { before: prompt.bpm, after: bpm, dropped: drop >= DROP_BPM && drop >= (prompt.bpm * DROP_PCT) / 100 };
}

// Mean and spread of the nights before `date` (the last 30, at least 7); sd has a floor so a steady person is not
// flagged for a tiny change.
function normalRange(series, date, floor) {
  const before = series.filter((p) => p.date < date && typeof p.v === "number").slice(-NORMAL_MAX).map((p) => p.v);
  if (before.length < NORMAL_MIN) return null;
  const mean = before.reduce((a, b) => a + b, 0) / before.length;
  const sd = Math.max(floor, Math.sqrt(before.reduce((a, b) => a + (b - mean) * (b - mean), 0) / before.length));
  return { low: mean - sd, high: mean + sd, n: before.length };
}

// Morning check. nights: NightRecord[] (hrv), days: DayRecord[] (hrRest only: the night's mean heart rate is another
// measure and is never mixed into the same series), today "YYYY-MM-DD".
// Gives {date, hrv, rest, hrvRange, restRange, lowHrv, highRest, advice} for the latest night, or null.
function morningCheck(nights, days, today) {
  const restBy = {};
  for (const d of days) if (d.hrRest > 0) restBy[d.date] = d.hrRest;
  const dates = Array.from(new Set(nights.map((n) => n.date))).sort();
  const hrv = dates.map((date) => ({ date, v: (nights.find((n) => n.date === date && n.hrv > 0) || {}).hrv }));
  const rest = dates.map((date) => ({ date, v: restBy[date] }));
  function flags(date) {
    const h = (hrv.find((p) => p.date === date) || {}).v, r = (rest.find((p) => p.date === date) || {}).v;
    const hr = normalRange(hrv, date, 3), rr = normalRange(rest, date, 1.5);
    return { date, hrv: h, rest: r, hrvRange: hr, restRange: rr, lowHrv: !!(h && hr && h < hr.low), highRest: !!(r && rr && r > rr.high) };
  }
  const latest = dates.filter((d) => d <= today).pop();
  if (!latest || latest < addDays(today, -1)) return null;
  const now = flags(latest), before = flags(addDays(latest, -1));
  now.advice = now.lowHrv && now.highRest && before.lowHrv && before.highRest;
  return now;
}

// ---------------- Energy level (pure): our own 0 to 100 estimate, like a body battery ----------------

/** The energy constants, in one place. */
const E = {
  /** Minutes of sleep that make a full night. */
  FULL_NIGHT_MIN: 480,
  /** The share of what the evening lacks (to 100) a usual full night gives back; a short night gives its share of it. */
  NIGHT_REFILL: 0.85,
  /** The recharge level a usual night has: the night's refill scales with recharge / this. */
  USUAL_RECHARGE: 70,
  /** The least and most a night's quality scales its gain. */
  QUALITY_MIN: 0.5, QUALITY_MAX: 1.4,
  /** Without a recharge level: points of quality per point of nervous system charge (-10 to +10). */
  ANS_QUALITY_PER_POINT: 0.04,
  /** Points added or taken at most for last night's HRV above or below the usual one. */
  HRV_ADJUST_MAX: 10,
  /** Points per 1 % of HRV above or below the usual one. */
  HRV_ADJUST_PER_PCT: 0.5,
  /** The evening value assumed when the day before is not known. */
  EVENING_DEFAULT: 35,
  /** Points an awake hour costs by itself. */
  AWAKE_DRAIN_PER_HOUR: 2,
  /** Points per 100 kcal burned above the quiet hours' level. */
  ACTIVITY_DRAIN_PER_100KCAL: 5,
  /** Activity drain is this much higher during a workout. */
  WORKOUT_FACTOR: 1.5,
  /** Points a workout hour costs when its hours have no energy. */
  WORKOUT_DRAIN_PER_HOUR: 15,
  /** Quiet hours' energy assumed when the day has too few hours, kcal an hour. */
  QUIET_KCAL_DEFAULT: 75,
  /** Points a minute of stress costs, by level (calm, low, medium, high). */
  STRESS_DRAIN_PER_MIN: [0, 0.02, 0.1, 0.2],
  /** Points a calm minute while still and awake gives back. */
  CALM_GAIN_PER_MIN: 0.05,
  /** Minutes between chart points. */
  POINT_MIN: 15,
  /** Where the day starts without a known wake-up time, minutes after midnight. */
  WAKE_DEFAULT_MIN: 7 * 60,
};

const clamp100 = (v) => Math.max(0, Math.min(100, v));

// The morning start from the night: the evening before carried in, plus a share of what it lacked that the night gave
// back (by its length and quality). night: NightRecord of the date (or null), evening: last value of the day before (or
// null), usualHrv: ms (or null). Without a night: {start: null, known: false} (no energy is shown).
function morningStart(night, evening, usualHrv) {
  const carry = clamp100(typeof evening === "number" ? evening : E.EVENING_DEFAULT);
  if (!night || !(night.totalMin > 0)) return { start: null, known: false };
  let quality = 1;
  if (typeof night.rechargeLevel === "number") quality = night.rechargeLevel / E.USUAL_RECHARGE;
  else if (typeof night.ansCharge === "number") quality = 1 + night.ansCharge * E.ANS_QUALITY_PER_POINT;
  quality = Math.max(E.QUALITY_MIN, Math.min(E.QUALITY_MAX, quality));
  const usual = night.hrvUsual > 0 ? night.hrvUsual : usualHrv;
  const hrvAdjust = night.hrv > 0 && usual > 0
    ? Math.max(-E.HRV_ADJUST_MAX, Math.min(E.HRV_ADJUST_MAX, (night.hrv / usual - 1) * 100 * E.HRV_ADJUST_PER_PCT)) : 0;
  const share = Math.min(1, (Math.min(night.totalMin, E.FULL_NIGHT_MIN) / E.FULL_NIGHT_MIN) * E.NIGHT_REFILL * quality);
  const gain = (100 - carry) * share;
  return { start: Math.round(clamp100(carry + gain + hrvAdjust)), known: true };
}

// The day's energy line. input: {date, slots (scoreDay), hours, workouts (epoch ms),
// wake (minute the day starts, local), end (minute it stops: now, bedtime or midnight), start (0 to 100)}.
// Each still slot counts whole (its len) at the step that holds its start.
// Gives {points: [{m, v}], end: last value}.
function energyDay(input) {
  const day0 = minutesOf(input.date);
  const from = input.wake ?? day0 + E.WAKE_DEFAULT_MIN;
  const to = Math.min(input.end ?? day0 + 1440, day0 + 1440);
  const st = hourStates(input.hours || []);
  const quiet = st.quiet ?? E.QUIET_KCAL_DEFAULT;
  const kcalBy = {};
  for (const h of input.hours || []) { const m = minutesOf(h.start); if (m !== null && typeof h.kcal === "number") kcalBy[Math.floor(m / 60)] = h.kcal; }
  const workouts = (input.workouts || []).filter((w) => w.start).map((w) => {
    const a = localMinutes(w.start);
    return [a, w.end ? localMinutes(w.end) : a + Math.round((w.totalSec || 3600) / 60)];
  });
  const slots = input.slots || [];
  let v = clamp100(input.start), si = 0;
  const points = [{ m: from, v: Math.round(v) }];
  for (let m = from; m < to; m += 5) {
    const step = Math.min(5, to - m);
    const inWorkout = workouts.some(([a, b]) => m >= a && m < b);
    v -= (E.AWAKE_DRAIN_PER_HOUR * step) / 60;
    const kcal = kcalBy[Math.floor(m / 60)];
    if (typeof kcal === "number") v -= ((Math.max(0, kcal - quiet) / 100) * E.ACTIVITY_DRAIN_PER_100KCAL * step / 60) * (inWorkout ? E.WORKOUT_FACTOR : 1);
    else if (inWorkout) v -= (E.WORKOUT_DRAIN_PER_HOUR * step) / 60;
    while (si < slots.length && slots[si].m < m) si++;
    for (; si < slots.length && slots[si].m < m + step; si++) {
      const s = slots[si];
      if (!s.still) continue;
      const len = Math.max(0, Math.min(s.len, to - s.m));
      v += s.level === 0 ? E.CALM_GAIN_PER_MIN * len : -E.STRESS_DRAIN_PER_MIN[s.level] * len;
    }
    v = clamp100(v);
    if ((m + step - from) % E.POINT_MIN === 0 || m + step >= to) points.push({ m: m + step, v: Math.round(v) });
  }
  return { points, end: Math.round(v) };
}

// ---------------- Reading the app's history ----------------

// pre: {samples, hours} already read for the date (else read here).
async function readDay(date, rest, max, energy, pre) {
  const range = { from: date, to: date };
  const [samples, hours, workouts, nights] = await Promise.all([
    pre ? pre.samples : history("heart_rate", range), pre ? pre.hours : history("hours", range),
    // From the day before: a workout that starts before midnight and ends after it.
    history("workouts", { from: addDays(date, -1), to: date }),
    history("nights", { from: date, to: addDays(date, 1) }),
  ]);
  const sleeps = nights.filter((n) => n.fellAsleep && n.wokeUp).map((n) => [minutesOf(n.fellAsleep), minutesOf(n.wokeUp)]);
  const r = scoreDay({ date, samples, hours, workouts, sleeps, rest, max });
  const night = nights.find((n) => n.date === date) || null;
  r.day.hn = hours.length;
  r.day.night = !!(night && night.totalMin > 0);
  if (energy) {
    const next = nights.find((n) => n.date === addDays(date, 1));
    const wake = night && night.wokeUp ? minutesOf(night.wokeUp) : null;
    const bed = next && next.fellAsleep ? minutesOf(next.fellAsleep) : null;
    const end = Math.min(bed ?? Infinity, energy.nowMin ?? Infinity);
    const s = morningStart(night, energy.evening, energy.usualHrv);
    // Without the night the start is not known: no energy rather than a made-up one.
    if (s.known && (wake === null || end >= wake)) {
      const e = energyDay({ date, slots: r.slots, hours, workouts, wake, end: isFinite(end) ? end : null, start: s.start });
      r.day.energy = { start: s.start, end: e.end, p: e.points.map((p) => [p.m - minutesOf(date), p.v]) };
    }
  }
  return r;
}

// This instance's watch (several watches at once), else the watch of the last health read, else the connected one.
let eventWatch = null;
function ownWatch() {
  try {
    const ws = context().watches || [];
    const id = (plugin.watch && plugin.watch.id) || eventWatch;
    return ws.find((x) => x.id === id) || ws.find((x) => x.connected) || ws[0] || {};
  } catch (e) { return {}; }
}
function profile() { return ownWatch().profile || {}; }
function phone() { try { return context().phone || {}; } catch (e) { return {}; } }
function watchSettings() { return ownWatch().settings || {}; }

function minutesOfDay(hhmm) { const m = /^(\d\d?):(\d\d)/.exec(String(hhmm || "")); return m ? +m[1] * 60 + +m[2] : null; }
// The night: always 22:00 to 09:00, and also the watch's night window and bedtime to wake-up when it has them.
function nightSpans(ws) {
  const spans = [[NIGHT_FROM * 60, NIGHT_TO * 60]];
  for (const [a, b] of [["night_start", "night_end"], ["bedtime", "wake_time"]]) {
    const x = minutesOfDay(ws && ws[a]), y = minutesOfDay(ws && ws[b]);
    if (x !== null && y !== null && x !== y) spans.push([x, y]);
  }
  return spans;
}
function inNight(ms, spans) {
  const d = new Date(ms), m = d.getHours() * 60 + d.getMinutes();
  return spans.some(([a, b]) => (a < b ? m >= a && m < b : m >= a || m < b));
}

let running = null;
function serial(fn) {
  const next = (running || Promise.resolve()).then(fn, fn).catch((e) => log("Stress: " + (e && e.message ? e.message : e)));
  running = next;
  return next;
}

let lastRunLine = null, lastHeld = null;
async function refresh(why) {
  const nowMs = Date.now();
  const today = dateOf(nowMs);
  let todaySlots = [];
  try {
    todaySlots = await update(why, nowMs, today);
  } catch (e) {
    log("Stress: " + why + " run failed: " + (e && e.message ? e.message : e));
  }
  try { breathe(todaySlots, nowMs); } catch (e) { log("Stress: breathing prompt failed: " + (e && e.message ? e.message : e)); }
  show(today, todaySlots, nowMs);
  const line = "Stress: " + ((storage.get("d:" + today) || {}).min ?? "-") + " min today";
  if (line !== lastRunLine) { lastRunLine = line; log(line + " (" + why + ")"); }
}

// Scores the days that need it, the morning check; gives today's slots.
async function update(why, nowMs, today) {
  const days = await history("days", { from: addDays(today, -90), to: today });
  const observed = days.reduce((m, d) => (d.hrMax > m ? d.hrMax : m), 0);
  const max = maxHeartRate(profile().birthDate, today, observed);
  const nights = await history("nights", { from: addDays(today, -(NORMAL_MAX + 2)), to: today });
  const nightOn = {};
  for (const n of nights) if (n.totalMin > 0) nightOn[n.date] = true;
  // Today and yesterday every time (late reads). Older days: missing ones, ones whose resting heart rate or night changed
  // since they were scored, and on a health read (when late data comes in) days 2 to LATE_DAYS back whose heart rate
  // samples or hours changed. At most BACKFILL_PER_RUN a run, newest first.
  const todo = [today, addDays(today, -1)];
  const pre = {};
  const energyOn = settings.energy !== false;
  const changed = (d, stored) => stored === undefined || stored.rest !== (restFor(d, days) ?? undefined) ||
    (stored.night !== undefined && stored.night !== !!nightOn[d]) || (energyOn && stored.en === false);
  const most = 2 + (why === "settings" ? BACKFILL_SETTINGS : BACKFILL_PER_RUN);
  if (why === "health read") {
    const range = { from: addDays(today, -LATE_DAYS), to: addDays(today, -2) };
    const [hr, hrs] = await Promise.all([history("heart_rate", range), history("hours", range)]);
    for (let i = 2; i <= LATE_DAYS; i++) pre[addDays(today, -i)] = { samples: [], hours: [] };
    for (const s of hr) { const p = pre[String(s.time).slice(0, 10)]; if (p) p.samples.push(s); }
    for (const h of hrs) { const p = pre[String(h.start).slice(0, 10)]; if (p) p.hours.push(h); }
    for (let i = 2; i <= LATE_DAYS && todo.length < most; i++) {
      const d = addDays(today, -i), stored = storage.get("d:" + d), p = pre[d];
      if (changed(d, stored) || stored.n !== p.samples.length || stored.hn !== p.hours.length) todo.push(d);
    }
  }
  for (let i = 2; i < CHART_DAYS && todo.length < most; i++) {
    const d = addDays(today, -i);
    if (!todo.includes(d) && changed(d, storage.get("d:" + d))) todo.push(d);
  }
  todo.sort();
  const usualHrv = median(nights.map((n) => n.hrv).filter((x) => x > 0));
  const nowMin = localMinutes(nowMs);
  let todaySlots = [];
  for (const date of todo) {
    const rest = restFor(date, days);
    if (!rest) { storage.set("d:" + date, { min: null, night: !!nightOn[date], en: energyOn, at: nowMs }); continue; }
    const prev = storage.get("d:" + addDays(date, -1));
    const energy = !energyOn ? null : { evening: prev && prev.energy ? prev.energy.end : null, usualHrv, nowMin: date === today ? nowMin : null };
    const r = await readDay(date, rest, max, energy, pre[date]);
    storage.set("d:" + date, { ...r.day, en: energyOn, at: nowMs });
    if (date === today) todaySlots = r.slots;
  }
  for (const k of storage.keys()) if (k.startsWith("d:") && k.slice(2) < addDays(today, -KEEP_DAYS)) storage.remove(k);
  const check = morningCheck(nights, days, today);
  if (check && (storage.get("morning") || {}).date !== check.date) {
    log("Morning check " + check.date + ": HRV " + (check.lowHrv ? "low" : check.hrv ? "normal" : "not read") + ", resting heart rate " +
      (check.highRest ? "high" : check.rest ? "normal" : "not read") + (check.advice ? ", advice shown" : ""));
  }
  // An old check (no night since) is not kept: its advice would stay forever.
  if (check) storage.set("morning", check); else storage.remove("morning");
  return todaySlots;
}

// ---------------- Breathing prompt ----------------

function breathe(slots, nowMs) {
  const nowMin = localMinutes(nowMs);
  let waiting = storage.get("prompt");
  if (waiting) {
    // Today's slots hold the result; a prompt from yesterday has none of its own any more.
    const r = dateOf(waiting.at) === dateOf(nowMs) ? promptResult(waiting, slots, nowMin) : null;
    if (r || nowMin > waiting.atMin + 90) {
      storage.remove("prompt");
      const line = r ? (r.dropped ? "dropped" : "did not drop") : "no heart rate after it";
      log("Breathing prompt at " + format.time(waiting.at) + ": heart rate " + line);
      const list = (storage.get("prompts") || []).concat([{ at: waiting.at, before: waiting.bpm, after: r ? r.after : null, dropped: r ? r.dropped : false }]).slice(-5);
      storage.set("prompts", list);
      waiting = null;
    }
  }
  if (!settings.prompt) return;
  const need = Number(settings.prompt_minutes) || 20;
  const due = promptDue(slots, nowMin, need);
  if (!due) { lastHeld = null; return; }
  const p = phone();
  const why = p.asleep === true ? "asleep" : p.driving === true ? "driving" : p.dnd === true ? "Do Not Disturb" :
    inNight(nowMs, nightSpans(watchSettings())) ? "night" :
    nowMs - (storage.get("lastPrompt") || 0) < PROMPT_GAP_MS ? "within 2 h of the last" : waiting ? "one waiting" : null;
  if (why) { if (why !== lastHeld) { lastHeld = why; log("Breathing prompt due, not sent: " + why); } return; }
  lastHeld = null;
  // Kept as sent also when refused, so a refusal is not tried again every run.
  storage.set("lastPrompt", nowMs);
  try {
    watch.notify(t("prompt_title"), t("prompt_text"), { reason: t("prompt_reason", { minutes: need }), deadline: nowMs + PROMPT_DEADLINE_MS });
  } catch (e) {
    log("Breathing prompt refused: " + (e && e.message ? e.message : e));
    return;
  }
  storage.set("prompt", { at: nowMs, atMin: nowMin, bpm: due.bpm });
  log("Breathing prompt sent: " + need + " min high while still");
}

// ---------------- Blocks ----------------

function minText(min) {
  if (min < 60) return t("min", { n: format.number(min) });
  return t("h_min", { h: format.number(Math.floor(min / 60)), m: format.number(min % 60) });
}

function blocks(today, slots, nowMs) {
  const d = storage.get("d:" + today) || {};
  const nowMin = localMinutes(nowMs);
  const recent = slots.filter((s) => s.still && s.m >= nowMin - 30).pop();
  const known = typeof d.min === "number";
  const sub = !known ? (d.rest ? t("no_hr") : t("no_rest")) : recent ? t("now", { level: t("level_" + LEVELS[recent.level]) }) : t("calm_share", { calm: minText(d.lv ? d.lv[0] + d.lv[1] : 0) });
  const hoursNow = new Date(nowMs).getHours();
  // An hour the clock skips (summer time) has no point, so no two points share a time.
  const hourPoints = (d.hours || new Array(24).fill(0)).map((y, h) => ({ t: msOf(today, h * 60), y: h > hoursNow ? null : y }))
    .filter((p, h) => new Date(p.t).getHours() === h);
  const m = storage.get("morning");
  // The advice is about today: only for a check of today's night.
  const advice = m && m.advice && m.date === today ? { type: "note", text: t("advice"), tone: "warn" } : null;
  const stressValue = { type: "value", label: t("today_label"), value: known ? d.min : "-", unit: t("unit_min"), sub };
  const stressHours = { type: "chart", label: t("per_hour"), kind: "bar", yUnit: t("unit_min"), points: hourPoints };
  const days = [];
  for (let i = CHART_DAYS - 1; i >= 0; i--) { const date = addDays(today, -i); days.push([date, storage.get("d:" + date) || {}]); }
  const stressDays = { type: "chart", label: t("per_day"), kind: "bar", yUnit: t("unit_min"), ranges: ["week", "month"], range: "week",
    points: days.map(([date, r]) => ({ t: msOf(date), y: typeof r.min === "number" ? r.min : null })) };
  const out = [];
  const en = settings.energy !== false ? d.energy : null;
  // The advice first, so the Today card (the first 3 blocks) shows it in both modes.
  if (advice) out.push(advice);
  const line = en && en.p.length > 1;
  if (settings.energy !== false) {
    // Today card: energy now, its line over the day, stress per hour.
    const last = en && en.p.length ? en.p[en.p.length - 1][1] : null;
    out.push({ type: "value", label: t("energy_label"), value: last ?? "-",
      sub: en ? t("energy_sub", { start: format.number(en.start), stress: known ? minText(d.min) : "-" }) : d.night === false && d.at ? t("energy_no_night") : t("energy_wait") });
    const seen = new Set();
    out.push(line ? { type: "chart", label: t("energy_day"), kind: "line",
      points: en.p.map(([o, v]) => ({ t: msOf(today, o), y: v })).filter((p) => !seen.has(p.t) && seen.add(p.t)) }
      : { type: "note", text: t("energy_how") });
    out.push(stressHours);
    out.push(stressValue, stressDays);
    out.push({ type: "chart", label: t("energy_days"), kind: "line", ranges: ["week", "month"], range: "week", series: [
      { label: t("energy_morning"), points: days.map(([date, r]) => ({ t: msOf(date), y: r.energy ? r.energy.start : null })) },
      { label: t("energy_evening"), points: days.map(([date, r]) => ({ t: msOf(date), y: r.energy && date !== today ? r.energy.end : null })) },
    ] });
  } else {
    out.push(stressValue, stressHours);
    if (!advice) out.push({ type: "note", text: t("how") });
    out.push(stressDays);
  }
  if (m && (m.hrv || m.rest)) {
    const items = [];
    const range = (r) => (r ? t("normal", { low: format.number(Math.round(r.low)), high: format.number(Math.round(r.high)) }) : t("normal_wait", { n: NORMAL_MIN }));
    if (m.hrv) items.push({ title: t("hrv"), sub: range(m.hrvRange), trailing: t("ms", { n: format.number(m.hrv) }) + (m.lowHrv ? " " + t("mark_low") : "") });
    if (m.rest) items.push({ title: t("rest"), sub: range(m.restRange), trailing: t("bpm", { n: format.number(m.rest) }) + (m.highRest ? " " + t("mark_high") : "") });
    out.push({ type: "list", label: t("morning_label", { date: format.date(msOf(m.date)) }), items });
  }
  const prompts = storage.get("prompts") || [];
  if (prompts.length) {
    out.push({ type: "list", label: t("prompts_label"), items: prompts.slice().reverse().map((p) => ({
      title: dateOf(p.at) === today ? format.time(p.at) : t("date_time", { date: format.date(p.at), time: format.time(p.at) }),
      sub: p.after === null ? t("prompt_no_hr") : (p.dropped ?? p.after < p.before) ? t("prompt_dropped") : t("prompt_same"),
      trailing: p.after === null ? t("bpm", { n: format.number(p.before) }) : t("bpm_change", { from: format.number(p.before), to: format.number(p.after) }),
    })) });
  }
  if (settings.energy !== false || advice) out.push({ type: "note", text: t("how") });
  if (settings.energy !== false && line) out.push({ type: "note", text: t("energy_how") });
  return out;
}

function show(today, slots, nowMs) { ui.show(blocks(today, slots, nowMs), { today: true }); }

every(15, () => serial(() => refresh("timer")));
on("PLUGIN_STARTED", () => serial(() => refresh("start")));
// Energy switched on: the days scored without it are scored again, more of them a run.
on("SETTINGS_CHANGED", () => serial(() => refresh("settings")));
on("WATCH_HEALTH_READ_DONE", (e) => { if (e && e.watch) eventWatch = e.watch; return serial(() => refresh("health read")); });

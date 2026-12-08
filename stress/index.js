// Stress: an estimate from heart rate while still. The watch (H5600) has no beat-to-beat HRV by day, so a slot counts
// as stress when its heart rate is clearly above the person's own resting heart rate while they barely move.
// Score per heart rate sample: % of heart rate reserve above rest, (bpm - rest) / (max - rest). Levels: calm, low,
// medium, high; medium and high are stress minutes. Not counted: hours with many steps or high energy, the first
// 15 min after such an hour, workouts and 15 min after them, and sleep.
// Optional breathing prompt (setting, off): N min of high stress while still, awake, not driving, not at night, at
// most once per 2 h; afterwards a log line says whether the heart rate dropped.
// Morning check: last night's HRV and resting heart rate against the person's own normal range (7 to 30 nights
// before); 2 days in a row with low HRV and a high resting heart rate give one plain advice line.
// Energy level (setting, on): our own 0 to 100 estimate from the night, activity and stress (constants E below).
// Storage: "d:<date>" one day ({min, hours[24], lv[4], rest, max, at, energy: {start, end, p: [[minute, value]]}}), "prompt" (a prompt waiting for its result),
// "prompts" (the last results), "lastPrompt" (ms), "morning" (the last check).

const BOUNDS = [10, 20, 35]; // % of heart rate reserve where low, medium and high start
const STRESS_LEVEL = 2; // medium and high count as stress minutes
const STILL_STEPS = 500; // steps an hour (about 8 a minute) still counts as sitting
const AFTER_ACTIVE_MIN = 15;
const SLOT_MAX_MIN = 10; // a sample stands for at most this long
const KEEP_DAYS = 60;
const CHART_DAYS = 30;
const BACKFILL_PER_RUN = 2;
const PROMPT_GAP_MS = 2 * 3600000;
const NIGHT_FROM = 22, NIGHT_TO = 9; // no prompt from 22:00 to 09:00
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

// Age-predicted maximum (Tanaka, 208 - 0.7 x age), raised to the highest the person reached (90 days, plausible).
function maxHeartRate(birthDate, todayDate, observed) {
  let predicted = null;
  if (birthDate && /^\d{4}-\d\d-\d\d$/.test(birthDate)) {
    let age = +todayDate.slice(0, 4) - +birthDate.slice(0, 4);
    if (todayDate.slice(5) < birthDate.slice(5)) age--;
    if (age >= 10 && age <= 100) predicted = Math.round(208 - 0.7 * age);
  }
  const seen = typeof observed === "number" && observed >= 120 && observed <= 220 ? observed : null;
  if (predicted && seen) return Math.max(predicted, seen);
  return predicted || seen || 190;
}

// The resting heart rate of a day: its own, else the middle of the 14 days before.
function restFor(date, days) {
  const own = days.find((d) => d.date === date);
  if (own && own.hrRest > 0) return own.hrRest;
  const before = days.filter((d) => d.date < date && d.date >= addDays(date, -14)).map((d) => d.hrRest).filter((x) => x > 0);
  return before.length ? Math.round(median(before)) : null;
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
  return state; // absolute hour -> true still, false active; absent: no record (counted as still)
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
  let minutes = 0;
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const gap = i + 1 < samples.length ? samples[i + 1].m - s.m : null;
    const len = gap !== null && gap <= SLOT_MAX_MIN ? Math.max(1, gap) : usual; // the last of a stretch: the usual gap
    const ok = rest > 0 && still[Math.floor(s.m / 60)] !== false && !busy.some(([a, b]) => s.m >= a && s.m < b);
    const pct = rest > 0 ? reservePct(s.bpm, rest, max) : 0;
    const level = levelOf(pct);
    slots.push({ m: s.m, len, bpm: s.bpm, pct, level, still: ok });
    if (!ok) continue;
    lv[level] += len;
    if (level >= STRESS_LEVEL) { minutes += len; hoursMin[Math.floor((s.m - day0) / 60)] += len; }
  }
  return { day: { min: Math.round(minutes), hours: hoursMin.map(Math.round), lv: lv.map(Math.round), rest, max }, slots };
}

// A breathing prompt is due: the last `need` minutes of slots, ending within 15 min of nowMin, are all still and high,
// without a gap. Gives {from, bpm} (the average heart rate of that stretch) or null.
function promptDue(slots, nowMin, need) {
  if (!slots.length) return null;
  const last = slots[slots.length - 1];
  if (last.m < nowMin - 15 || last.m > nowMin + 1) return null;
  const end = last.m + last.len;
  let covered = 0, sum = 0, n = 0;
  for (let i = slots.length - 1; i >= 0; i--) {
    const s = slots[i];
    if (!s.still || s.level < 3) return null;
    if (i + 1 < slots.length && slots[i + 1].m - s.m > SLOT_MAX_MIN) return null;
    sum += s.bpm; n++;
    covered = end - s.m;
    if (covered >= need) return { from: s.m, bpm: Math.round(sum / n) };
  }
  return null;
}

// The result of a prompt at atMin: the average heart rate 3 to 15 min after it, against before.
function promptResult(prompt, slots) {
  const after = slots.filter((s) => s.m >= prompt.atMin + 3 && s.m <= prompt.atMin + 15).map((s) => s.bpm);
  if (!after.length) return null;
  const bpm = Math.round(after.reduce((a, b) => a + b, 0) / after.length);
  return { before: prompt.bpm, after: bpm, dropped: bpm < prompt.bpm };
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

// Morning check. nights: NightRecord[] (hrv), days: DayRecord[] (hrRest; else the night's heart rate), today "YYYY-MM-DD".
// Gives {date, hrv, rest, hrvRange, restRange, lowHrv, highRest, advice} for the latest night, or null.
function morningCheck(nights, days, today) {
  const restBy = {};
  for (const d of days) if (d.hrRest > 0) restBy[d.date] = d.hrRest;
  const dates = Array.from(new Set(nights.map((n) => n.date))).sort();
  const hrv = dates.map((date) => ({ date, v: (nights.find((n) => n.date === date && n.hrv > 0) || {}).hrv }));
  const rest = dates.map((date) => ({ date, v: restBy[date] || (nights.find((n) => n.date === date && n.heartRate > 0) || {}).heartRate }));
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
  /** Points a full hour of sleep gives back at a usual night (recharge 70). */
  SLEEP_GAIN_PER_HOUR: 10,
  /** The recharge level a usual night has: the night's gain scales with recharge / this. */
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
  /** Points an hour of daytime sleep (a nap) gives back. */
  NAP_GAIN_PER_HOUR: 15,
  /** Minutes between chart points. */
  POINT_MIN: 15,
  /** Where the day starts without a known wake-up time, minutes after midnight. */
  WAKE_DEFAULT_MIN: 7 * 60,
};

const clamp100 = (v) => Math.max(0, Math.min(100, v));

// The morning start from the night: the evening before carried in, plus what the night gave back.
// night: NightRecord of the date (or null), evening: last value of the day before (or null), usualHrv: ms (or null).
function morningStart(night, evening, usualHrv) {
  const carry = typeof evening === "number" ? evening : E.EVENING_DEFAULT;
  if (!night || !(night.totalMin > 0)) return { start: Math.round(clamp100(carry + 7 * E.SLEEP_GAIN_PER_HOUR)), known: false };
  let quality = 1;
  if (typeof night.rechargeLevel === "number") quality = night.rechargeLevel / E.USUAL_RECHARGE;
  else if (typeof night.ansCharge === "number") quality = 1 + night.ansCharge * E.ANS_QUALITY_PER_POINT;
  quality = Math.max(E.QUALITY_MIN, Math.min(E.QUALITY_MAX, quality));
  const usual = night.hrvUsual > 0 ? night.hrvUsual : usualHrv;
  const hrvAdjust = night.hrv > 0 && usual > 0
    ? Math.max(-E.HRV_ADJUST_MAX, Math.min(E.HRV_ADJUST_MAX, (night.hrv / usual - 1) * 100 * E.HRV_ADJUST_PER_PCT)) : 0;
  const gain = (night.totalMin / 60) * E.SLEEP_GAIN_PER_HOUR * quality;
  return { start: Math.round(clamp100(carry + gain + hrvAdjust)), known: true };
}

// The day's energy line. input: {date, slots (scoreDay), hours, workouts (epoch ms), naps: [[fromMin, toMin]],
// wake (minute the day starts, local), end (minute it stops: now, bedtime or midnight), start (0 to 100)}.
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
  const naps = input.naps || [];
  const slots = input.slots || [];
  let v = clamp100(input.start), si = 0;
  const points = [{ m: from, v: Math.round(v) }];
  for (let m = from; m < to; m += 5) {
    const step = Math.min(5, to - m);
    const inNap = naps.some(([a, b]) => m >= a && m < b);
    const inWorkout = workouts.some(([a, b]) => m >= a && m < b);
    if (inNap) v += (E.NAP_GAIN_PER_HOUR * step) / 60;
    else {
      v -= (E.AWAKE_DRAIN_PER_HOUR * step) / 60;
      const kcal = kcalBy[Math.floor(m / 60)];
      if (typeof kcal === "number") v -= ((Math.max(0, kcal - quiet) / 100) * E.ACTIVITY_DRAIN_PER_100KCAL * step / 60) * (inWorkout ? E.WORKOUT_FACTOR : 1);
      else if (inWorkout) v -= (E.WORKOUT_DRAIN_PER_HOUR * step) / 60;
      while (si < slots.length && slots[si].m < m) si++;
      for (let j = si; j < slots.length && slots[j].m < m + step; j++) {
        const s = slots[j];
        if (!s.still) continue;
        const len = Math.min(s.len, m + step - s.m);
        v += s.level === 0 ? E.CALM_GAIN_PER_MIN * len : -E.STRESS_DRAIN_PER_MIN[s.level] * len;
      }
    }
    v = clamp100(v);
    if ((m + step - from) % E.POINT_MIN === 0 || m + step >= to) points.push({ m: m + step, v: Math.round(v) });
  }
  return { points, end: Math.round(v) };
}

// ---------------- Reading the app's history ----------------

async function readDay(date, rest, max, energy) {
  const range = { from: date, to: date };
  const [samples, hours, workouts, nights] = await Promise.all([
    history("heart_rate", range), history("hours", range), history("workouts", range),
    history("nights", { from: date, to: addDays(date, 1) }),
  ]);
  const sleeps = nights.filter((n) => n.fellAsleep && n.wokeUp).map((n) => [minutesOf(n.fellAsleep), minutesOf(n.wokeUp)]);
  const r = scoreDay({ date, samples, hours, workouts, sleeps, rest, max });
  if (energy) {
    const night = nights.find((n) => n.date === date) || null;
    const next = nights.find((n) => n.date === addDays(date, 1));
    const wake = night && night.wokeUp ? minutesOf(night.wokeUp) : null;
    const bed = next && next.fellAsleep ? minutesOf(next.fellAsleep) : null;
    const end = Math.min(bed ?? Infinity, energy.nowMin ?? Infinity);
    const naps = sleeps.filter(([a]) => wake !== null && a > wake && (bed === null || a < bed));
    const s = morningStart(night, energy.evening, energy.usualHrv);
    const e = energyDay({ date, slots: r.slots, hours, workouts, naps, wake, end: isFinite(end) ? end : null, start: s.start });
    r.day.energy = { start: s.start, end: e.end, p: e.points.map((p) => [p.m - minutesOf(date), p.v]) };
  }
  return r;
}

function profile() {
  try {
    const ws = context().watches || [];
    const w = ws.find((x) => x.connected) || ws[0];
    return (w && w.profile) || {};
  } catch (e) { return {}; }
}
function phone() { try { return context().phone || {}; } catch (e) { return {}; } }

let running = null;
function serial(fn) {
  const next = (running || Promise.resolve()).then(fn, fn).catch((e) => log("Stress: " + (e && e.message ? e.message : e)));
  running = next;
  return next;
}

async function refresh(why) {
  const nowMs = Date.now();
  const today = dateOf(nowMs);
  const days = await history("days", { from: addDays(today, -90), to: today });
  const observed = days.reduce((m, d) => (d.hrMax > m ? d.hrMax : m), 0);
  const max = maxHeartRate(profile().birthDate, today, observed);
  // Today and yesterday every time (late reads), older missing days a few at a time.
  const todo = [today, addDays(today, -1)];
  for (let i = 2; i < CHART_DAYS && todo.length < 2 + BACKFILL_PER_RUN; i++) {
    const d = addDays(today, -i);
    if (storage.get("d:" + d) === undefined) todo.push(d);
  }
  todo.sort();
  const nights = await history("nights", { from: addDays(today, -(NORMAL_MAX + 2)), to: today });
  const usualHrv = median(nights.map((n) => n.hrv).filter((x) => x > 0));
  const nowMin = localMinutes(nowMs);
  let todaySlots = [];
  for (const date of todo) {
    const rest = restFor(date, days);
    if (!rest) { if (date !== today && storage.get("d:" + date) === undefined) storage.set("d:" + date, { min: null }); continue; }
    const prev = storage.get("d:" + addDays(date, -1));
    const energy = settings.energy === false ? null : { evening: prev && prev.energy ? prev.energy.end : null, usualHrv, nowMin: date === today ? nowMin : null };
    const r = await readDay(date, rest, max, energy);
    storage.set("d:" + date, { ...r.day, at: nowMs });
    if (date === today) todaySlots = r.slots;
  }
  for (const k of storage.keys()) if (k.startsWith("d:") && k.slice(2) < addDays(today, -KEEP_DAYS)) storage.remove(k);
  const check = morningCheck(nights, days, today);
  if (check && (storage.get("morning") || {}).date !== check.date) {
    log("Morning check " + check.date + ": HRV " + (check.hrv ?? "-") + " ms, resting " + (check.rest ?? "-") + " bpm" +
      (check.lowHrv ? ", HRV low" : "") + (check.highRest ? ", resting high" : "") + (check.advice ? ", advice shown" : ""));
  }
  if (check) storage.set("morning", check);
  breathe(todaySlots, nowMs);
  show(today, todaySlots, nowMs);
  log("Stress " + why + ": " + ((storage.get("d:" + today) || {}).min ?? "-") + " min today, max " + max);
}

// ---------------- Breathing prompt ----------------

function breathe(slots, nowMs) {
  const nowMin = localMinutes(nowMs);
  const waiting = storage.get("prompt");
  if (waiting) {
    const r = promptResult(waiting, slots);
    if (r || nowMin > waiting.atMin + 90) {
      storage.remove("prompt");
      const line = r ? (r.dropped ? "dropped" : "did not drop") + " from " + r.before + " to " + r.after + " bpm" : "no heart rate after it";
      log("Breathing prompt at " + format.time(waiting.at) + ": heart rate " + line);
      const list = (storage.get("prompts") || []).concat([{ at: waiting.at, before: waiting.bpm, after: r ? r.after : null }]).slice(-5);
      storage.set("prompts", list);
    }
  }
  if (!settings.prompt) return;
  const need = Number(settings.prompt_minutes) || 20;
  const due = promptDue(slots, nowMin, need);
  if (!due) return;
  const hour = new Date(nowMs).getHours();
  const p = phone();
  const why = p.asleep === true ? "asleep" : p.driving === true ? "driving" : (hour >= NIGHT_FROM || hour < NIGHT_TO) ? "night" :
    nowMs - (storage.get("lastPrompt") || 0) < PROMPT_GAP_MS ? "within 2 h of the last" : waiting ? "one waiting" : null;
  if (why) { log("Breathing prompt due, not sent: " + why); return; }
  watch.notify(t("prompt_title"), t("prompt_text"), { reason: t("prompt_reason", { minutes: need }) });
  storage.set("lastPrompt", nowMs);
  storage.set("prompt", { at: nowMs, atMin: nowMin, bpm: due.bpm });
  log("Breathing prompt sent: " + need + " min high while still, " + due.bpm + " bpm");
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
  const sub = !known ? t("no_rest") : recent ? t("now", { level: t("level_" + LEVELS[recent.level]) }) : t("calm_share", { calm: minText(d.lv ? d.lv[0] + d.lv[1] : 0) });
  const hoursNow = new Date(nowMs).getHours();
  const hourPoints = (d.hours || new Array(24).fill(0)).map((y, h) => ({ t: msOf(today, h * 60), y: h > hoursNow ? null : y }));
  const m = storage.get("morning");
  const advice = m && m.advice ? { type: "note", text: t("advice"), tone: "warn" } : null;
  const stressValue = { type: "value", label: t("today_label"), value: known ? d.min : "-", unit: t("unit_min"), sub };
  const stressHours = { type: "chart", label: t("per_hour"), kind: "bar", yUnit: t("unit_min"), points: hourPoints };
  const days = [];
  for (let i = CHART_DAYS - 1; i >= 0; i--) { const date = addDays(today, -i); days.push([date, storage.get("d:" + date) || {}]); }
  const stressDays = { type: "chart", label: t("per_day"), kind: "bar", yUnit: t("unit_min"), ranges: ["week", "month"], range: "week",
    points: days.map(([date, r]) => ({ t: msOf(date), y: typeof r.min === "number" ? r.min : null })) };
  const out = [];
  const en = settings.energy !== false ? d.energy : null;
  if (settings.energy !== false) {
    // Today card: energy now, its line over the day, stress per hour.
    const last = en && en.p.length ? en.p[en.p.length - 1][1] : null;
    out.push({ type: "value", label: t("energy_label"), value: last ?? "-",
      sub: en ? t("energy_sub", { start: format.number(en.start), stress: minText(known ? d.min : 0) }) : t("energy_wait") });
    out.push(en && en.p.length > 1 ? { type: "chart", label: t("energy_day"), kind: "line", points: en.p.map(([o, v]) => ({ t: msOf(today, o), y: v })) }
      : { type: "note", text: t("energy_how") });
    out.push({ ...stressHours, label: t("stress_per_hour") });
    if (advice) out.push(advice);
    out.push(stressValue, stressDays);
    out.push({ type: "chart", label: t("energy_days"), kind: "line", ranges: ["week", "month"], range: "week", series: [
      { label: t("energy_morning"), points: days.map(([date, r]) => ({ t: msOf(date), y: r.energy ? r.energy.start : null })) },
      { label: t("energy_evening"), points: days.map(([date, r]) => ({ t: msOf(date), y: r.energy && date !== today ? r.energy.end : null })) },
    ] });
  } else {
    out.push(stressValue, stressHours, advice || { type: "note", text: t("how") }, stressDays);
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
      title: format.time(p.at), sub: p.after === null ? t("prompt_no_hr") : p.after < p.before ? t("prompt_dropped") : t("prompt_same"),
      trailing: p.after === null ? t("bpm", { n: format.number(p.before) }) : t("bpm_change", { from: format.number(p.before), to: format.number(p.after) }),
    })) });
  }
  if (settings.energy !== false || advice) out.push({ type: "note", text: t("how") });
  if (settings.energy !== false) out.push({ type: "note", text: t("energy_how") });
  return out;
}

function show(today, slots, nowMs) { ui.show(blocks(today, slots, nowMs), { today: true }); }

every(15, () => serial(() => refresh("timer")));
on("WATCH_HEALTH_READ_DONE", () => serial(() => refresh("health read")));

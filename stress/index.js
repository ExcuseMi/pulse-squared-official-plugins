// Stress: an estimate from heart rate while still, against the person's own usual heart rate for that time of day.
// The watch (H5600) gives a heart rate sample about every 2 min and steps per hour only, no beat-to-beat HRV by day.
// Still: a sample in an hour of at most STILL_STEPS steps, not asleep, not in a workout, not within RECOVERY_MIN of an
// hour with more steps or of a workout (before the hour's first minutes count, the hour before must be still too; in
// its last minutes, the hour after). Without the night from the watch (not given yet) the morning is not still: it may
// be sleep. Energy (kcal) is not used.
// Baseline: per hour of the day, the median of the still samples of the 14 days before (that hour, else that hour and
// the ones next to it), once it has MIN_SAMPLES of them from MIN_DAYS days; until then the hour is learning and shows
// nothing. A still sample is a stress minute when it is at least RAISE_MIN (or 2 x the hour's spread) above that
// median, at most MAX_RAISE above it (more while still is effort without steps, cycling say), and part of a run of
// RUN_SAMPLES such samples.
// Night check: the night's sleeping heart rate (the lowest median of a 30 min stretch asleep) against the median of
// the 14 nights before (at least NIGHT_MIN of them): lower, normal or higher, and the difference in bpm. The night's
// HRV (as the watch gives it) the same way, when there is one.
// For routines: the trigger stress_hour (N stress minutes in one clock hour, N read from the routines that use it,
// once per hour for each N) and the facts hour_stress (this hour's stress minutes) and night_hr_higher. The plugin
// sends nothing to the watch itself: a routine does.
// Storage: "d:<date>" one day ({min (null: nothing judged), hours[24] (null: not judged), b[24] (the still samples'
// bpm, for later baselines), learn (still samples, no baseline yet), night {hr, hrv}, n, hn, at}), "night" (today's
// check), "fired" ({"<date>T<hour>": [N, ...]}: what stress_hour fired this hour and the one before).

const STILL_STEPS = 100; // steps in an hour (a minute of walking) that still counts as sitting
const RECOVERY_MIN = 10; // after an active hour or a workout
const SLOT_MAX_MIN = 10; // a sample stands for at most this long
const BASE_DAYS = 14;
const MIN_SAMPLES = 30, MIN_DAYS = 3; // a baseline needs this many still samples (about an hour) from this many days
const RAISE_MIN = 10, MAX_RAISE = 35; // bpm above the baseline
const RUN_SAMPLES = 3; // raised samples in a row (about 6 min) before they count
const NIGHT_STRETCH_MIN = 30, NIGHT_MIN = 5, NIGHT_DIFF = 3, HRV_DIFF = 5;
const KEEP_DAYS = 45, CHART_DAYS = 30;
const MOST_PER_RUN = 16; // days scored a run (the first run: today and the 14 days its baseline needs)
const LATE_DAYS = 6; // on a health read, days 2 to 6 back are scored again when their data changed
const HR_CHUNK_DAYS = 5; // heart rate read in parts (with the day before: 6 days, about 4300 of at most 5000 records)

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

// ---------------- Scoring (pure) ----------------

// The day's samples with whether each is still. input: {date, samples: HeartRateSample[], hours: HourRecord[] (the day
// and the hours next to it), workouts: [{start, end}] (epoch ms), sleeps: [[fromMin, toMin]] (watch local minutes)}.
// Gives slots [{m, len, bpm, still}] and b: the still samples' bpm by hour.
function stillDay(input) {
  const day0 = minutesOf(input.date);
  const stepsBy = {}; // absolute hour -> steps
  for (const h of input.hours || []) { const m = minutesOf(h.start); if (m !== null) stepsBy[Math.floor(m / 60)] = h.steps || 0; }
  const active = (hour) => stepsBy[hour] !== undefined && stepsBy[hour] > STILL_STEPS;
  const busy = []; // [from, to) local minutes that are not still
  for (const w of input.workouts || []) {
    if (!w.start) continue;
    const a = localMinutes(w.start);
    const b = w.end ? localMinutes(w.end) : a + Math.round((w.totalSec || 3600) / 60);
    busy.push([a, b + RECOVERY_MIN]);
  }
  for (const s of input.sleeps || []) busy.push(s);
  const samples = (input.samples || [])
    .map((s) => ({ m: minutesOf(s.time), bpm: s.bpm }))
    .filter((s) => s.m !== null && s.m >= day0 && s.m < day0 + 1440 && s.bpm > 0)
    .sort((a, b) => a.m - b.m);
  const gaps = [];
  for (let i = 1; i < samples.length; i++) gaps.push(samples[i].m - samples[i - 1].m);
  const usual = Math.min(SLOT_MAX_MIN, Math.max(1, median(gaps) || 2));
  const b = Array.from({ length: 24 }, () => []);
  const slots = [];
  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const gap = i + 1 < samples.length ? samples[i + 1].m - s.m : null;
    const len = gap !== null && gap <= SLOT_MAX_MIN ? Math.max(1, gap) : usual;
    const hour = Math.floor(s.m / 60), into = s.m - hour * 60;
    // No record for the hour: not known to be still (it may be a walk the watch has not given yet).
    const still = stepsBy[hour] !== undefined && !active(hour) &&
      !(into < RECOVERY_MIN && active(hour - 1)) && !(into >= 60 - 5 && active(hour + 1)) &&
      !busy.some(([a, z]) => s.m >= a && s.m < z);
    slots.push({ m: s.m, len, bpm: s.bpm, still });
    if (still) b[Math.floor((s.m - day0) / 60)].push(s.bpm);
  }
  return { slots, b };
}

// The baseline of each hour of the day from the days before: bs is a list of b arrays (stillDay). Each hour gives
// {mid, raise} (bpm) or null while learning: that hour's samples, else that hour's and the ones next to it, once they
// are at least MIN_SAMPLES from MIN_DAYS days.
function baselines(bs) {
  const pool = (hours) => {
    const xs = [];
    let days = 0;
    for (const b of bs) {
      let any = false;
      for (const h of hours) { const v = (b && b[(h + 24) % 24]) || []; if (v.length) { any = true; for (const x of v) xs.push(x); } }
      if (any) days++;
    }
    if (xs.length < MIN_SAMPLES || days < MIN_DAYS) return null;
    const mid = median(xs);
    const spread = median(xs.map((x) => Math.abs(x - mid)));
    return { mid, raise: Math.max(RAISE_MIN, Math.round(2 * spread)) };
  };
  return Array.from({ length: 24 }, (_, h) => pool([h]) || pool([h - 1, h, h + 1]));
}

// The stress minutes of one day: slots (stillDay), base (baselines), date. A still sample counts when it is raised
// (base.raise to MAX_RAISE above base.mid) in a run of RUN_SAMPLES raised still samples without a gap.
// Gives {min, hours[24], learn}: min and an hour null when nothing in it was judged.
function judgeDay(date, slots, base) {
  const day0 = minutesOf(date);
  const hourOf = (s) => Math.floor((s.m - day0) / 60);
  const raised = slots.map((s) => {
    const bl = s.still ? base[hourOf(s)] : null;
    return !!bl && s.bpm >= bl.mid + bl.raise && s.bpm <= bl.mid + MAX_RAISE;
  });
  const count = new Array(slots.length).fill(false);
  for (let i = 0; i < slots.length;) {
    if (!raised[i]) { i++; continue; }
    let j = i;
    while (j + 1 < slots.length && raised[j + 1] && slots[j + 1].m - slots[j].m <= SLOT_MAX_MIN) j++;
    if (j - i + 1 >= RUN_SAMPLES) for (let k = i; k <= j; k++) count[k] = true;
    i = j + 1;
  }
  const hours = new Array(24).fill(null);
  let min = null, learn = false;
  slots.forEach((s, i) => {
    if (!s.still) return;
    const h = hourOf(s);
    if (!base[h]) { learn = true; return; }
    if (hours[h] === null) hours[h] = 0;
    if (min === null) min = 0;
    if (!count[i]) return;
    // A slot that runs past the hour is split, so an hour never holds more than 60 min.
    const first = Math.min(s.len, (h + 1) * 60 - (s.m - day0));
    hours[h] += first;
    min += s.len;
    if (h + 1 < 24 && s.len > first) hours[h + 1] = (hours[h + 1] || 0) + s.len - first;
  });
  return { min: min === null ? null : Math.round(min), hours: hours.map((x) => (x === null ? null : Math.round(x))), learn: learn && min === null };
}

// The night's sleeping heart rate: the lowest median of a NIGHT_STRETCH_MIN stretch of samples asleep (at least 5 in
// it). samples: HeartRateSample[], night: NightRecord. Gives bpm or null.
function sleepingRate(samples, night) {
  if (!night || !night.fellAsleep || !night.wokeUp) return null;
  const a = minutesOf(night.fellAsleep), z = minutesOf(night.wokeUp);
  const xs = samples.map((s) => ({ m: minutesOf(s.time), bpm: s.bpm })).filter((s) => s.m !== null && s.m >= a && s.m < z && s.bpm > 0)
    .sort((p, q) => p.m - q.m);
  let best = null;
  for (let i = 0, j = 0; i < xs.length; i++) {
    while (j < xs.length && xs[j].m < xs[i].m + NIGHT_STRETCH_MIN) j++;
    if (j - i < 5) continue;
    const md = median(xs.slice(i, j).map((s) => s.bpm));
    if (best === null || md < best) best = md;
  }
  return best === null ? null : Math.round(best);
}

// One value against the nights before (their values, oldest first; the last BASE_DAYS): {usual, diff, verdict} with
// verdict "lower", "normal" or "higher" (beyond the larger of least and 1.5 x the nights' spread), or null with fewer
// than NIGHT_MIN nights.
function againstUsual(value, before, least) {
  const xs = before.filter((x) => typeof x === "number" && x > 0).slice(-BASE_DAYS);
  if (!(value > 0) || xs.length < NIGHT_MIN) return null;
  const usual = median(xs);
  const spread = median(xs.map((x) => Math.abs(x - usual)));
  const margin = Math.max(least, 1.5 * spread);
  const diff = Math.round(value - usual);
  return { usual: Math.round(usual), diff, verdict: value - usual >= margin ? "higher" : usual - value >= margin ? "lower" : "normal" };
}

// The night check of date from the stored days (each {night: {hr, hrv}}): {date, hr, hrv, hrCheck, hrvCheck, nights}.
function nightCheck(date, byDate) {
  const own = (byDate[date] || {}).night;
  if (!own || !(own.hr > 0)) return null;
  const before = [];
  for (let i = BASE_DAYS; i >= 1; i--) { const n = (byDate[addDays(date, -i)] || {}).night; if (n) before.push(n); }
  return { date, hr: own.hr, hrv: own.hrv || null, nights: before.filter((n) => n.hr > 0).length,
    hrCheck: againstUsual(own.hr, before.map((n) => n.hr), NIGHT_DIFF),
    hrvCheck: own.hrv > 0 ? againstUsual(own.hrv, before.map((n) => n.hrv), HRV_DIFF) : null };
}

// ---------------- Reading the app's history ----------------

// Without range.watch: the instance's own watch (several watches at once).
function hist(kind, from, to) { return history(kind, { from, to }); }

let running = null;
function serial(fn) {
  const next = (running || Promise.resolve()).then(fn, fn).catch((e) => log("Stress: " + (e && e.message ? e.message : e)));
  running = next;
  return next;
}

let lastRunLine = null;
async function refresh(why) {
  const nowMs = Date.now();
  const today = dateOf(nowMs);
  try {
    await update(why, nowMs, today);
  } catch (e) {
    log("Stress: " + why + " run failed: " + (e && e.message ? e.message : e));
  }
  try { routineHooks(today, nowMs); } catch (e) { log("Stress: routines check failed: " + (e && e.message ? e.message : e)); }
  show(today, nowMs);
  const d = storage.get("d:" + today) || {};
  const line = "Stress: " + (d.min ?? (d.learn ? "learning" : "-")) + " min today";
  if (line !== lastRunLine) { lastRunLine = line; log(line + " (" + why + ")"); }
}

// Scores the days that need it, oldest first: today and yesterday every time; days of the last 14 not stored yet (the
// baseline needs them), then older ones for the chart; on a health read, days 2 to LATE_DAYS back whose heart rate or
// hours changed. At most MOST_PER_RUN a run.
async function update(why, nowMs, today) {
  const todo = new Set([today, addDays(today, -1)]);
  for (let i = 2; i < CHART_DAYS && todo.size < MOST_PER_RUN; i++) { const d = addDays(today, -i); if (!storage.get("d:" + d)) todo.add(d); }
  const late = why === "health read";
  const lateFrom = addDays(today, -LATE_DAYS);
  const dates = Array.from(todo).concat(late ? Array.from({ length: LATE_DAYS - 1 }, (_, i) => addDays(today, -2 - i)) : []).sort();
  const from = dates[0];
  // The day before the first: its evening holds the first night's start; the hour before midnight its recovery.
  const [hours, nights, workouts] = await Promise.all([
    hist("hours", addDays(from, -1), today), hist("nights", from, addDays(today, 1)), hist("workouts", addDays(from, -1), today),
  ]);
  const hoursBy = {};
  for (const h of hours) (hoursBy[String(h.start).slice(0, 10)] ||= []).push(h);
  const sleeps = nights.filter((n) => n.fellAsleep && n.wokeUp).map((n) => [minutesOf(n.fellAsleep), minutesOf(n.wokeUp)]);
  const slept = {};
  for (const n of nights) if (n.fellAsleep && n.wokeUp) slept[n.date] = true;
  const stored = {};
  const get = (d) => (d in stored ? stored[d] : (stored[d] = storage.get("d:" + d) || null));
  // Heart rate in parts of HR_CHUNK_DAYS days (at most 5000 records a request), each part scored after its read, so
  // that no one call of the plugin does it all.
  let byDay = {}, upTo = null;
  for (const date of Array.from(new Set(dates)).sort()) {
    if (upTo === null || date > upTo) {
      upTo = addDays(date, HR_CHUNK_DAYS - 1) < today ? addDays(date, HR_CHUNK_DAYS - 1) : today;
      byDay = {};
      for (const x of await hist("heart_rate", addDays(date, -1), upTo)) (byDay[String(x.time).slice(0, 10)] ||= []).push(x);
    }
    const daySamples = byDay[date] || [];
    const dayHours = (hoursBy[addDays(date, -1)] || []).filter((h) => String(h.start).slice(11, 13) === "23")
      .concat(hoursBy[date] || [], (hoursBy[addDays(date, 1)] || []).filter((h) => String(h.start).slice(11, 13) === "00"));
    const old = get(date);
    if (late && date >= lateFrom && date < addDays(today, -1) && old && old.n === daySamples.length && old.hn === (hoursBy[date] || []).length) continue;
    const st = stillDay({ date, samples: daySamples, hours: dayHours, workouts, sleeps });
    // Sleep the watch did not give (yet) is not known to be sleep: without the night the morning is not still, and
    // without the next night the evening stays out of the baseline, which sleep would pull down.
    if (!slept[date]) { for (const s of st.slots) if (s.m - minutesOf(date) < 720) s.still = false; for (let h = 0; h < 12; h++) st.b[h] = []; }
    if (!slept[addDays(date, 1)]) for (let h = 18; h < 24; h++) st.b[h] = [];
    const before = [];
    for (let i = BASE_DAYS; i >= 1; i--) { const p = get(addDays(date, -i)); if (p && p.b) before.push(p.b); }
    const j = judgeDay(date, st.slots, baselines(before));
    const night = nights.find((n) => n.date === date);
    const hr = sleepingRate((byDay[addDays(date, -1)] || []).concat(daySamples), night);
    const rec = { min: j.min, hours: j.hours, learn: j.learn, b: st.b, n: daySamples.length, hn: (hoursBy[date] || []).length, at: nowMs };
    if (hr || (night && night.hrv > 0)) rec.night = { hr, hrv: night && night.hrv > 0 ? night.hrv : null };
    storage.set("d:" + date, rec);
    stored[date] = rec;
  }
  for (const k of storage.keys()) if (k.startsWith("d:") && k.slice(2) < addDays(today, -KEEP_DAYS)) storage.remove(k);
  const byDate = {};
  for (let i = 0; i <= BASE_DAYS; i++) { const d = addDays(today, -i); byDate[d] = get(d) || {}; }
  const check = nightCheck(today, byDate);
  const said = (c) => (c ? c.date + ": heart rate " + (c.hrCheck ? c.hrCheck.verdict : "learning (" + c.nights + " of " + NIGHT_MIN + " nights)") +
    (c.hrvCheck ? ", HRV " + c.hrvCheck.verdict : "") : "");
  if (check && said(check) !== said(storage.get("night"))) log("Stress: night check " + said(check));
  if (check) storage.set("night", check); else storage.remove("night");
}

// ---------------- For routines: the trigger stress_hour and the facts ----------------

// The minutes of the routines that are on with stress_hour (param minutes, match: plugin), each 5 to 60, in order.
function usedMinutes() {
  let uses;
  try { uses = routines.uses("stress_hour") || []; } catch (e) { return []; }
  const out = [];
  for (const a of uses) {
    const n = Math.round(Number(a && a.minutes));
    if (n >= 5 && n <= 60 && !out.includes(n)) out.push(n);
  }
  return out.sort((a, b) => a - b);
}

// A fact is set again when its value changes or a new period (an hour, a day) starts, so it never runs out while the
// plugin runs: each holds until its period ends plus FACT_SPARE_MIN (a run may be 15 min late).
const FACT_SPARE_MIN = 20;
const factsHeld = {};
function setFact(id, value, period, validMinutes) {
  const key = period + "=" + JSON.stringify(value);
  if (factsHeld[id] === key) return;
  try {
    facts.set(id, value, { validMinutes: Math.max(1, Math.min(10080, Math.ceil(validMinutes + FACT_SPARE_MIN))) });
    factsHeld[id] = key;
  } catch (e) { log("Stress: fact " + id + " not set: " + (e && e.message ? e.message : e)); }
}

// stress_hour fires once per clock hour for each N a routine uses, when that hour holds N stress minutes: the hour now,
// and the hour before in the first 20 min of this one (the watch's samples come late). Tagged {minutes: [N]}, value
// minutes (the hour's stress minutes). The facts: hour_stress (this hour's stress minutes) and night_hr_higher
// (today's night check). Neither is ever null: the app lets a condition on an unknown
// fact pass, so while learning or without a night they say 0 and false, never a stress that was not seen.
function routineHooks(today, nowMs) {
  const d = storage.get("d:" + today) || {};
  const nowMin = localMinutes(nowMs), day0 = minutesOf(today);
  const hourNow = Math.floor((nowMin - day0) / 60);
  const leftInHour = 60 - ((nowMin - day0) % 60);
  setFact("hour_stress", (d.hours && d.hours[hourNow]) || 0, today + "T" + hourNow, leftInHour);
  const n = storage.get("night");
  const toMidnight = 1440 - (nowMin - day0);
  setFact("night_hr_higher", !!(n && n.date === today && n.hrCheck && n.hrCheck.verdict === "higher"), today, toMidnight);

  const used = usedMinutes();
  const fired = storage.get("fired") || {};
  const next = {};
  const hours = [hourNow];
  if (hourNow > 0 && leftInHour > 40) hours.unshift(hourNow - 1);
  for (const h of hours) {
    const key = today + "T" + String(h).padStart(2, "0");
    const done = fired[key] || [];
    const m = d.hours ? d.hours[h] : null;
    for (const nn of used) {
      if (done.includes(nn) || !(typeof m === "number" && m >= nn)) continue;
      done.push(nn);
      try {
        triggers.fire("stress_hour", { key: key + "/" + nn, attrs: { minutes: [String(nn)] }, values: { minutes: m } });
        log("Stress: " + nn + " stress minutes in the hour from " + String(h).padStart(2, "0") + ":00: fired");
      } catch (e) {
        log("Stress: stress_hour " + nn + " refused: " + (e && e.message ? e.message : e));
      }
    }
    if (done.length) next[key] = done;
  }
  storage.set("fired", next);
}

// ---------------- Blocks ----------------

function minText(min) {
  if (min < 60) return t("min", { n: format.number(min) });
  return t("h_min", { h: format.number(Math.floor(min / 60)), m: format.number(min % 60) });
}

function bpmDiff(c) { return t(c.verdict, { n: format.number(Math.abs(c.diff)) }); }

function blocks(today, nowMs) {
  const d = storage.get("d:" + today) || {};
  const known = typeof d.min === "number";
  const day0 = minutesOf(today), hourNow = Math.floor((localMinutes(nowMs) - day0) / 60);
  const thisHour = d.hours && typeof d.hours[hourNow] === "number" ? d.hours[hourNow] : null;
  const sub = known ? (thisHour !== null ? t("this_hour", { n: minText(thisHour) }) : t("this_hour_none"))
    : d.learn ? t("learning") : d.at ? t("no_still") : t("waiting");
  const out = [{ type: "value", label: t("today_label"), value: known ? d.min : "-", unit: t("unit_min"), sub }];
  const n = storage.get("night");
  if (n && n.date === today) {
    const items = [{ title: t("night_hr"), sub: n.hrCheck ? t("usual_bpm", { n: format.number(n.hrCheck.usual) }) : t("night_learning", { n: n.nights, of: NIGHT_MIN }),
      trailing: t("bpm", { n: format.number(n.hr) }) + (n.hrCheck ? ", " + bpmDiff(n.hrCheck) : "") }];
    if (n.hrv) items.push({ title: t("night_hrv"), sub: n.hrvCheck ? t("usual_ms", { n: format.number(n.hrvCheck.usual) }) : t("night_learning", { n: n.nights, of: NIGHT_MIN }),
      trailing: t("ms", { n: format.number(n.hrv) }) + (n.hrvCheck ? ", " + t(n.hrvCheck.verdict + "_ms", { n: format.number(Math.abs(n.hrvCheck.diff)) }) : "") });
    out.push({ type: "list", label: t("night_label"), items });
  }
  // An hour the clock skips (summer time) has no point, so no two points share a time.
  const hourPoints = Array.from({ length: 24 }, (_, h) => ({ t: msOf(today, h * 60), y: h > hourNow || !d.hours ? null : d.hours[h] }))
    .filter((p, h) => new Date(p.t).getHours() === h);
  out.push({ type: "chart", label: t("per_hour"), kind: "bar", yUnit: t("unit_min"), points: hourPoints });
  const days = [];
  for (let i = CHART_DAYS - 1; i >= 0; i--) { const date = addDays(today, -i); days.push({ t: msOf(date), y: ((storage.get("d:" + date) || {}).min ?? null) }); }
  out.push({ type: "chart", label: t("per_day"), kind: "bar", yUnit: t("unit_min"), ranges: ["week", "month"], range: "week", points: days });
  out.push({ type: "note", text: t("how") });
  out.push({ type: "note", text: t("night_how") });
  return out;
}

function show(today, nowMs) { ui.show(blocks(today, nowMs), { today: true }); }

every(15, () => serial(() => refresh("timer")));
on("PLUGIN_STARTED", () => serial(() => refresh("start")));
on("WATCH_HEALTH_READ_DONE", () => serial(() => refresh("health read")));

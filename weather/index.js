// Weather from Open-Meteo (no account): conditions and triggers for the person's routines (rain starts within N min,
// rain today, pollen high today, air poor today); it sends nothing to the watch itself. The README lists the details.
// A run (every 15 min, on start, a changed setting, the watch connecting): the forecast at most hourly (sooner after a move over 5 km, never
// twice in 10 min), the rain steps once per quarter. Only the phone's coarse location (0.05 degree), never logged.
// storage.shared (all watches, so one fetch): "w" the forecast, "tried", "rain" the rain steps, "backoff". storage (per
// watch): "state" what was fired, "run" the schedule, "facts" the last values, "held" what the app was given.

const FORECAST = "https://api.open-meteo.com/v1/forecast";
const AIR = "https://air-quality-api.open-meteo.com/v1/air-quality";
const HOURLY = "precipitation,precipitation_probability,temperature_2m,wind_gusts_10m,snowfall";
// Pollen bands in grains/m3, from this value up: low, moderate, high, very high (the app's AirLevels).
const POLLEN = { alder: [1, 10, 50, 200], birch: [1, 10, 80, 200], grass: [1, 30, 50, 150], mugwort: [1, 10, 30, 100], olive: [1, 10, 50, 200], ragweed: [1, 5, 20, 50] };
const TYPES = Object.keys(POLLEN);
const MIN = 60000, QUARTER = 15 * MIN, HOUR = 60 * MIN, DAY = 24 * HOUR;
const MAX_AGE = 3 * HOUR, REFRESH = HOUR, SPACING = 10 * MIN, MARGIN = 20 * MIN, RATE_WAIT = HOUR;
const MOVE_KM = 5, FAR_KM = 25;
// Hours asked from the current one: a day of rain ahead plus the 3 h a forecast is kept; air to 22:00 plus those 3 h.
const FORECAST_HOURS = 30, AIR_HOURS = 24;
// Each conditions.set is a write in the app (10 to 50 ms on a phone, counted in the plugin's 200 ms a call): only the
// changed ones and those running out within RESET, at most SETS a call and for SET_MS, the rest a second later.
const RESET = 25 * MIN, SETS = 4, SET_MS = 50, SET_DELAY = 1000;
const RAIN_MM = 0.2, RAIN_P = 60, RAIN_Q = 0.1, GUST = 50;
// Rain within N min as a condition (rain_within_<N>), and rain starts within N min as a trigger (rain_starts_<N>).
const RAIN_MINUTES = [15, 30, 60, 120, 180], START_MINUTES = RAIN_MINUTES, COLD = [0, 5, 10];
const DAY_END = 22, NOTES_FIRST = 7;
const MORNING_LATE = 180, HOURLY_GAP = 55 * MIN;
// European AQI bands: good, fair, moderate, poor, very poor (a value on a border goes to the better band).
const AQI = ["good", "fair", "moderate", "poor", "very poor"];

const IDS = RAIN_MINUTES.map((m) => "rain_within_" + m).concat(COLD.map((c) => "colder_than_" + c),
  ["windy", "air_poor", "pollen_high"], TYPES.map((p) => "pollen_high_" + p));

// ---- Place ----

function round(v) { return Math.round(v * 20) / 20; }

function location() {
  let c;
  try { c = context(); } catch (e) { return null; }
  for (const w of (c && c.watches) || []) {
    const p = w.values && w.values["phone.location"];
    if (p && typeof p.latitude === "number" && typeof p.longitude === "number") return { lat: round(p.latitude), lon: round(p.longitude) };
  }
  return null;
}

function km(a, b) {
  const r = Math.PI / 180, dLat = (b.lat - a.lat) * r, dLon = (b.lon - a.lon) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function forecastUrl(p) {
  return FORECAST + "?latitude=" + p.lat + "&longitude=" + p.lon + "&hourly=" + HOURLY +
    "&minutely_15=precipitation&forecast_minutely_15=24&forecast_hours=" + FORECAST_HOURS + "&timezone=auto&timeformat=unixtime";
}
function rainUrl(p) {
  return FORECAST + "?latitude=" + p.lat + "&longitude=" + p.lon + "&minutely_15=precipitation&forecast_minutely_15=8&timezone=auto&timeformat=unixtime";
}
function airUrl(p) {
  return AIR + "?latitude=" + p.lat + "&longitude=" + p.lon + "&hourly=european_aqi," + TYPES.map((t) => t + "_pollen").join(",") +
    "&forecast_hours=" + AIR_HOURS + "&timezone=auto&timeformat=unixtime";
}

// ---- Parsing: null for an answer that is not Open-Meteo's shape ----

function obj(text) {
  try {
    const o = JSON.parse(text);
    return o && typeof o === "object" && !Array.isArray(o) && o.error !== true ? o : null;
  } catch (e) { return null; }
}
function times(o, k) {
  const a = o && typeof o === "object" ? o[k] : null;
  if (!Array.isArray(a) || a.some((v) => typeof v !== "number" || !isFinite(v))) return null;
  return a;
}
function nums(o, k) {
  const a = o[k];
  return Array.isArray(a) ? a.map((v) => (typeof v === "number" && isFinite(v) ? v : null)) : [];
}
function at(a, i) { return i < a.length ? a[i] : null; }

function parseQuarters(o) {
  const q = o && o.minutely_15;
  const t = times(q, "time");
  if (!t) return null;
  const mm = nums(q, "precipitation");
  return t.map((s, i) => ({ t: s, mm: at(mm, i) }));
}

function parseForecast(text) {
  const o = obj(text);
  const h = o && o.hourly;
  const t = times(h, "time");
  if (!t) return null;
  const mm = nums(h, "precipitation"), p = nums(h, "precipitation_probability"), temp = nums(h, "temperature_2m");
  const gust = nums(h, "wind_gusts_10m"), snow = nums(h, "snowfall");
  return {
    off: typeof o.utc_offset_seconds === "number" ? o.utc_offset_seconds : 0,
    hours: t.map((s, i) => ({ t: s, mm: at(mm, i), p: at(p, i), temp: at(temp, i), gust: at(gust, i), snow: at(snow, i) })),
    quarters: parseQuarters(o) || [],
  };
}

function parseAir(text) {
  const o = obj(text);
  const h = o && o.hourly;
  const t = times(h, "time");
  if (!t) return null;
  const aqi = nums(h, "european_aqi");
  const pollen = {};
  for (const k of TYPES) pollen[k] = nums(h, k + "_pollen");
  return t.map((s, i) => {
    const p = {};
    for (const k of TYPES) p[k] = at(pollen[k], i);
    return { t: s, aqi: at(aqi, i), pollen: p };
  });
}

// ---- Facts: {value, until} or null (unknown: a When rule then uses its base value, never "no") ----

function hourAt(list, now) {
  let found = null;
  for (const h of list) if (h.t * 1000 <= now) found = h;
  return found && now < found.t * 1000 + HOUR ? found : null;
}
function fresh(w, now) { const age = now - w.at; return age >= 0 && age < MAX_AGE; }
function until(w, end) { return Math.min(end, w.at + MAX_AGE); }
function wet(h, mm = RAIN_MM, p = RAIN_P) { return (h.mm ?? 0) >= mm || (h.p ?? 0) >= p; }
function aqiBand(v) { return v <= 20 ? 0 : v <= 40 ? 1 : v <= 60 ? 2 : v <= 80 ? 3 : 4; }
function pollenHighValue(type, v) { return v >= POLLEN[type][2]; }

// Rain or snow within the next minutes: the 15-minute steps when they cover the window, else the hours over it.
function rainWithin(w, now, minutes, mm = RAIN_MM, p = RAIN_P, qmm = RAIN_Q) {
  if (!fresh(w, now)) return null;
  const end = now + minutes * MIN;
  const qs = w.quarters.filter((q) => q.t * 1000 + QUARTER > now && q.t * 1000 < end);
  const covered = qs.length > 0 && qs[0].t * 1000 <= now && qs[qs.length - 1].t * 1000 + QUARTER >= end && qs.every((q) => q.mm !== null);
  if (covered) return { value: qs.some((q) => q.mm >= qmm), until: until(w, qs[0].t * 1000 + QUARTER) };
  const cur = hourAt(w.hours, now);
  if (!cur) return null;
  const hs = w.hours.filter((h) => h.t * 1000 + HOUR > now && h.t * 1000 < end);
  if (!hs.length || hs[hs.length - 1].t * 1000 + HOUR < end) return null;
  return { value: hs.some((h) => wet(h, mm, p)), until: until(w, cur.t * 1000 + HOUR) };
}

function hourly(list, w, now, read) {
  if (!fresh(w, now)) return null;
  const h = hourAt(list, now);
  if (!h) return null;
  const v = read(h);
  return v === null || v === undefined ? null : { value: v, until: until(w, h.t * 1000 + HOUR) };
}
function colderThan(w, now, c) { return hourly(w.hours, w, now, (h) => (h.temp === null ? null : h.temp < c)); }
function windy(w, now, gust = GUST) { return hourly(w.hours, w, now, (h) => (h.gust === null ? null : h.gust >= gust)); }
function airQuality(w, now) { return hourly(w.air, w, now, (a) => (a.aqi === null ? null : aqiBand(a.aqi))); }
function pollenHigh(w, now, type) {
  return hourly(w.air, w, now, (a) => {
    const vals = (type ? [type] : TYPES).filter((k) => a.pollen[k] !== null && a.pollen[k] !== undefined);
    return vals.length ? vals.some((k) => pollenHighValue(k, a.pollen[k])) : null;
  });
}

function factSet(w, now) {
  const out = {};
  for (const id of IDS) out[id] = null;
  if (!w) return out;
  for (const m of RAIN_MINUTES) out["rain_within_" + m] = rainWithin(w, now, m);
  for (const c of COLD) out["colder_than_" + c] = colderThan(w, now, c);
  out.windy = windy(w, now);
  const a = airQuality(w, now);
  out.air_poor = a && { value: a.value >= 3, until: a.until };
  out.pollen_high = pollenHigh(w, now, null);
  for (const t of TYPES) out["pollen_high_" + t] = pollenHigh(w, now, t);
  return out;
}

// ---- The rain check: the 15-minute steps once per quarter; the rain facts then hold until the next check + 20 min ----

function quarterStart(ms) { return Math.floor(ms / QUARTER) * QUARTER; }
function due(last, now) { return last === null || last === undefined || last > now || last < quarterStart(now); }
function latest(a, b) { return a == null ? (b ?? null) : b == null ? a : Math.max(a, b); }
function validUntil(asked) { return quarterStart(asked) + QUARTER + MARGIN; }

function merge(w, rain) {
  if (!w || !rain || !rain.quarters.length || rain.at <= w.at || km(rain, w) > MOVE_KM) return w;
  const first = rain.quarters[0].t, last = rain.quarters[rain.quarters.length - 1].t;
  return Object.assign({}, w, { quarters: w.quarters.filter((q) => q.t < first).concat(rain.quarters, w.quarters.filter((q) => q.t > last)) });
}

// Runs are not on the hour: a fact for this hour stays 20 min past its end, so the next run renews it in time.
function outlast(facts) {
  const out = {};
  for (const id of Object.keys(facts)) out[id] = facts[id] && { value: facts[id].value, until: facts[id].until + MARGIN };
  return out;
}

function hold(facts, holdUntil) {
  if (holdUntil == null) return facts;
  const out = Object.assign({}, facts);
  for (const m of RAIN_MINUTES) {
    const f = out["rain_within_" + m];
    if (f && holdUntil > f.until) out["rain_within_" + m] = { value: f.value, until: holdUntil };
  }
  return out;
}

// ---- Local time: the forecast's UTC offset (the place's), else the phone's ----

function offOf(w, now) { return w && typeof w.off === "number" ? w.off : -new Date(now).getTimezoneOffset() * 60; }
function local(ms, off) { const d = new Date(ms + off * 1000); return { hour: d.getUTCHours(), minute: d.getUTCMinutes(), day: d.toISOString().slice(0, 10) }; }
function atHour(now, hour, off) { return Math.floor((now + off * 1000) / DAY) * DAY - off * 1000 + hour * HOUR; }
function hhmm(sec, off) { const l = local(sec * 1000, off); return String(l.hour).padStart(2, "0") + ":" + String(l.minute).padStart(2, "0"); }

// ---- Triggers: what happened, for the person's routines (the plugin sends nothing itself) ----

function ahead(w, now) {
  const cur = hourAt(w.hours, now);
  return cur ? w.hours.filter((h) => h.t >= cur.t) : null;
}

function spells(hours, untilSec) {
  const out = [];
  let open = null;
  for (const h of hours) {
    if (h.t >= untilSec) break;
    const isWet = wet(h);
    if (isWet && !open) { open = { from: h.t, to: null, snow: (h.snow ?? 0) > 0 }; out.push(open); }
    else if (!isWet && open) { open.to = h.t; open = null; }
  }
  return out;
}

function what(snow) { return t(snow ? "snow" : "rain"); }
function clock(sec) { return format.time(sec * 1000); }
function line(s, currentSec) {
  const isNow = s.from <= currentSec;
  if (s.to !== null) return isNow ? t("rain_now_until", { what: what(s.snow), to: clock(s.to) }) : t("rain_span", { what: what(s.snow), from: clock(s.from), to: clock(s.to) });
  return isNow ? t("rain_now", { what: what(s.snow) }) : t("rain_from", { what: what(s.snow), from: clock(s.from) });
}
function spellText(s, off) { return (s.snow ? "snow " : "rain ") + hhmm(s.from, off) + (s.to !== null ? " to " + hhmm(s.to, off) : " on"); }
function step(fires, state, note) { return { fires, state, note }; }

// The hours of the spell from [from] on (its wet hours) added to [list]; hours of an earlier day go.
function mark(hours, from, now, list, off) {
  const today = local(now, off).day;
  const kept = (list || []).filter((sec) => local(sec * 1000, off).day >= today);
  for (const h of hours) {
    if (h.t < from) continue;
    if (!wet(h)) break;
    if (!kept.includes(h.t)) kept.push(h.t);
  }
  return kept.sort((a, b) => a - b);
}

// Rain today, at the morning check time: fired when rain or snow comes before 22:00, with its start and the day's
// forecast in words ("Rain 14:00 to 17:00"); nothing when dry.
function morning(w, now, off) {
  const hours = ahead(w, now);
  if (!hours) return step([], null, "morning check: forecast does not reach now");
  const found = spells(hours, atHour(now, DAY_END, off) / 1000);
  const s = found[0];
  if (!s) return step([], null, "morning check: dry until " + DAY_END + ":00");
  const start = Math.max(s.from, hours[0].t);
  return step([{ id: "rain_today", fields: { start: clock(start), forecast: line(s, hours[0].t) } }], null,
    "morning check: " + found.length + " spell(s) before " + DAY_END + ":00, first " + spellText(s, off));
}

// When rain or snow starts within lead minutes: the 15-minute steps when they cover the window, else the hours. A time
// in ms (now or before: it is wet now), null when dry, undefined when the forecast does not cover it.
function rainStart(w, now, lead) {
  const end = now + lead * MIN;
  const qs = w.quarters.filter((q) => q.t * 1000 + QUARTER > now && q.t * 1000 < end);
  const covered = qs.length > 0 && qs[0].t * 1000 <= now && qs[qs.length - 1].t * 1000 + QUARTER >= end && qs.every((q) => q.mm !== null);
  if (covered) { const q = qs.find((x) => x.mm >= RAIN_Q); return q ? q.t * 1000 : null; }
  const hs = w.hours.filter((h) => h.t * 1000 + HOUR > now && h.t * 1000 < end);
  if (!hs.length || hs[0].t * 1000 > now || hs[hs.length - 1].t * 1000 + HOUR < end) return undefined;
  const h = hs.find((x) => wet(x));
  // A wet 15-minute step before the hour's: the steps say it sooner (a 2 h window starting 13:45, not 14:00).
  const q = w.quarters.find((x) => x.t * 1000 + QUARTER > now && x.t * 1000 < end && x.mm !== null && x.mm >= RAIN_Q);
  if (q && (!h || q.t < h.t)) return q.t * 1000;
  return h ? h.t * 1000 : null;
}

// Rain starts within N min (rain_starts_<N>, one trigger per N of START_MINUTES): fired once per spell for each N,
// while it is dry now, with the start as a clock time. A spell is the wet hours from the one it starts in.
function startsStep(w, now, state, off) {
  const hours = fresh(w, now) ? ahead(w, now) : null;
  if (!hours) return step([], state, "rain starts: no fresh forecast for now");
  const told = Object.assign({}, state.starts);
  const fires = [], notes = [];
  for (const lead of START_MINUTES) {
    const start = rainStart(w, now, lead);
    if (start === undefined) { notes.push(lead + " not covered"); continue; }
    if (start === null) { notes.push(lead + " dry"); continue; }
    if (start <= now) { notes.push(lead + " wet now"); continue; }
    const h = hours.find((x) => x.t * 1000 <= start && start < x.t * 1000 + HOUR);
    const from = h ? h.t : Math.floor(start / HOUR) * 3600;
    const list = told[lead] || [];
    if (list.includes(from)) { notes.push(lead + " already fired"); continue; }
    // A spell of the 15-minute steps may start in an hour that is dry by the hours: the hours' spell after it is the same.
    let marked = h && wet(h) ? mark(hours, from, now, list, off) : mark(hours, from + 3600, now, list, off);
    if (!marked.includes(from)) marked = marked.concat(from).sort((x, y) => x - y);
    told[lead] = marked;
    fires.push({ id: "rain_starts_" + lead, fields: { start: clock(start / 1000) } });
    notes.push(lead + " fired, " + (h && (h.snow ?? 0) > 0 ? "snow" : "rain") + " at " + hhmm(start / 1000, off));
  }
  return step(fires, Object.assign({}, state, { starts: told }), "rain starts within: " + notes.join(", "));
}

// ---- Pollen and air quality: once a day each, about the rest of the day ----

function rest(w, now, off) {
  const h = local(now, off).hour;
  if (h < NOTES_FIRST || h >= DAY_END) return null;
  const cur = hourAt(w.air, now);
  if (!cur) return null;
  const end = atHour(now, DAY_END, off) / 1000;
  const r = w.air.filter((a) => a.t >= cur.t && a.t < end);
  return r.length ? r : null;
}
function restWhy(now, off) {
  const h = local(now, off).hour;
  return h < NOTES_FIRST || h >= DAY_END ? "outside " + NOTES_FIRST + ":00 to " + DAY_END + ":00" : "no air data for now";
}

// Pollen high today: fired once a day with the kinds ("birch, grass").
function pollenStep(w, now, state, off) {
  const day = local(now, off).day;
  if (state.pollenDay === day) return step([], state, "pollen: already fired today");
  const r = rest(w, now, off);
  if (!r) return step([], state, "pollen: " + restWhy(now, off));
  const high = [];
  for (const k of TYPES) {
    const vals = r.map((a) => a.pollen[k]).filter((v) => v !== null && v !== undefined);
    if (vals.length && pollenHighValue(k, Math.max(...vals))) high.push([k, Math.max(...vals)]);
  }
  if (!high.length) return step([], state, "pollen: not high today");
  return step([{ id: "pollen_high_today", fields: { types: high.map((h) => t("pollen_" + h[0])).join(", ") } }],
    Object.assign({}, state, { pollenDay: day }), "pollen: high " + high.map((h) => h[0] + " " + Math.trunc(h[1])).join(", "));
}

// Air quality poor today: fired once a day with the level in words ("poor", "very poor").
function airStep(w, now, state, off) {
  const day = local(now, off).day;
  if (state.airDay === day) return step([], state, "air quality: already fired today");
  const r = rest(w, now, off);
  if (!r) return step([], state, "air quality: " + restWhy(now, off));
  const vals = r.map((a) => a.aqi).filter((v) => v !== null);
  if (!vals.length) return step([], state, "air quality: no values");
  const max = Math.max(...vals), band = aqiBand(max);
  const note = "air quality: " + AQI[band] + " (AQI " + Math.trunc(max) + ")";
  if (band < 3) return step([], state, note);
  return step([{ id: "air_poor_today", fields: { level: t(band === 4 ? "level_very_poor" : "level_poor") } }], Object.assign({}, state, { airDay: day }), note);
}

// ---- Schedule ----

function hourlyDue(last, now) { return last == null || now < last || now - last >= HOURLY_GAP; }
function minutesOf(text) { const m = /^(\d{1,2}):(\d{2})$/.exec(String(text || "")); return m ? Number(m[1]) * 60 + Number(m[2]) : 8 * 60; }
function morningDue(morningMin, run, now, off) {
  const l = local(now, off), m = l.hour * 60 + l.minute;
  return run.morningDay !== l.day && m >= morningMin && m < morningMin + MORNING_LATE;
}

// ---- Loading: the kept forecast, asked again when an hour old or after a move ----

function get(key, fallback, st = storage) { const v = st.get(key); return v === undefined || v === null ? fallback : v; }
function shared(key) { return get(key, null, storage.shared); }
function problem(text, rate) { const e = new Error(text); e.rate = !!rate; return e; }

// Never logs or keeps the address: it holds the place.
async function getText(url) {
  let r;
  try { r = await fetch(url); } catch (e) { throw problem("no answer"); }
  if (r.status === 429) {
    const after = Number(r.headers && r.headers["retry-after"]);
    storage.shared.set("backoff", Date.now() + (after > 0 ? Math.min(after * 1000, 6 * HOUR) : RATE_WAIT));
    throw problem("rate limited", true);
  }
  if (!r.ok) throw problem("HTTP " + r.status);
  try { return await r.text(); } catch (e) { throw problem("no answer"); }
}

function limited(now) { const b = shared("backoff"); return b != null && now < b; }

async function load(point, now) {
  const kept = shared("w");
  if (!point) return { w: kept, kind: "no_location" };
  const moved = kept ? km(kept, point) : null;
  const age = kept ? now - kept.at : null;
  const reason = !kept ? "no kept data" : moved > MOVE_KM ? "moved " + Math.trunc(moved) + " km"
    : !(age >= 0 && age < REFRESH) ? "kept data " + Math.trunc(age / MIN) + " min old" : null;
  const usable = kept && (moved ?? 0) <= FAR_KM ? kept : null;
  if (!reason) return { w: kept, kind: "cache", moved };
  const tried = shared("tried");
  if (tried != null && now - tried >= 0 && now - tried < SPACING) return { w: usable, kind: "spaced", reason };
  if (limited(now)) return { w: usable, kind: "rate_limited", reason };
  storage.shared.set("tried", now);
  try {
    const f = parseForecast(await getText(forecastUrl(point)));
    if (!f) throw problem("unexpected answer");
    let air = null;
    try { air = parseAir(await getText(airUrl(point))); } catch (e) { air = null; }
    if (!air && kept && kept.air && kept.air.length && moved !== null && moved <= MOVE_KM) air = kept.air;
    const w = { lat: point.lat, lon: point.lon, at: now, off: f.off, hours: f.hours, quarters: f.quarters, air: air || [] };
    storage.shared.set("w", w);
    return { w, kind: "fetched", reason };
  } catch (e) {
    return { w: usable, kind: e.rate ? "rate_limited" : "failed", reason, problem: e.message };
  }
}

function loadLine(l, now) {
  const age = (w) => (w ? Math.trunc((now - w.at) / MIN) + " min" : "?");
  const kept = (w) => (w ? ", using kept data " + age(w) + " old" : ", no kept data");
  switch (l.kind) {
    case "no_location": return "no phone location" + kept(l.w);
    case "cache": return "cache hit, " + age(l.w) + " old" + (l.moved >= 1 ? ", moved " + Math.trunc(l.moved) + " km" : "");
    case "spaced": return "not asked (" + l.reason + "), last ask under 10 min ago" + kept(l.w);
    case "rate_limited": return "Open-Meteo rate limit, waiting (" + l.reason + ")" + kept(l.w);
    case "fetched": return "fetched from Open-Meteo (" + l.reason + "): " + l.w.hours.length + " h, " + l.w.quarters.length + " quarters, " + (l.w.air.length ? "air " + l.w.air.length + " h" : "no air quality");
    default: return "forecast failed: " + l.problem + " (" + l.reason + ")" + kept(l.w);
  }
}

async function rainCheck(point, mainAt, now) {
  const kept = shared("rain");
  const here = kept && (!point || km(kept, point) <= MOVE_KM) ? kept : null;
  if (!due(latest(here && here.at, mainAt), now)) return { kind: "kept", data: here };
  if (!point) return { kind: "no_location", data: here };
  if (limited(now)) return { kind: "rate_limited", data: here };
  try {
    const qs = parseQuarters(obj(await getText(rainUrl(point))));
    if (!qs) throw problem("unexpected answer");
    const data = { lat: point.lat, lon: point.lon, at: now, quarters: qs };
    storage.shared.set("rain", data);
    return { kind: "fetched", data };
  } catch (e) {
    return { kind: e.rate ? "rate_limited" : "failed", data: here, problem: e.message };
  }
}

// ---- Wiring ----

function defaultState() { return { starts: {}, pollenDay: null, airDay: null }; }
function getState() { return Object.assign(defaultState(), get("state", {})); }

// Each fire runs the person's routines on it; the plugin itself sends nothing to the watch.
function fire(list) {
  for (const f of list) {
    try { triggers.fire(f.id, f.fields); } catch (e) { log("trigger " + f.id + " refused: " + (e && e.message)); }
  }
}

// "held": [value, until] by id. The first run after a start sets every one (the app may have dropped them).
let toSet = {};
let flushing = false, started = false;

function needsSet(held, f, now) {
  const v = f ? f.value : null;
  if (held === undefined) return true;
  if (held === null) return v !== null;
  if (held[0] !== v) return true;
  return v !== null && f.until > held[1] && held[1] - now < RESET;
}

function flushSets() {
  flushing = false;
  const ids = Object.keys(toSet);
  if (!ids.length) return;
  const held = get("held", {});
  const start = Date.now();
  let done = 0;
  for (const id of ids) {
    if (done >= SETS || (done > 0 && Date.now() - start >= SET_MS)) break;
    const f = toSet[id];
    delete toSet[id];
    const now = Date.now();
    if (f && f.until <= now) continue;
    if (f) conditions.set(id, f.value, { validMinutes: Math.min(10080, Math.max(1, Math.ceil((f.until - now) / MIN))) });
    else conditions.set(id, null);
    held[id] = f ? [f.value, f.until] : null;
    done++;
  }
  storage.set("held", held);
  if (!Object.keys(toSet).length) return;
  try { after(SET_DELAY, flushSets); flushing = true; } catch (e) { log("conditions: " + Object.keys(toSet).length + " left for the next run (" + e.message + ")"); toSet = {}; }
}

function publish(facts, now) {
  const before = get("facts", {});
  const held = started ? get("held", {}) : {};
  started = true;
  const values = {};
  const changed = [];
  for (const id of IDS) {
    const f = facts[id];
    const v = f ? f.value : null;
    values[id] = v;
    if (needsSet(held[id], f, now)) toSet[id] = f;
    else delete toSet[id];
    if (before[id] !== v) changed.push(id + " " + (v === true ? "yes" : v === false ? "no" : "unknown"));
  }
  storage.set("facts", values);
  if (changed.length) log("conditions: " + changed.join(", "));
  if (!flushing) flushSets();
}

function yesNo(f) { return f ? t(f.value ? "yes" : "no") : t("unknown"); }

function show(w, facts, trouble, now) {
  const blocks = [];
  const h = w ? hourAt(w.hours, now) : null;
  if (h && h.temp !== null) blocks.push({ type: "value", label: t("ui_now"), value: format.temperature(h.temp, 0), sub: t("ui_updated", { time: format.time(w.at) }) });
  if (trouble) blocks.push({ type: "note", text: t(trouble), tone: "warn" });
  const rows = ["rain_within_15", "rain_within_30", "rain_within_60", "colder_than_0", "colder_than_5", "colder_than_10", "windy", "air_poor", "pollen_high"];
  blocks.push({ type: "list", label: t("ui_conditions"), items: rows.map((id) => ({ title: t("c_" + id), trailing: yesNo(facts[id]) })) });
  blocks.push({ type: "note", text: t("ui_credit") });
  try { ui.show(blocks, { today: false }); } catch (e) { log("page not shown: " + e.message); }
}

async function tick(why) {
  const now = Date.now();
  const point = location();
  const l = await load(point, now);
  log(loadLine(l, now));
  // The forecast just failed, was spaced or asked to wait: no second request to the same service this run.
  const r = l.kind === "failed" || l.kind === "rate_limited" || l.kind === "spaced" ? { kind: "skipped", data: shared("rain") } : await rainCheck(point, (shared("w") || {}).at ?? null, now);
  if (r.kind === "failed") log("rain check failed: " + r.problem);
  else if (r.kind === "fetched") log("rain check: " + r.data.quarters.length + " quarters");
  const w = merge(l.w, r.data || shared("rain"));
  const asked = w ? latest(r.data && km(r.data, w) <= MOVE_KM ? r.data.at : null, w.at) : null;
  const holdUntil = asked != null && validUntil(asked) > now ? validUntil(asked) : null;
  const facts = hold(outlast(factSet(w, now)), holdUntil);
  publish(facts, now);
  const trouble = l.kind === "no_location" ? "ui_no_location" : l.kind === "rate_limited" ? "ui_rate_limited" : l.kind === "failed" && !l.w ? "ui_failed" : null;
  show(w, facts, trouble, now);

  const run = Object.assign({ lastHourly: null, morningDay: null }, get("run", {}));
  const off = offOf(w, now);
  const out = [];
  if (morningDue(minutesOf(settings.morning), run, now, off)) {
    if (w) {
      const s = morning(w, now, off);
      log(s.note + (s.fires.length ? " -> rain_today" : ""));
      out.push(...s.fires);
      run.morningDay = local(now, off).day;
    } else log("morning check skipped, no forecast (" + why + ")");
  }
  let state = getState();
  if (w) {
    const s = startsStep(w, now, state, off);
    log(s.note);
    state = s.state;
    out.push(...s.fires);
  }
  if (w && hourlyDue(run.lastHourly, now)) {
    for (const f of [pollenStep, airStep]) {
      const s = f(w, now, state, off);
      log(s.note + (s.fires.length ? " -> " + s.fires.map((x) => x.id).join(", ") : ""));
      state = s.state;
      out.push(...s.fires);
    }
    run.lastHourly = now;
  }
  storage.set("state", state);
  storage.set("run", run);
  fire(out);
}

// One run at a time.
let queue = Promise.resolve();
function serial(fn) {
  const p = queue.then(fn).catch((e) => log("error: " + (e && e.message)));
  queue = p;
  return p;
}

every(15, () => serial(() => tick("timer")));
on("PLUGIN_STARTED", () => serial(() => tick("start")));
on("SETTINGS_CHANGED", () => serial(() => tick("settings")));
on("WATCH_CONNECTION_CHANGED", (e) => { if (e && e.fields && e.fields.connected === false) return; return serial(() => tick("watch connected")); });

// Weather from Open-Meteo (no account) for the person's routines: the moment "precipitation" (each spell of rain, snow
// or hail ahead; the app fires it the chosen minutes before), the triggers rain_today, pollen_high_today and
// air_poor_today, and typed facts for conditions. It sends nothing to the watch itself. The README lists the details.
// A run (every 15 min, on start, the watch connecting): the forecast at most hourly (sooner after a move over 5 km, never
// twice in 10 min), the rain steps once per quarter. Only the phone's coarse location (0.05 degree), never logged.
// storage.shared (all watches, so one fetch): "w" the forecast, "tried", "rain" the rain steps, "backoff", "wet" when and
// where it last was raining, "plain" when Open-Meteo last refused the rain models. storage (per
// watch): "state" what was fired, "run" the schedule, "facts" the last values, "held" what the app was given, "pub" the
// last published moments.

const FORECAST = "https://api.open-meteo.com/v1/forecast";
const AIR = "https://air-quality-api.open-meteo.com/v1/air-quality";
const HOURLY = "precipitation,precipitation_probability,temperature_2m,wind_gusts_10m,snowfall,weather_code";
// Models with 15-minute rain of their own: DWD ICON-D2 (Central Europe, its hourly RUC runs included) and Meteo-France
// AROME HD (France and around it, about 5 h ahead). For Belgium, the Netherlands, the UK and the Nordics best_match has
// only hours, each split in four equal steps. A model that does not cover the place is left out of the answer; with one
// model left the names have no suffix. North America: best_match has real steps there. A name Open-Meteo does not know
// refuses the whole request (HTTP 400): then best_match alone for a day.
const RAIN_MODELS = ["dwd_icon_d2", "meteofrance_arome_france_hd_15min"];
const MODELS = "&models=best_match," + RAIN_MODELS.join(",");
// Pollen bands in grains/m3, from this value up: low, moderate, high, very high (the app's AirLevels).
const POLLEN = { alder: [1, 10, 50, 200], birch: [1, 10, 80, 200], grass: [1, 30, 50, 150], mugwort: [1, 10, 30, 100], olive: [1, 10, 50, 200], ragweed: [1, 5, 20, 50] };
const TYPES = Object.keys(POLLEN);
const MIN = 60000, QUARTER = 15 * MIN, HOUR = 60 * MIN, DAY = 24 * HOUR;
const MAX_AGE = 3 * HOUR, REFRESH = HOUR, SPACING = 10 * MIN, MARGIN = 20 * MIN, RATE_WAIT = HOUR;
const MOVE_KM = 5, FAR_KM = 25;
// Hours asked from the current one: the 48 h the moments look ahead and one more (parseForecast); air to 22:00 plus 3 h.
// The steps asked are 6 h and 2 h ahead, and the one before now.
const FORECAST_HOURS = 49, AIR_HOURS = 24, FORECAST_STEPS = 25, RAIN_STEPS = 9;
// Each facts.set is a write in the app (10 to 50 ms on a phone, counted in the plugin's 200 ms a call): only the
// changed ones and those running out within RESET, at most SETS a call and for SET_MS, the rest a second later.
const RESET = 25 * MIN, SETS = 4, SET_MS = 50, SET_DELAY = 1000;
// Rain that starts again after a dry break of at most this long is the same rain: no new moment. An hour: showers
// come and go within it and the 15-minute steps waver by a few; it is also one dry step where only the hours reach.
const BREAK = HOUR;
const RAIN_MM = 0.2, RAIN_P = 60, RAIN_Q = 0.1, GUST = 50;
// WMO weather codes with hail (thunderstorm with slight or heavy hail).
const HAIL = [96, 99];
const DAY_END = 22, NOTES_FIRST = 7;
const MORNING_LATE = 180, HOURLY_GAP = 55 * MIN;
// European AQI bands: good, fair, moderate, poor, very poor (a value on a border goes to the better band).
const AQI = ["good", "fair", "moderate", "poor", "very poor"];

const IDS = ["raining", "rain_at", "temperature", "windy", "air_poor", "pollen_high"].concat(TYPES.map((p) => "pollen_high_" + p));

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

function forecastUrl(p, models = MODELS) {
  return FORECAST + "?latitude=" + p.lat + "&longitude=" + p.lon + "&hourly=" + HOURLY +
    "&minutely_15=precipitation&forecast_minutely_15=" + FORECAST_STEPS + "&forecast_hours=" + FORECAST_HOURS + "&timezone=auto&timeformat=unixtime" + models;
}
function rainUrl(p, models = MODELS) {
  return FORECAST + "?latitude=" + p.lat + "&longitude=" + p.lon + "&minutely_15=precipitation&forecast_minutely_15=" + RAIN_STEPS + "&timezone=auto&timeformat=unixtime" + models;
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

// best_match's values, named with or without the model.
function best(o, k) { return nums(o, k + "_best_match" in o ? k + "_best_match" : k); }

// The rain steps, each {t: its start, mm}; Open-Meteo names a step by its end ("preceding 15 minutes sum"). The rule for
// several models: the mean of the 15-minute models that have the step ([own]: how many), best_match where none has.
function parseQuarters(o) {
  const q = o && o.minutely_15;
  const t = times(q, "time");
  if (!t) return null;
  const mm = best(q, "precipitation"), models = RAIN_MODELS.map((m) => nums(q, "precipitation_" + m));
  return t.map((s, i) => {
    const own = models.map((m) => at(m, i)).filter((v) => v !== null);
    if (!own.length) return { t: s - QUARTER / 1000, mm: at(mm, i) };
    return { t: s - QUARTER / 1000, mm: Math.round(own.reduce((a, b) => a + b, 0) / own.length * 100) / 100, own: own.length };
  });
}
function stepsText(qs) { return qs.length + " quarters (" + qs.filter((q) => q.own).length + " from 15-minute models)"; }

// The hours, each {t: its start}. Rain, its chance, snow and the code of an hour are in the next one: Open-Meteo gives them
// for the hour before the time named. So the last hour has none and is left out.
function parseForecast(text) {
  const o = obj(text);
  const h = o && o.hourly;
  const t = times(h, "time");
  if (!t) return null;
  const mm = best(h, "precipitation"), p = best(h, "precipitation_probability"), temp = best(h, "temperature_2m");
  const gust = best(h, "wind_gusts_10m"), snow = best(h, "snowfall"), code = best(h, "weather_code");
  return {
    off: typeof o.utc_offset_seconds === "number" ? o.utc_offset_seconds : 0,
    hours: t.slice(0, -1).map((s, i) => {
      const x = { t: s, mm: at(mm, i + 1), p: at(p, i + 1), temp: at(temp, i), gust: at(gust, i), snow: at(snow, i + 1) };
      if (at(code, i + 1) !== null) x.code = at(code, i + 1);
      return x;
    }),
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

// ---- Facts: {value, until} or null (unknown: a condition then is not known, never "no") ----

function hourAt(list, now) {
  let found = null;
  for (const h of list) if (h.t * 1000 <= now) found = h;
  return found && now < found.t * 1000 + HOUR ? found : null;
}
function fresh(w, now) { const age = now - w.at; return age >= 0 && age < MAX_AGE; }
function until(w, end) { return Math.min(end, w.at + MAX_AGE); }
function wet(h, mm = RAIN_MM, p = RAIN_P) { return (h.mm ?? 0) >= mm || (h.p ?? 0) >= p; }
function kindOf(h) { return h && HAIL.includes(h.code) ? "hail" : h && (h.snow ?? 0) > 0 ? "snow" : "rain"; }
function aqiBand(v) { return v <= 20 ? 0 : v <= 40 ? 1 : v <= 60 ? 2 : v <= 80 ? 3 : 4; }
function pollenHighValue(type, v) { return v >= POLLEN[type][2]; }

// The weather from now on in steps {t, end (ms), wet, kind}: the 15-minute steps while they run on without a gap from
// the one holding now, then the hours after them. Empty when the forecast has nothing for now.
function timeline(w, now) {
  const out = [];
  let end = null;
  for (const q of w.quarters) {
    const a = q.t * 1000, b = a + QUARTER;
    if (b <= now) continue;
    if (q.mm === null || (end === null ? a > now : a !== end)) break;
    out.push({ t: a, end: b, wet: q.mm >= RAIN_Q, kind: kindOf(hourAt(w.hours, a)) });
    end = b;
  }
  if (end === null) { const h = hourAt(w.hours, now); if (!h) return out; end = h.t * 1000; }
  for (const h of w.hours) {
    const a = h.t * 1000, b = a + HOUR;
    if (b <= end) continue;
    if (a > end) break;
    out.push({ t: end, end: b, wet: wet(h), kind: kindOf(h) });
    end = b;
  }
  return out;
}

// Spells of rain, snow or hail in a timeline: {key, from, to (null: still wet where the forecast ends), kind}; hail over
// snow over rain. A dry break of at most [gap] does not end a spell, except when it goes on as a higher kind (hail after
// rain): that part is a spell of its own, with the key "change". [last]: the rain before the timeline (rainSeen).
const RANK = { rain: 0, snow: 1, hail: 2 };
function spells(tl, gap = 0, last = null) {
  const out = [];
  let run = last && { from: 0, to: last.until, kind: last.kind }, before = false;
  for (const s of tl) {
    if (s.wet) {
      const joins = run && s.t - run.to <= gap, higher = run && RANK[s.kind] > RANK[run.kind];
      if (before || (joins && !higher)) { if (higher) run.kind = s.kind; }
      else { run = { key: joins ? "change" : "spell", from: s.t, to: null, kind: s.kind }; out.push(run); }
      run.to = s.end;
    }
    before = s.wet;
  }
  if (before) run.to = null;
  return out;
}

// The last rain: {lat, lon, until (the end of the quarter it was raining in), kind (the highest of that rain)}. [kept]
// is what an earlier run saw, so it holds when a new forecast calls those steps dry, and after a restart; not 25 km away.
function rainSeen(kept, w, now) {
  const near = kept && km(kept, w) <= FAR_KM && kept.until <= now + QUARTER ? kept : null;
  const cur = fresh(w, now) ? timeline(w, now)[0] : null;
  if (!cur || !cur.wet) return near;
  const same = near && quarterStart(now) - near.until <= BREAK && RANK[near.kind] > RANK[cur.kind];
  return { lat: w.lat, lon: w.lon, until: quarterStart(now) + QUARTER, kind: same ? near.kind : cur.kind };
}

// Raining now, and when rain or snow starts (epoch ms): the start of the next spell; while dry to where the forecast
// ends, that end (marked dry, so "Rain within" is a known no). While it is wet now: the current spell's start (the
// 15-minute steps back without a gap), held like raining, so "Rain within" is yes (the app counts a passed time as
// within while it is valid). The app turns "Rain within" at its edges itself, so a start ahead holds until the forecast
// is stale.
function rainFacts(w, now) {
  if (!fresh(w, now)) return { raining: null, rain_at: null };
  const tl = timeline(w, now);
  if (!tl.length) return { raining: null, rain_at: null };
  const cur = tl[0], first = tl.find((s) => s.wet);
  const raining = { value: cur.wet, until: until(w, cur.end) };
  if (cur.wet) {
    let from = cur.t;
    for (let i = w.quarters.length - 1; i >= 0; i--) {
      const q = w.quarters[i];
      if (q.t * 1000 + QUARTER === from && q.mm !== null && q.mm >= RAIN_Q) from = q.t * 1000;
    }
    return { raining, rain_at: { value: from, until: raining.until } };
  }
  const stale = until(w, Infinity);
  return { raining, rain_at: first ? { value: first.t, until: stale } : { value: tl[tl.length - 1].end, until: stale, dry: true } };
}

function hourly(list, w, now, read) {
  if (!fresh(w, now)) return null;
  const h = hourAt(list, now);
  if (!h) return null;
  const v = read(h);
  return v === null || v === undefined ? null : { value: v, until: until(w, h.t * 1000 + HOUR) };
}
function temperature(w, now) { return hourly(w.hours, w, now, (h) => h.temp); }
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
  Object.assign(out, rainFacts(w, now));
  out.temperature = temperature(w, now);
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
  for (const id of Object.keys(facts)) out[id] = facts[id] && Object.assign({}, facts[id], { until: facts[id].until + MARGIN });
  return out;
}

function hold(facts, holdUntil) {
  if (holdUntil == null) return facts;
  const out = Object.assign({}, facts);
  for (const id of ["raining", "rain_at"]) {
    const f = out[id];
    if (f && holdUntil > f.until) out[id] = Object.assign({}, f, { until: holdUntil });
  }
  return out;
}

// ---- Local time: the forecast's UTC offset (the place's), else the phone's ----

function offOf(w, now) { return w && typeof w.off === "number" ? w.off : -new Date(now).getTimezoneOffset() * 60; }
function local(ms, off) { const d = new Date(ms + off * 1000); return { hour: d.getUTCHours(), minute: d.getUTCMinutes(), day: d.toISOString().slice(0, 10) }; }
function atHour(now, hour, off) { return Math.floor((now + off * 1000) / DAY) * DAY - off * 1000 + hour * HOUR; }
function hhmm(ms, off) { const l = local(ms, off); return String(l.hour).padStart(2, "0") + ":" + String(l.minute).padStart(2, "0"); }

// ---- Moments: each spell ahead, for the app to fire the chosen minutes before ----

// The spells starting after now, not those that go on with the rain of now or of the last hour ([last]). One key for
// all spells: the app takes a spell moved by up to 90 min (tolerance) as the same one, so a forecast that shifts a start
// fires nothing twice. "change" has its own, or the app would take hail soon after rain for the rain it already told.
function spellMoments(w, now, last = null) {
  if (!w || !fresh(w, now)) return [];
  return spells(timeline(w, now), BREAK, last).filter((s) => s.from > now).map((s) => {
    const values = { kind: t(s.kind), start: s.from };
    if (s.to !== null) values.end = s.to;
    return { key: s.key, at: s.from, ...(s.to !== null ? { end: s.to } : {}), attrs: { kinds: [s.kind] }, values };
  });
}

// ---- Triggers: what happened, for the person's routines (the plugin sends nothing itself) ----

function what(kind) { return t(kind); }
function clock(ms) { return format.time(ms); }
function line(s, now) {
  const isNow = s.from <= now;
  if (s.to !== null) return isNow ? t("rain_now_until", { what: what(s.kind), to: clock(s.to) }) : t("rain_span", { what: what(s.kind), from: clock(s.from), to: clock(s.to) });
  return isNow ? t("rain_now", { what: what(s.kind) }) : t("rain_from", { what: what(s.kind), from: clock(s.from) });
}
function spellText(s, off) { return s.kind + " " + hhmm(s.from, off) + (s.to !== null ? " to " + hhmm(s.to, off) : " on"); }
function step(fires, state, note) { return { fires, state, note }; }

// Rain today, at a check time: fired when rain or snow comes before 22:00, with its start and the first spell in words
// ("Rain 14:00 to 17:00"); nothing when dry. Only the hours (as the day's forecast), from the one holding now.
function morning(w, now, off) {
  const cur = hourAt(w.hours, now);
  if (!cur) return step([], null, "morning check: forecast does not reach now");
  const end = atHour(now, DAY_END, off);
  const tl = w.hours.filter((h) => h.t >= cur.t && h.t * 1000 < end).map((h) => ({ t: h.t * 1000, end: h.t * 1000 + HOUR, wet: wet(h), kind: kindOf(h) }));
  const found = spells(tl);
  const s = found[0];
  if (!s) return step([], null, "morning check: dry until " + DAY_END + ":00");
  return step([{ id: "rain_today", values: { start: Math.max(s.from, cur.t * 1000), forecast: line(s, cur.t * 1000) } }], null,
    "morning check: " + found.length + " spell(s) before " + DAY_END + ":00, first " + spellText(s, off));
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

// Pollen high today: fired once a day, tagged with the high kinds, the kinds in words ("birch, grass").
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
  return step([{ id: "pollen_high_today", key: day, attrs: { kinds: high.map((h) => h[0]) }, values: { types: high.map((h) => t("pollen_" + h[0])).join(", ") } }],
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
  return step([{ id: "air_poor_today", key: day, values: { level: t(band === 4 ? "level_very_poor" : "level_poor") } }], Object.assign({}, state, { airDay: day }), note);
}

// ---- Schedule ----

function hourlyDue(last, now) { return last == null || now < last || now - last >= HOURLY_GAP; }
function minutesOf(text) { const m = /^(\d{1,2}):(\d{2})$/.exec(String(text || "")); return m ? Number(m[1]) * 60 + Number(m[2]) : 8 * 60; }
function morningDue(morningMin, lastDay, now, off) {
  const l = local(now, off), m = l.hour * 60 + l.minute;
  return lastDay !== l.day && m >= morningMin && m < morningMin + MORNING_LATE;
}

// The check times of Rain today that routines which are on use ("HH:MM"; 08:00 when not set).
function checkTimes() {
  let uses;
  try { uses = routines.uses("rain_today") || []; } catch (e) { return []; }
  const out = [];
  for (const a of uses) {
    const v = a && /^\d{1,2}:\d{2}$/.test(String(a.at)) ? String(a.at).padStart(5, "0") : "08:00";
    if (!out.includes(v)) out.push(v);
  }
  return out.sort();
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
  if (r.status === 400 && url.includes(MODELS)) {
    storage.shared.set("plain", Date.now());
    throw problem("HTTP 400, the next request is without the 15-minute models");
  }
  if (!r.ok) throw problem("HTTP " + r.status);
  try { return await r.text(); } catch (e) { throw problem("no answer"); }
}

function modelsNow(now) { const p = shared("plain"); return p != null && now >= p && now - p < DAY ? "" : MODELS; }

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
    const f = parseForecast(await getText(forecastUrl(point, modelsNow(now))));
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
    case "fetched": return "fetched from Open-Meteo (" + l.reason + "): " + l.w.hours.length + " h, " + stepsText(l.w.quarters) + ", " + (l.w.air.length ? "air " + l.w.air.length + " h" : "no air quality");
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
    const qs = parseQuarters(obj(await getText(rainUrl(point, modelsNow(now)))));
    if (!qs) throw problem("unexpected answer");
    const data = { lat: point.lat, lon: point.lon, at: now, quarters: qs };
    storage.shared.set("rain", data);
    return { kind: "fetched", data };
  } catch (e) {
    return { kind: e.rate ? "rate_limited" : "failed", data: here, problem: e.message };
  }
}

// ---- Wiring ----

function defaultState() { return { pollenDay: null, airDay: null }; }
function getState() { return Object.assign(defaultState(), get("state", {})); }

// Each fire runs the person's routines on it; the plugin itself sends nothing to the watch.
function fire(list) {
  for (const f of list) {
    const e = { key: f.key, values: f.values };
    if (f.attrs) e.attrs = f.attrs;
    try { triggers.fire(f.id, e); } catch (x) { log("trigger " + f.id + " refused: " + (x && x.message)); }
  }
}

// The moments, given again only when they changed (and after a start: the app may have none).
let published = false;
function publishMoments(list) {
  const text = JSON.stringify(list);
  if (published && get("pub", null) === text) return;
  try {
    moments.publish("precipitation", list);
    storage.set("pub", text);
    published = true;
    log("moments: " + list.length + " spell(s) ahead");
  } catch (e) { log("moments refused: " + (e && e.message)); }
}

// Says once per start why rain ahead is no moment.
let sameRain = null;
function noteSameRain(f, list, now) {
  const start = f.raining && !f.raining.value && f.rain_at && !f.rain_at.dry ? f.rain_at.value : null;
  if (start === null || start <= now || list.some((m) => m.at === start)) { sameRain = null; return; }
  if (sameRain !== start) log("moments: rain " + shown("rain_at", start, now) + " is the same rain as before (dry for an hour at most)");
  sameRain = start;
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
    try {
      if (f) facts.set(id, f.value, { validMinutes: Math.min(10080, Math.max(1, Math.ceil((f.until - now) / MIN))) });
      else facts.set(id, null);
    } catch (e) { log("fact " + id + " not set: " + (e && e.message)); }
    held[id] = f ? [f.value, f.until] : null;
    done++;
  }
  storage.set("held", held);
  if (!Object.keys(toSet).length) return;
  try { after(SET_DELAY, flushSets); flushing = true; } catch (e) { log("facts: " + Object.keys(toSet).length + " left for the next run (" + e.message + ")"); toSet = {}; }
}

function shown(id, v, now) {
  if (v === null) return "unknown";
  if (id === "rain_at") return v === "dry" ? "none ahead" : v <= now ? "now" : "in " + Math.round((v - now) / MIN) + " min";
  return id === "temperature" ? "set" : v ? "yes" : "no";
}

function publish(f, now) {
  const before = get("facts", {});
  const held = started ? get("held", {}) : {};
  started = true;
  const values = {};
  const changed = [];
  for (const id of IDS) {
    const x = f[id];
    const v = x ? x.value : null;
    // A dry forecast's end moves with each forecast: kept as "dry", so only a change of the start ahead is logged.
    values[id] = x && x.dry ? "dry" : v;
    if (needsSet(held[id], x, now)) toSet[id] = x;
    else delete toSet[id];
    const was = before[id];
    const moved = id === "temperature" ? (was == null) !== (v === null) : was !== values[id];
    if (moved) changed.push(id + " " + shown(id, values[id], now));
  }
  storage.set("facts", values);
  if (changed.length) log("facts: " + changed.join(", "));
  if (!flushing) flushSets();
}

function yesNo(f) { return f ? t(f.value ? "yes" : "no") : t("unknown"); }
function rainText(f, raining, now) {
  if (raining && raining.value) return t("ui_now");
  if (!f) return t("unknown");
  const mins = Math.max(0, Math.floor((f.value - now) / MIN));
  return f.dry ? t("ui_rain_none", { h: Math.floor(mins / 60) }) : t("ui_rain_in", { n: mins });
}

function show(w, f, trouble, now) {
  const blocks = [];
  const h = w ? hourAt(w.hours, now) : null;
  if (h && h.temp !== null) blocks.push({ type: "value", label: t("ui_now"), value: format.temperature(h.temp, 0), sub: t("ui_updated", { time: format.time(w.at) }) });
  if (trouble) blocks.push({ type: "note", text: t(trouble), tone: "warn" });
  const items = [{ title: t("c_raining"), trailing: yesNo(f.raining) }, { title: t("ui_rain_next"), trailing: rainText(f.rain_at, f.raining, now) }];
  for (const id of ["windy", "air_poor", "pollen_high"]) items.push({ title: t("c_" + id), trailing: yesNo(f[id]) });
  blocks.push({ type: "list", label: t("ui_conditions"), items });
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
  else if (r.kind === "fetched") log("rain check: " + stepsText(r.data.quarters));
  const w = merge(l.w, r.data || shared("rain"));
  const asked = w ? latest(r.data && km(r.data, w) <= MOVE_KM ? r.data.at : null, w.at) : null;
  const holdUntil = asked != null && validUntil(asked) > now ? validUntil(asked) : null;
  const f = hold(outlast(factSet(w, now)), holdUntil);
  publish(f, now);
  if (w) {
    const kept = shared("wet"), last = rainSeen(kept, w, now);
    if (last && last !== kept) storage.shared.set("wet", last);
    const list = spellMoments(w, now, last);
    publishMoments(list);
    noteSameRain(f, list, now);
  }
  const trouble = l.kind === "no_location" ? "ui_no_location" : l.kind === "rate_limited" ? "ui_rate_limited" : l.kind === "failed" && !l.w ? "ui_failed" : null;
  show(w, f, trouble, now);

  const run = Object.assign({ lastHourly: null, morning: {} }, get("run", {}));
  const off = offOf(w, now);
  const out = [];
  for (const time of checkTimes()) {
    if (!morningDue(minutesOf(time), run.morning[time], now, off)) continue;
    if (!w) { log("morning check " + time + " skipped, no forecast (" + why + ")"); continue; }
    const s = morning(w, now, off);
    const day = local(now, off).day;
    log(s.note + " (" + time + ")" + (s.fires.length ? " -> rain_today" : ""));
    for (const x of s.fires) out.push(Object.assign(x, { key: day + "@" + time, attrs: { at: [time] } }));
    run.morning[time] = day;
  }
  let state = getState();
  if (w && hourlyDue(run.lastHourly, now)) {
    for (const fn of [pollenStep, airStep]) {
      const s = fn(w, now, state, off);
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
on("WATCH_CONNECTION_CHANGED", (e) => { if (e && e.fields && e.fields.connected === false) return; return serial(() => tick("watch connected")); });

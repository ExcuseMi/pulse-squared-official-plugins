// Prayer times: the moments of one tradition, worked out on the phone from its location (no network), as a message on
// the watch at each moment (and a reminder before, when set), conditions for When rules and a page with today's times.
// Sun: the low precision solar coordinates of the Astronomical Almanac (as in NOAA's and Jean Meeus's formulas), each
// event worked out again at its own time; about a minute off at most. Times are epoch ms, worked out per date in UTC
// hours from a UTC date's 00:00, so a clock change (DST) never moves them. The UTC date is the one whose solar noon falls
// on the local date (near the date line, UTC+13 and +14, that is the day before), so every moment lands on its own day.
// Timers: every 15 min the plan of the coming moments, also when the plugin starts, a setting changes, the watch
// connects or sends new values (a new location); a moment within 15 min gets an after() to its minute (while the app runs). A moment found up to
// 20 min late is still sent; later ones are skipped with a log line. With no watch connected a moment waits (up to 20 min).
// Logs name kinds and counts only, never a moment or the tradition (religion is personal).
// Storage: "place" the last location (rounded to 0.05 degree, never logged), "on" per moment on/off, "times" own
// times of fixed moments, "adj" Islam minutes per prayer, "sent" what was sent (key -> ms), "held" the conditions set,
// "tr" the tradition of the last run.

const MIN = 60000, HOUR = 3600000, DAY = 86400000, RAD = Math.PI / 180;
const LATE = 20 * MIN, AHEAD = 15 * MIN, SETS = 4, SET_MS = 50, SOON = [5, 15, 30];

// Moments per tradition: [id, on by default, its own time when it is a fixed one].
const MOMENTS = {
  islam: [["fajr", 1], ["sunrise", 0], ["dhuhr", 1], ["asr", 1], ["maghrib", 1], ["isha", 1], ["imsak", 1]],
  judaism: [["shacharit", 1], ["mincha_gedola", 0], ["mincha_ketana", 1], ["maariv", 1], ["candles", 1], ["havdalah", 1]],
  christianity: [["angelus_morning", 1, "06:00"], ["angelus_noon", 1, "12:00"], ["angelus_evening", 1, "18:00"], ["lauds", 0, "07:00"],
    ["terce", 0, "09:00"], ["sext", 0, "12:00"], ["nona", 0, "15:00"], ["vespers", 0, "18:00"], ["compline", 0, "21:00"]],
  sikhism: [["amrit_vela", 1], ["rehras", 1], ["kirtan_sohila", 1, "22:00"]],
  bahai: [["bahai_morning", 1], ["bahai_noon", 1], ["bahai_evening", 1], ["fast_begins", 1], ["fast_ends", 1]],
  hinduism: [["pratah", 1], ["madhyahna", 1], ["sayam", 1]],
  zoroastrianism: [["havan", 1], ["rapithwin", 1], ["uzerin", 1], ["aiwisruthrem", 1], ["ushahin", 1]],
};
// Marks, not prayers: no "prayer time now" or "next prayer" for these.
const MARKS = { sunrise: 1, imsak: 1 };
const PRAYERS = ["fajr", "sunrise", "dhuhr", "asr", "maghrib", "isha"];

// Islamic methods: Fajr and Isha angles (or Isha minutes after Maghrib), Maghrib angle, minutes per prayer (in PRAYERS order).
const METHODS = {
  mwl: { f: 18, i: 17 }, isna: { f: 15, i: 15 }, egypt: { f: 19.5, i: 17.5 }, karachi: { f: 18, i: 18 },
  uq: { f: 18.5, im: 90 }, dubai: { f: 18.2, i: 18.2, adj: [0, 0, 3, 0, 3, 0] }, qatar: { f: 18, im: 90 },
  kuwait: { f: 18, i: 17.5 }, singapore: { f: 20, i: 18 }, turkey: { f: 18, i: 17, adj: [0, -7, 5, 4, 7, 0] },
  tehran: { f: 17.7, i: 14, m: 4.5 },
};
// "Automatic by country": regions as boxes [region, south, north, west, east], the first that holds the place wins.
// Rough borders: near one the method may be a neighbour's (the person can pick one). xx: none of the table (MWL).
const BOXES = [
  ["sg", 1.15, 1.45, 103.6, 104.1], ["xx", -9.6, -8.1, 124, 127.4], ["xx", 25.8, 26.35, 50.35, 50.85],
  ["qa", 24.45, 26.2, 50.7, 51.7], ["ir", 27, 37.3, 51, 61], ["ir", 29, 37.3, 48.6, 51], ["ir", 33, 37.3, 46.2, 48.6], ["ir", 37.3, 38.8, 44.8, 48.4], ["kw", 28.5, 30.1, 46.5, 48.5], ["ae", 22.6, 26.1, 51.5, 56.4],
  ["sa", 17.5, 29.1, 36.5, 55], ["sa", 29.1, 32.2, 37, 44], ["sa", 16.3, 17.5, 41.5, 44.5],
  ["eg", 22, 27, 24.7, 36], ["eg", 27, 31.7, 24.7, 34.2], ["eg", 27.7, 29.6, 34.2, 34.9],
  ["jk", 32.3, 37.1, 73.7, 80.3],
  ["xx", 5.9, 9.9, 79.6, 82], ["xx", 27.4, 30.5, 80, 88.2], ["xx", 26.4, 27.4, 85, 88.2], ["xx", 26.7, 28.3, 88.75, 92.1],
  ["xx", 31.5, 36, 79, 97.4], ["xx", 28.3, 31.5, 81, 97.4], ["xx", 9.5, 28.5, 94.7, 101], ["xx", 9.5, 22.5, 92.35, 94.7],
  ["xx", 32.5, 38.5, 60.5, 70.3], ["xx", 34.05, 38.5, 70.3, 71.6], ["xx", 36.6, 38.5, 71.6, 75],
  ["pk", 6.7, 35.5, 68, 97.4], ["pk", 23.6, 30, 60.9, 68], ["pk", 30, 31, 66.5, 68], ["pk", 35.5, 37.1, 71.6, 77.8],
  ["id", -11, 4.4, 95, 141.1], ["id", 4.4, 7.4, 108, 119.3], ["id", 4.4, 6.75, 99.6, 104.5], ["id", 4.4, 6.1, 94.9, 98.5],
  ["us", 31.33, 49.4, -125, -66.9], ["us", 29.5, 31.33, -104.7, -80], ["us", 28, 29.5, -101.4, -80], ["us", 25.8, 28, -99.5, -97],
  ["us", 24.4, 29, -83, -80], ["us", 51, 71.5, -170, -130], ["us", 18.9, 22.3, -160.3, -154.8], ["us", 41.6, 83.5, -141, -52.6],
  ["eu", 36, 71.5, -10.5, -2], ["eu", 63, 67, -25, -13], ["eu", 37.4, 71.5, -2, 12], ["eu", 34.8, 71.5, 12, 28],
  ["eu", 36, 71.5, 28, 36.5], ["eu", 36.6, 71.5, 36.5, 38], ["eu", 36.8, 71.5, 38, 41.5], ["eu", 37.1, 71.5, 41.5, 45],
  ["eu", 38.8, 43.6, 45, 50.4], ["eu", 45, 72, 45, 60], ["eu", 45.6, 55.5, 50, 87.4], ["eu", 42, 45.6, 46.5, 56],
  ["eu", 43, 45.6, 68, 80], ["eu", 50, 78, 60, 180], ["xx", 41.3, 45.6, 139.3, 146], ["eu", 42, 50, 130, 145],
];
const REGION = { sg: "singapore", id: "singapore", qa: "qatar", kw: "kuwait", ae: "dubai", ir: "tehran", sa: "uq", eg: "egypt", jk: "karachi", pk: "karachi", us: "isna", eu: "turkey", xx: "mwl" };

// ---------------- Dates ----------------

const pad = (n) => String(n).padStart(2, "0");
function dateOf(ms) { const d = new Date(ms); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
function addDays(date, n) { return new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10) + n)).toISOString().slice(0, 10); }
function utc0(date) { return Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)); }
function weekday(date) { return new Date(utc0(date)).getUTCDay(); }
// "HH:MM" on a date, local time.
function localAt(date, hhmm) {
  const m = /^(\d\d?):(\d\d)$/.exec(String(hhmm || ""));
  return m ? new Date(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), +m[1], +m[2]).getTime() : NaN;
}
const roundMin = (ms) => Math.round(ms / MIN) * MIN;

// The tabular Islamic calendar (civil epoch, Kuwaiti algorithm) of a date, `shift` days added (the Hijri adjustment).
function hijri(date, shift = 0) {
  let l = Math.floor(utc0(date) / DAY) + shift + 2440588 - 1948440 + 10632;
  const n = Math.floor((l - 1) / 10631);
  l = l - 10631 * n + 354;
  const j = Math.floor((10985 - l) / 5316) * Math.floor((50 * l) / 17719) + Math.floor(l / 5670) * Math.floor((43 * l) / 15238);
  l = l - Math.floor((30 - j) / 15) * Math.floor((17719 * j) / 50) - Math.floor(j / 16) * Math.floor((15238 * j) / 43) + 29;
  const m = Math.floor((24 * l) / 709);
  return { y: 30 * n + j - 30, m, d: l - Math.floor((709 * m) / 24) };
}

// ---------------- Sun ----------------

// Declination (degrees) and equation of time (hours) at Julian day jd.
function sunAt(jd) {
  const D = jd - 2451545, g = (357.529 + 0.98560028 * D) * RAD, q = 280.459 + 0.98564736 * D;
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD, e = (23.439 - 0.00000036 * D) * RAD;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)) / RAD / 15;
  let eqt = q / 15 - ra;
  eqt -= 24 * Math.round(eqt / 24);
  return { d: Math.asin(Math.sin(e) * Math.sin(L)) / RAD, e: eqt };
}

// The sun of one date at a place: hours from that date's 00:00 UTC (NaN when the sun does not get there).
function solar(date, lat, lon) {
  const jd0 = utc0(date) / DAY + 2440587.5;
  function noon() { let t = 12 - lon / 15; for (let i = 0; i < 3; i++) t = 12 - lon / 15 - sunAt(jd0 + t / 24).e; return t; }
  // When the sun is at altitude a (degrees, or a function of the declination): dir -1 before noon, +1 after.
  function alt(a, dir) {
    let t = 12 - lon / 15 + dir * 6;
    for (let i = 0; i < 4; i++) {
      const s = sunAt(jd0 + t / 24), h = (typeof a === "function" ? a(s.d) : a) * RAD;
      const c = (Math.sin(h) - Math.sin(lat * RAD) * Math.sin(s.d * RAD)) / (Math.cos(lat * RAD) * Math.cos(s.d * RAD));
      if (!(c >= -1 && c <= 1)) return NaN;
      t = 12 - lon / 15 - s.e + (dir * Math.acos(c)) / RAD / 15;
    }
    return t;
  }
  const ms = (h) => utc0(date) + h * HOUR;
  return { noon, alt, ms, rise: () => alt(-0.833, -1), set: () => alt(-0.833, 1) };
}

// The UTC date whose solar noon falls on the local date: the date itself, but near the date line (UTC+13, +14 at
// western longitudes, or a clock far behind) the day before or after.
function sunDate(date, lon) {
  const noon = utc0(date) + (12 - lon / 15) * HOUR, d = dateOf(noon);
  return d === date ? date : addDays(date, d > date ? -1 : 1);
}

// The March equinox (Meeus, Astronomical Algorithms ch. 27, with the 24 periodic terms), epoch ms UT.
const EQ = [485, 324.96, 1934.136, 203, 337.23, 32964.467, 199, 342.08, 20.186, 182, 27.85, 445267.112, 156, 73.14, 45036.886,
  136, 171.52, 22518.443, 77, 222.54, 65928.934, 74, 296.72, 3034.906, 70, 243.58, 9037.513, 58, 119.81, 33718.147, 52, 297.17,
  150.678, 50, 21.02, 2281.226, 45, 247.54, 29929.562, 44, 325.15, 31555.956, 29, 60.93, 4443.417, 18, 155.12, 67555.328, 17,
  288.79, 4562.452, 16, 198.04, 62894.029, 14, 199.76, 31436.921, 12, 95.39, 14577.848, 12, 287.11, 31931.756, 12, 320.81,
  34777.259, 9, 227.73, 1222.114, 8, 15.45, 16859.074];
function marchEquinox(year) {
  const Y = (year - 2000) / 1000;
  const j0 = 2451623.80984 + 365242.37404 * Y + 0.05169 * Y * Y - 0.00411 * Y ** 3 - 0.00057 * Y ** 4;
  const T = (j0 - 2451545) / 36525, W = (35999.373 * T - 2.47) * RAD;
  let S = 0;
  for (let i = 0; i < EQ.length; i += 3) S += EQ[i] * Math.cos((EQ[i + 1] + EQ[i + 2] * T) * RAD);
  const jde = j0 + (0.00001 * S) / (1 + 0.0334 * Math.cos(W) + 0.0007 * Math.cos(2 * W));
  return (jde - 2440587.5) * DAY - 69000; // TT to UT (about 69 s in the 2020s)
}
// Naw-Ruz: the day (sunset to sunset) in Tehran that holds the March equinox. The Fast: the 19 days before it.
// Published dates win where the equinox is within minutes of sunset (2026: 14:46 UT, sunset 14:46 UT).
const NAW_RUZ = { 2026: "2026-03-21" };
function nawRuz(year) {
  if (NAW_RUZ[year]) return NAW_RUZ[year];
  const date = year + "-03-20", eq = marchEquinox(year), tehran = solar(date, 35.6892, 51.389);
  return eq <= tehran.ms(tehran.set()) ? date : year + "-03-21";
}
function inFast(date) { const n = nawRuz(+date.slice(0, 4)); return date < n && date >= addDays(n, -19); }

// ---------------- The moments of a date ----------------

function region(lat, lon) {
  for (const b of BOXES) if (lat >= b[1] && lat < b[2] && lon >= b[3] && lon < b[4]) return b[0];
  return "xx";
}

// The method in force: its name, Asr shadow factor and extra minutes (Indonesia, Malaysia, Brunei: 2 min of safety).
function islamRule(p, o) {
  const r = region(p.lat, p.lon);
  const method = o.method && o.method !== "auto" && METHODS[o.method] ? o.method : REGION[r];
  const hanafi = o.asr === "hanafi" || (o.asr !== "shafii" && r === "jk");
  const rule = o.rule && o.rule !== "auto" ? o.rule : Math.abs(p.lat) > 48 ? "seventh" : "middle";
  return { region: r, method, hanafi, rule, buffer: (!o.method || o.method === "auto") && r === "id" ? 2 : 0 };
}

// Islam: {fajr, sunrise, dhuhr, asr, maghrib, isha, imsak?} in epoch ms of a date. o: {method, asr, rule, adj, ramadan}.
function islam(date, p, o) {
  const sd = sunDate(date, p.lon), R = islamRule(p, o), M = METHODS[R.method], s = solar(sd, p.lat, p.lon);
  const rise = s.rise(), set = s.set(), noon = s.noon();
  const asr = s.alt((d) => Math.atan(1 / ((R.hanafi ? 2 : 1) + Math.tan(Math.abs(p.lat - d) * RAD))) / RAD, 1);
  const maghrib = M.m ? s.alt(-M.m, 1) : set;
  let fajr = s.alt(-M.f, -1), isha = M.im ? maghrib + M.im / 60 : s.alt(-M.i, 1);
  const ramadan = o.ramadan !== false && hijri(date, o.hijri || 0).m === 9;
  if (M.im && ramadan && R.method === "uq") isha += 0.5;
  // High latitudes: Fajr no earlier and Isha no later than a part of the night (sunset to the next sunrise).
  const next = solar(addDays(sd, 1), p.lat, p.lon).rise() + 24;
  const night = next - set;
  if (night > 0) {
    const part = (a) => (R.rule === "seventh" ? 1 / 7 : R.rule === "angle" ? a / 60 : 0.5) * night;
    const early = rise - part(M.f);
    if (isNaN(fajr) || fajr < early) fajr = early;
    if (!M.im) { const late = set + part(M.i); if (isNaN(isha) || isha > late) isha = late; }
  }
  const h = [fajr, rise, noon, asr, maghrib, isha];
  const out = {};
  PRAYERS.forEach((id, i) => {
    const extra = ((M.adj && M.adj[i]) || 0) + (i === 1 ? -R.buffer : R.buffer) + (Number((o.adj || {})[id]) || 0);
    out[id] = roundMin(s.ms(h[i]) + extra * MIN);
  });
  if (ramadan) out.imsak = out.fajr - 10 * MIN;
  return out;
}

// Every moment of a tradition on a date: {id: ms}; NaN when the sun does not rise or set there that day.
function momentsOf(tr, date, p, o) {
  if (tr === "islam") return islam(date, p, o);
  const s = solar(sunDate(date, p.lon), p.lat, p.lon), rise = s.ms(s.rise()), set = s.ms(s.set()), noon = s.ms(s.noon());
  const own = (id, def) => localAt(date, (o.times || {})[id] || def);
  const out = {};
  if (tr === "judaism") {
    const hour = (set - rise) / 12, tzeit = s.ms(s.alt(-8.5, 1));
    out.shacharit = rise + 4 * hour;
    out.mincha_gedola = rise + 6.5 * hour;
    out.mincha_ketana = rise + 9.5 * hour;
    out.maariv = tzeit;
    if (weekday(date) === 5) out.candles = set - (o.candles || 18) * MIN;
    if (weekday(date) === 6) out.havdalah = tzeit;
  } else if (tr === "christianity" || tr === "sikhism") {
    for (const [id, , def] of MOMENTS[tr]) if (def) out[id] = own(id, def);
    if (tr === "sikhism") { out.amrit_vela = rise - (o.amrit || 180) * MIN; out.rehras = set; }
  } else if (tr === "bahai") {
    Object.assign(out, { bahai_morning: rise, bahai_noon: noon, bahai_evening: set });
    if (inFast(date)) Object.assign(out, { fast_begins: rise, fast_ends: set });
  } else if (tr === "hinduism") {
    Object.assign(out, { pratah: rise, madhyahna: noon, sayam: set });
  } else if (tr === "zoroastrianism") {
    Object.assign(out, { havan: rise, rapithwin: noon, uzerin: noon + 3 * HOUR, aiwisruthrem: set, ushahin: noon + 12 * HOUR });
  }
  for (const k of Object.keys(out)) out[k] = k === "candles" ? Math.floor(out[k] / MIN) * MIN : roundMin(out[k]);
  return out;
}

// The name of a moment that day: Maghrib in Ramadan is also Iftar, Rapithwin outside the summer months Second Havan.
function nameOf(id, date, tr, o) {
  if (id === "maghrib" && o.ramadan !== false && hijri(date, o.hijri || 0).m === 9) return t("m_maghrib_iftar");
  if (id === "rapithwin" && (date.slice(5) < "03-21" || date.slice(5) > "10-22")) return t("m_rapithwin_winter");
  return t("m_" + id);
}

function isOn(id, o) {
  const tr = Object.keys(MOMENTS).find((k) => MOMENTS[k].some((m) => m[0] === id));
  const def = tr ? MOMENTS[tr].find((m) => m[0] === id)[1] : 0;
  const v = (o.on || {})[id];
  return typeof v === "boolean" ? v : !!def;
}

// The moments of the dates from `from` for `days` days, in time order: {key, id, date, t, on}.
function plan(p, o, from, days) {
  const out = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(from, i), m = momentsOf(o.tr, date, p, o);
    for (const [id] of MOMENTS[o.tr]) {
      if (!(id in m) || !isFinite(m[id])) continue;
      out.push({ key: date + ":" + id, id, date, t: m[id], on: isOn(id, o) });
    }
  }
  return out.sort((a, b) => a.t - b.t || MOMENTS[o.tr].findIndex((m) => m[0] === a.id) - MOMENTS[o.tr].findIndex((m) => m[0] === b.id));
}

// ---------------- Conditions (pure) ----------------

// Windows [from, to) merged; the value at now and when it changes (null: not within the plan).
function windowFact(windows, now) {
  const w = windows.filter((x) => x[1] > x[0]).sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const x of w) {
    const last = merged[merged.length - 1];
    if (last && x[0] <= last[1]) last[1] = Math.max(last[1], x[1]); else merged.push(x.slice());
  }
  for (const [a, b] of merged) {
    if (now < a) return { value: false, until: a };
    if (now < b) return { value: true, until: b };
  }
  return null;
}

function facts(list, now, o) {
  const ts = list.filter((m) => m.on && !MARKS[m.id]).map((m) => m.t);
  const out = { prayer_now: windowFact(ts.map((t) => [t, t + (o.win || 20) * MIN]), now) };
  for (const n of SOON) out["next_within_" + n] = windowFact(ts.map((t) => [t - n * MIN, t]), now);
  return out;
}

// ---------------- Night ----------------

function minutesOfDay(hhmm) { const m = /^(\d\d?):(\d\d)/.exec(String(hhmm || "")); return m ? +m[1] * 60 + +m[2] : null; }
// The night as the app counts it: the watch's night window and bedtime to wake-up, else 22:00 to 09:30.
function nightSpans(ws) {
  const spans = [];
  for (const [a, b] of [["night_start", "night_end"], ["bedtime", "wake_time"]]) {
    const x = minutesOfDay(ws && ws[a]), y = minutesOfDay(ws && ws[b]);
    if (x !== null && y !== null && x !== y) spans.push([x, y]);
  }
  return spans.length ? spans : [[22 * 60, 9 * 60 + 30]];
}
function inNight(ms, spans) {
  const d = new Date(ms), m = d.getHours() * 60 + d.getMinutes();
  return spans.some(([a, b]) => (a < b ? m >= a && m < b : m >= a || m < b));
}

// ---------------- The app ----------------

function config() {
  const s = settings;
  const num = (v, d) => { const n = parseInt(v, 10); return isNaN(n) ? d : n; };
  const opt = (v, d) => (typeof v === "string" && v.includes("_") ? v.slice(v.indexOf("_") + 1) : d);
  const tr = opt(s.tradition, "islam");
  return {
    tr: MOMENTS[tr] ? tr : "islam", method: opt(s.method, "auto"), asr: opt(s.asr, "auto"), rule: opt(s.high_lat, "auto"),
    hijri: num(s.hijri_adjust, 0), ramadan: s.ramadan !== false, candles: num(s.candles, 18), amrit: num(s.amrit, 180),
    rem: num(s.reminder, 0), win: num(s.now_minutes, 20), nightToo: s.night_too === true,
    on: storage.get("on") || {}, times: storage.get("times") || {}, adj: storage.get("adj") || {},
  };
}

// This instance's watch (several watches at once: its night and connection), else the connected one.
function ctxWatch() {
  try {
    const ws = context().watches || [], own = plugin.watch;
    return (own && ws.find((w) => w.id === own.id)) || ws.find((w) => w.connected) || ws[0] || null;
  } catch (e) { return null; }
}

// The phone's location as the app gives it (2 decimals) for the times; kept rounded to 0.05 degree (about 5 km) for
// when there is none, then with kept: true (the page says so).
function place() {
  let c = null;
  try { c = context(); } catch (e) { /* none */ }
  for (const w of (c && c.watches) || []) {
    const l = w.values && w.values["phone.location"];
    if (l && typeof l.latitude === "number" && typeof l.longitude === "number") {
      const r = { lat: Math.round(l.latitude * 20) / 20, lon: Math.round(l.longitude * 20) / 20 };
      const kept = storage.get("place");
      if (!kept || kept.lat !== r.lat || kept.lon !== r.lon) storage.set("place", r);
      return { lat: Math.round(l.latitude * 100) / 100, lon: Math.round(l.longitude * 100) / 100 };
    }
  }
  const kept = storage.get("place");
  return kept ? { lat: kept.lat, lon: kept.lon, kept: true } : null;
}

function group(list) {
  const out = [];
  for (const m of list) {
    const g = out[out.length - 1];
    if (g && g.t === m.t) g.items.push(m); else out.push({ t: m.t, items: [m] });
  }
  return out;
}
const names = (items, o) => items.map((m) => nameOf(m.id, m.date, o.tr, o)).join(", ");
// The next moment switched on after t, with the others at its minute.
function nextGroup(list, t) {
  const n = list.find((m) => m.on && m.t > t);
  return n ? list.filter((m) => m.on && m.t === n.t) : [];
}
const count = (n) => n + (n === 1 ? " moment" : " moments");

// Sends what is due: moments from now - LATE to now, reminders likewise; each once (by key), at most 4 a run.
function deliver(list, now, o, spans, connected) {
  // The first run and a changed tradition: what is past already counts as given.
  const first = storage.get("sent") === undefined || storage.get("tr") !== o.tr;
  if (storage.get("tr") !== o.tr) storage.set("tr", o.tr);
  const sent = storage.get("sent") || {};
  for (const k of Object.keys(sent)) if (sent[k] < now - 2 * DAY) delete sent[k];
  let actions = 0;
  const on = list.filter((m) => m.on);
  const due = (at, k) => at <= now && !(k in sent);
  const kinds = [["at", (m) => m.t, on]];
  if (o.rem > 0) kinds.push(["before", (m) => m.t - o.rem * MIN, on.filter((m) => m.t > now)]);
  for (const [kind, when, items] of kinds) {
    for (const g of group(items.filter((m) => due(when(m), kind + ":" + m.key)))) {
      const at = when(g.items[0]), what = names(g.items, o), keys = g.items.map((m) => kind + ":" + m.key);
      const mark = () => keys.forEach((k) => { sent[k] = now; });
      const n = count(g.items.length);
      if (first || at < now - 3 * HOUR) { mark(); continue; }
      if (at < now - LATE) { log(kind + ": " + n + " missed, " + Math.round((now - at) / MIN) + " min late, not sent"); mark(); continue; }
      // The night of when the message goes out (now), not of the moment itself.
      if (!o.nightToo && inNight(now, spans)) { log(kind + ": " + n + " in your night, not sent"); mark(); continue; }
      if (!connected) { log(kind + ": " + n + " due, no watch connected, kept for up to 20 min"); continue; }
      if (actions >= 4) break;
      const title = what + " " + format.time(g.t);
      if (kind === "at") {
        const next = nextGroup(list, g.t);
        watch.notify(title, next.length ? t("next_line", { name: names(next, o), time: format.time(next[0].t) }) : t("now_line"),
          { reason: t("reason_at", { name: what }), source: "at_time", key: keys.join(","), deadline: g.t + Math.max(o.win, 15) * MIN });
      } else {
        const left = Math.max(1, Math.round((g.t - now) / MIN));
        watch.notify(title, t("in_min", { n: left }), { reason: t("reason_before", { name: what, n: left }), source: "before", key: keys.join(","), deadline: g.t });
      }
      log(kind + ": " + n + " sent" + (now - at > MIN ? ", " + Math.round((now - at) / MIN) + " min late" : ""));
      mark();
      actions++;
    }
  }
  storage.set("sent", sent);
}

// Sets the conditions that changed or run out within 20 min, at most SETS a run and for SET_MS.
let leftover = false, started = false;
function publish(f, now) {
  const held = started ? storage.get("held") || {} : {}; // after a start the app holds none: all again
  started = true;
  const start = Date.now();
  let done = 0;
  leftover = false;
  for (const id of Object.keys(f)) {
    const x = f[id], h = held[id];
    const v = x ? x.value : null, until = x ? x.until : 0;
    const need = h === undefined || h[0] !== v || (v !== null && h[1] !== until && (until < h[1] || h[1] - now < 20 * MIN));
    if (!need) continue;
    if (done >= SETS || (done > 0 && Date.now() - start >= SET_MS)) { leftover = true; break; }
    try {
      if (x) conditions.set(id, v, { validMinutes: Math.min(10080, Math.max(1, Math.ceil((until - now) / MIN))) });
      else conditions.set(id, null);
    } catch (e) { log("condition " + id + " not set: " + e.message); done++; continue; }
    held[id] = [v, until];
    done++;
  }
  storage.set("held", held);
}

// An after() to the next moment, reminder or change of a condition within 15 min (or a second for left-over sets).
let nextAt = Infinity, waiting = 0;
function schedule(list, f, now, o) {
  const times = [];
  for (const m of list) if (m.on) { times.push(m.t); if (o.rem > 0) times.push(m.t - o.rem * MIN); }
  for (const k of Object.keys(f)) if (f[k]) times.push(f[k].until);
  let next = Math.min(...times.filter((x) => x > now));
  if (leftover) next = Math.min(next, now + 1000);
  if (!(next - now <= AHEAD) || next >= nextAt || waiting >= 3) return;
  nextAt = next;
  waiting++;
  try {
    after(Math.min(900000, Math.max(1000, next - now + 500)), () => { waiting--; if (nextAt <= Date.now() + 1000) nextAt = Infinity; run("on time"); });
  } catch (e) { waiting--; nextAt = Infinity; log("no timer: " + e.message); }
}

function inText(ms) {
  const m = Math.max(0, Math.round(ms / MIN));
  return m < 60 ? t("in_min", { n: format.number(m) }) : t("in_h_min", { h: format.number(Math.floor(m / 60)), m: format.number(m % 60) });
}

function sourceOff(id) {
  try { const s = sources.setup(id); return !!s && s.on === false; } catch (e) { return false; }
}

function blocks(p, list, now, o) {
  const out = [];
  if (!p) out.push({ type: "note", text: t("ui_no_location"), tone: "warn" });
  if (p && p.kept) out.push({ type: "note", text: t("ui_kept_place") });
  if (sourceOff("at_time")) out.push({ type: "note", text: t("ui_at_off"), tone: "warn" });
  if (o.rem > 0 && sourceOff("before")) out.push({ type: "note", text: t("ui_before_off"), tone: "warn" });
  const today = dateOf(now);
  const next = nextGroup(list, now);
  if (next.length) out.push({ type: "value", label: t("ui_next", { name: names(next, o) }), value: format.time(next[0].t), sub: inText(next[0].t - now) });
  const day = list.filter((m) => m.date === today);
  if (day.length) out.push({ type: "list", label: t("ui_today", { date: format.date(now) }), items: day.map((m) => ({
    title: nameOf(m.id, m.date, o.tr, o), trailing: format.time(m.t), ...(m.on ? {} : { sub: t("ui_off") }) })) });
  if (p && o.tr === "islam") {
    const R = islamRule(p, o);
    out.push({ type: "note", text: t("ui_method", { method: t("c_" + R.method), asr: t(R.hanafi ? "a_hanafi" : "a_shafii") }) +
      (o.method === "auto" ? " " + t("ui_auto") : "") + (R.buffer ? " " + t("ui_buffer") : "") });
    if (o.ramadan && hijri(today, o.hijri).m === 9) out.push({ type: "note", text: t("ui_ramadan") });
  }
  if (p && o.tr === "bahai" && inFast(today)) out.push({ type: "note", text: t("ui_fast") });
  if (p) {
    // Far north or south: a moment the sun does not reach today is left out; say so.
    const m = momentsOf(o.tr, today, p, o), gone = MOMENTS[o.tr].filter(([id]) => id in m && !isFinite(m[id]));
    if (gone.length) out.push({ type: "note", text: t("ui_no_sun", { names: gone.map(([id]) => t("m_" + id)).join(", ") }) });
  }
  out.push({ type: "text", text: t("ui_on_watch") });
  for (const [id, , def] of MOMENTS[o.tr]) {
    out.push({ type: "toggle", id: "on." + id, label: t("m_" + id), value: isOn(id, o) });
    if (def) out.push({ type: "input", id: "time." + id, label: t("ui_time_of", { name: t("m_" + id) }), kind: "time", value: o.times[id] || def });
  }
  if (o.tr === "islam") {
    out.push({ type: "text", text: t("ui_adjust") });
    for (const id of PRAYERS) out.push({ type: "input", id: "adj." + id, label: t("m_" + id), kind: "number", value: Number(o.adj[id]) || 0, unit: t("unit_min"), min: -30, max: 30, step: 1 });
  }
  if (!o.nightToo) out.push({ type: "note", text: t("ui_night") });
  return out;
}

function run(why) {
  const now = Date.now(), o = config(), p = place();
  const list = p ? plan(p, o, addDays(dateOf(now), -1), 3) : [];
  const f = p ? facts(list, now, o) : { prayer_now: null, next_within_5: null, next_within_15: null, next_within_30: null };
  const w = ctxWatch() || {};
  if (p) deliver(list, now, o, nightSpans(w.settings), w.connected === true);
  ui.show(blocks(p, list, now, o), { today: true });
  publish(f, now);
  if (p) schedule(list, f, now, o);
  if (why !== "on time" && why !== "timer" && why !== "values") log("Prayer times (" + why + "): " + (p ? list.filter((m) => m.on && m.t > now).length + " ahead" : "no location yet"));
}

every(15, () => run("timer"));
on("PLUGIN_STARTED", () => run("start"));
on("SETTINGS_CHANGED", () => run("settings"));
on("TIMEZONE_CHANGED", () => run("time zone"));
on("LOCALE_CHANGED", () => run("language"));
// A moment that waited for the watch goes out when it connects; new values may hold a new location.
on("WATCH_CONNECTION_CHANGED", (e) => { if (e && e.fields && e.fields.connected === false) return; run("watch connected"); });
on("WATCH_VALUES_CHANGED", () => run("values"));
on("ui:toggle", (e) => {
  const id = String(e.id).slice(3), on = storage.get("on") || {};
  on[id] = e.value === true;
  storage.set("on", on);
  // Switched on: what of it is past already counts as given (no message for a moment some minutes ago).
  const sent = storage.get("sent"), p = on[id] && sent ? place() : null;
  if (p) {
    const now = Date.now(), o = config(), rem = o.rem * MIN;
    for (const m of plan(p, o, addDays(dateOf(now), -1), 3)) {
      if (m.id !== id) continue;
      if (m.t <= now) sent["at:" + m.key] = now;
      if (rem > 0 && m.t - rem <= now) sent["before:" + m.key] = now;
    }
    storage.set("sent", sent);
  }
  run("switch");
});
on("ui:input", (e) => {
  const [kind, id] = String(e.id).split(".");
  if (kind === "time" && /^\d\d?:\d\d$/.test(String(e.value))) { const x = storage.get("times") || {}; x[id] = String(e.value); storage.set("times", x); }
  if (kind === "adj" && PRAYERS.includes(id)) { const x = storage.get("adj") || {}; x[id] = Math.max(-30, Math.min(30, Math.round(Number(e.value) || 0))); storage.set("adj", x); }
  run("change");
});

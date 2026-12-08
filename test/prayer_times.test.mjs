// node --test test/*.test.mjs  (runs prayer_times/index.js in a vm with stubs of the app's plugin API)
// Reference times are public ones for public city centres, fetched 2026-12-08 (none is a person's location):
//  - AlAdhan prayer times API (api.aladhan.com/v1/timings, method and latitudeAdjustmentMethod as noted)
//  - Diyanet Isleri Baskanligi, Istanbul (city 9541), through its mirror ezanvakti.emushaf.net/vakitler/9541
//  - Kemenag RI (Indonesia's ministry of religious affairs), Kota Jakarta (1301), through api.myquran.com/v2/sholat
//  - Hebcal zmanim and Shabbat times (www.hebcal.com/zmanim, /shabbat with b=18 and M=on)
//  - Naw-Ruz: bahai.org/action/devotional-life/calendar (Naw-Ruz 21 March 2026; the Fast 2 to 20 March 2027) and the
//    2024 to 2031 table of en.wikipedia.org/wiki/Badi_calendar
//  - Ramadan 1447: 1 Ramadan = 18 February 2026, 1 Shawwal = 20 March 2026 (Umm al-Qura calendar)
process.env.TZ = "UTC";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const dir = new URL("../prayer_times/", import.meta.url);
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
const MIN = 60000;
const MECCA = { latitude: 21.42, longitude: 39.83 };

const DEFAULTS = { tradition: "o_islam", reminder: "r_off", now_minutes: "20 min", night_too: false, method: "o_auto", asr: "a_auto",
  high_lat: "h_auto", ramadan: true, hijri_adjust: "0", candles: "18 min", amrit: "180 min" };

function plugin(opts = {}) {
  const lang = opts.dutch ? NL : EN;
  const h = { now: opts.now ?? Date.parse("2026-04-15T12:00:00Z"), store: opts.store ?? {}, timers: [], handlers: {}, sent: [], logs: [],
    conditions: {}, condSets: [], delays: [], shown: [], location: opts.location === undefined ? MECCA : opts.location, settings: { ...DEFAULTS, ...(opts.settings || {}) } };
  class FakeDate extends Date {
    constructor(...a) { if (a.length) super(...a); else super(h.now); }
    static now() { return h.now; }
  }
  const ctx = {
    Date: FakeDate,
    settings: h.settings,
    storage: {
      get: (k) => (k in h.store ? JSON.parse(JSON.stringify(h.store[k])) : undefined),
      set: (k, v) => { h.store[k] = JSON.parse(JSON.stringify(v)); },
      remove: (k) => { delete h.store[k]; }, keys: () => Object.keys(h.store),
    },
    t: (k, args) => String(lang[k] ?? k).replace(/\{(\w+)\}/g, (_, a) => String(args?.[a])),
    format: { time: (ms) => new Date(ms).toISOString().slice(11, 16), date: (ms) => new Date(ms).toISOString().slice(0, 10), number: (n) => String(n) },
    log: (s) => h.logs.push(s),
    context: () => ({ watches: [{ id: "w1", name: "Watch", model: "DW-H5600", connected: true,
      values: h.location ? { "phone.location": h.location } : {}, settings: opts.watchSettings ?? { night_start: "19:00", night_end: "01:00" } }] }),
    watch: { notify: (title, message, o) => h.sent.push({ title, message, ...o }) },
    conditions: { set: (id, v, o) => { h.conditions[id] = { value: v, ...(o || {}) }; h.condSets.push(id); } },
    ui: { show: (b, o) => h.shown.push({ blocks: b, ...o }) },
    every: (m, fn) => h.timers.push({ m, fn }),
    after: (ms, fn) => { if (h.delays.length >= 4) throw new Error("more than 4 waiting"); h.delays.push({ ms, fn }); },
    on: (k, fn) => { h.handlers[k] = fn; },
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  h.ctx = ctx;
  h.tick = (at) => { if (at !== undefined) h.now = at; h.timers[0].fn(); };
  h.fire = () => { const d = h.delays.shift(); h.now += d.ms; d.fn(); };
  h.blocks = () => h.shown[h.shown.length - 1].blocks;
  return h;
}
const fns = plugin().ctx;

// "HH:MM" of ms in a time zone, and the minutes between two such texts.
const hm = (ms, tz) => new Date(ms).toLocaleTimeString("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function minutesApart(a, b) { const d = Math.abs((+a.slice(0, 2) * 60 + +a.slice(3)) - (+b.slice(0, 2) * 60 + +b.slice(3))); return Math.min(d, 1440 - d); }
function near(got, want, tz, label, within = 1) {
  for (const k of Object.keys(want)) {
    assert.ok(k in got && isFinite(got[k]), label + ": " + k + " missing");
    const g = hm(got[k], tz);
    assert.ok(minutesApart(g, want[k]) <= within, label + ": " + k + " " + g + ", reference " + want[k]);
  }
}
const P = (lat, lon) => ({ lat, lon });

// ---------------- Islam: published references ----------------

const ISLAM = [
  // [label, date, lat, lon, time zone, options, reference]
  ["Mecca, Umm al-Qura (AlAdhan 4)", "2026-06-15", 21.4225, 39.8262, "Asia/Riyadh", {}, { fajr: "04:10", sunrise: "05:38", dhuhr: "12:21", asr: "15:41", maghrib: "19:04", isha: "20:34" }],
  ["Mecca, winter (AlAdhan 4)", "2026-01-15", 21.4225, 39.8262, "Asia/Riyadh", {}, { fajr: "05:41", sunrise: "07:01", dhuhr: "12:30", asr: "15:37", maghrib: "17:59", isha: "19:29" }],
  ["Istanbul, Diyanet official", "2026-12-03", 41.0082, 28.9784, "Europe/Istanbul", {}, { fajr: "06:33", sunrise: "08:04", dhuhr: "12:59", asr: "15:22", maghrib: "17:43", isha: "19:09" }],
  ["Istanbul, Diyanet (AlAdhan 13)", "2026-04-15", 41.0082, 28.9784, "Europe/Istanbul", {}, { fajr: "04:47", sunrise: "06:18", dhuhr: "13:09", asr: "16:51", maghrib: "19:51", isha: "21:16" }],
  ["New York, ISNA winter (AlAdhan 2)", "2026-01-15", 40.7128, -74.006, "America/New_York", {}, { fajr: "05:58", sunrise: "07:18", dhuhr: "12:06", asr: "14:33", maghrib: "16:53", isha: "18:14" }],
  ["New York, ISNA summer (AlAdhan 2)", "2026-07-15", 40.7128, -74.006, "America/New_York", {}, { fajr: "04:03", sunrise: "05:38", dhuhr: "13:02", asr: "17:01", maghrib: "20:26", isha: "22:01" }],
  ["Jakarta, Kemenag official", "2026-03-15", -6.2088, 106.8456, "Asia/Jakarta", {}, { fajr: "04:43", sunrise: "05:54", dhuhr: "12:05", asr: "15:12", maghrib: "18:09", isha: "19:17", imsak: "04:33" }],
  ["Karachi (AlAdhan 1)", "2026-04-15", 24.8607, 67.0011, "Asia/Karachi", {}, { fajr: "04:52", sunrise: "06:10", dhuhr: "12:32", asr: "16:00", maghrib: "18:54", isha: "20:13" }],
  ["Srinagar, Karachi Hanafi (AlAdhan 1, school 1)", "2026-04-15", 34.0837, 74.7973, "Asia/Kolkata", {}, { fajr: "04:33", sunrise: "06:00", dhuhr: "12:31", asr: "17:10", maghrib: "19:02", isha: "20:30" }],
  ["Cairo, Egyptian (AlAdhan 5)", "2026-04-15", 30.0444, 31.2357, "Africa/Cairo", {}, { fajr: "03:58", sunrise: "05:28", dhuhr: "11:55", asr: "15:29", maghrib: "18:22", isha: "19:43" }],
  ["Dubai (AlAdhan 16)", "2026-04-15", 25.2048, 55.2708, "Asia/Dubai", {}, { fajr: "04:37", sunrise: "05:57", dhuhr: "12:22", asr: "15:48", maghrib: "18:45", isha: "20:01" }],
  ["Kuwait (AlAdhan 9)", "2026-04-15", 29.3759, 47.9774, "Asia/Kuwait", {}, { fajr: "04:00", sunrise: "05:22", dhuhr: "11:48", asr: "15:22", maghrib: "18:15", isha: "19:35" }],
  ["Doha, Qatar (AlAdhan 10)", "2026-04-15", 25.2854, 51.531, "Asia/Qatar", {}, { fajr: "03:53", sunrise: "05:12", dhuhr: "11:34", asr: "15:03", maghrib: "17:57", isha: "19:27" }],
  ["Singapore (AlAdhan 11)", "2026-04-15", 1.3521, 103.8198, "Asia/Singapore", {}, { fajr: "05:43", sunrise: "07:01", dhuhr: "13:05", asr: "16:20", maghrib: "19:09", isha: "20:19" }],
  ["Tehran, picked (AlAdhan 7)", "2026-04-15", 35.6892, 51.389, "Asia/Tehran", { method: "tehran" }, { fajr: "04:04", sunrise: "05:32", dhuhr: "12:05", asr: "15:44", maghrib: "18:56", isha: "19:46" }],
];

test("Islam: within a minute of published times (Mecca, Istanbul, New York, Jakarta, Karachi, Srinagar, Cairo, Gulf, Singapore, Tehran)", () => {
  for (const [label, date, lat, lon, tz, o, want] of ISLAM) near(fns.islam(date, P(lat, lon), o), want, tz, label);
});

test("Islam: DST days in New York stay within a minute (AlAdhan 2, 8 March and 1 November 2026)", () => {
  near(fns.islam("2026-03-08", P(40.7128, -74.006), {}), { fajr: "06:04", sunrise: "07:19", dhuhr: "13:07", asr: "16:21", maghrib: "18:55", isha: "20:10" }, "America/New_York", "8 March");
  near(fns.islam("2026-11-01", P(40.7128, -74.006), {}), { fajr: "05:10", sunrise: "06:26", dhuhr: "11:40", asr: "14:29", maghrib: "16:52", isha: "18:09" }, "America/New_York", "1 November");
});

// ---------------- Method by country ----------------

test("automatic method by country: the prior table (Turkey and Europe Diyanet, US/CA ISNA, EG, PK/IN/BD Karachi, SA, AE, QA, KW, ID/MY/BN, SG, else MWL)", () => {
  const cases = {
    turkey: [[41.01, 28.98], [39.93, 32.86], [37.07, 37.38], [37.16, 38.79], [52.37, 4.9], [52.52, 13.4], [40.42, -3.7], [41.9, 12.5], [37.98, 23.73],
      [55.75, 37.62], [51.51, -0.13], [53.35, -6.26], [64.15, -21.94], [59.33, 18.07], [43.24, 76.89], [40.41, 49.87], [41.72, 44.79], [36.72, -4.42], [39.57, 2.65]],
    isna: [[40.71, -74.01], [34.05, -118.24], [43.65, -79.38], [29.76, -95.37], [25.76, -80.19], [61.22, -149.9], [21.31, -157.86], [49.28, -123.12], [41.88, -87.63]],
    egypt: [[30.04, 31.24], [31.2, 29.92], [25.69, 32.64], [27.91, 34.33]],
    karachi: [[24.86, 67.0], [31.55, 74.34], [33.68, 73.05], [28.61, 77.21], [19.08, 72.88], [23.81, 90.41], [13.08, 80.27], [34.08, 74.8]],
    uq: [[21.42, 39.83], [24.71, 46.68], [21.49, 39.19], [24.47, 39.61], [16.89, 42.55]],
    dubai: [[25.2, 55.27], [24.45, 54.38]],
    qatar: [[25.29, 51.53]], kuwait: [[29.38, 47.98]],
    singapore: [[1.35, 103.82], [-6.21, 106.85], [3.14, 101.69], [4.89, 114.94], [-7.25, 112.75], [5.98, 116.07]],
    mwl: [[33.97, -6.85], [36.81, 10.18], [36.75, 3.06], [36.2, 37.13], [36.34, 43.13], [31.95, 35.93], [26.23, 50.59], [19.43, -99.13],
      [27.72, 85.32], [6.93, 79.86], [34.53, 69.17], [35.69, 51.39], [6.52, 3.38], [-33.87, 151.21], [35.68, 139.69], [-23.55, -46.63], [33.89, 35.5]],
  };
  for (const [method, places] of Object.entries(cases)) {
    for (const [lat, lon] of places) assert.equal(fns.islamRule({ lat, lon }, {}).method, method, lat + ", " + lon);
  }
});

test("automatic Asr and safety minutes: Hanafi in Jammu and Kashmir, 2 min in Indonesia, Malaysia and Brunei, not Singapore", () => {
  assert.equal(fns.islamRule(P(34.08, 74.8), {}).hanafi, true);
  assert.equal(fns.islamRule(P(28.61, 77.21), {}).hanafi, false);
  assert.equal(fns.islamRule(P(34.08, 74.8), { asr: "shafii" }).hanafi, false);
  assert.equal(fns.islamRule(P(41.01, 28.98), { asr: "hanafi" }).hanafi, true);
  assert.equal(fns.islamRule(P(-6.21, 106.85), {}).buffer, 2);
  assert.equal(fns.islamRule(P(3.14, 101.69), {}).buffer, 2);
  assert.equal(fns.islamRule(P(4.89, 114.94), {}).buffer, 2);
  assert.equal(fns.islamRule(P(1.35, 103.82), {}).buffer, 0);
  assert.equal(fns.islamRule(P(-6.21, 106.85), { method: "singapore" }).buffer, 0, "a picked method has no extra minutes");
  const auto = fns.islam("2026-03-15", P(-6.2088, 106.8456), {}), sg = fns.islam("2026-03-15", P(-6.2088, 106.8456), { method: "singapore" });
  assert.equal((auto.fajr - sg.fajr) / MIN, 2);
  assert.equal((auto.sunrise - sg.sunrise) / MIN, -2);
});

test("a picked method and the minutes per prayer", () => {
  const p = P(40.7128, -74.006);
  const isna = fns.islam("2026-01-15", p, {}), mwl = fns.islam("2026-01-15", p, { method: "mwl" });
  assert.ok(mwl.fajr < isna.fajr, "MWL 18 degrees is earlier than ISNA 15");
  const moved = fns.islam("2026-01-15", p, { adj: { asr: 5, isha: -3 } });
  assert.equal((moved.asr - isna.asr) / MIN, 5);
  assert.equal((moved.isha - isna.isha) / MIN, -3);
  assert.equal(moved.fajr, isna.fajr);
});

// ---------------- High latitudes ----------------

test("high latitude: London in June, MWL, each rule within a minute (AlAdhan 3 with latitudeAdjustmentMethod 2, 1, 3)", () => {
  const p = P(51.5074, -0.1278), tz = "Europe/London";
  near(fns.islam("2026-06-21", p, { method: "mwl" }), { fajr: "03:40", sunrise: "04:43", dhuhr: "13:02", asr: "17:25", maghrib: "21:22", isha: "22:25" }, tz, "auto (seventh)");
  near(fns.islam("2026-06-21", p, { method: "mwl", rule: "seventh" }), { fajr: "03:40", isha: "22:25" }, tz, "seventh");
  near(fns.islam("2026-06-21", p, { method: "mwl", rule: "middle" }), { fajr: "01:02", isha: "01:02" }, tz, "middle");
  near(fns.islam("2026-06-21", p, { method: "mwl", rule: "angle" }), { fajr: "02:31", isha: "23:27" }, tz, "angle");
  near(fns.islam("2026-06-21", P(59.9139, 10.7522), { method: "mwl" }), { fajr: "03:10", sunrise: "03:54", maghrib: "22:44", isha: "23:28" }, "Europe/Oslo", "Oslo, seventh");
});

test("high latitude: automatic is one seventh above 48 degrees north or south, the middle of the night below", () => {
  assert.equal(fns.islamRule(P(51.5, -0.13), {}).rule, "seventh");
  assert.equal(fns.islamRule(P(-53.2, -70.9), {}).rule, "seventh");
  assert.equal(fns.islamRule(P(40.7, -74), {}).rule, "middle");
  assert.equal(fns.islamRule(P(51.5, -0.13), { rule: "angle" }).rule, "angle");
});

test("high latitude: where the sun does not set there is no sunrise, Maghrib or Isha, the rest stays", () => {
  const t = fns.islam("2026-06-21", P(69.65, 18.96), { method: "mwl" });
  for (const k of ["sunrise", "maghrib", "isha", "fajr"]) assert.ok(!isFinite(t[k]), k);
  assert.ok(isFinite(t.dhuhr) && isFinite(t.asr));
  const list = fns.plan(P(69.65, 18.96), { tr: "islam", on: {}, adj: {}, times: {} }, "2026-06-21", 1);
  assert.deepEqual(Array.from(list, (m) => m.id), ["dhuhr", "asr"]);
});

// ---------------- Ramadan ----------------

test("Ramadan 1447: 18 February to 19 March 2026 by the tabular calendar, as Umm al-Qura; the Hijri adjustment moves it", () => {
  assert.equal(fns.hijri("2026-02-17").m, 8);
  assert.deepEqual({ ...fns.hijri("2026-02-18") }, { y: 1447, m: 9, d: 1 });
  assert.equal(fns.hijri("2026-03-19").m, 9);
  assert.deepEqual({ ...fns.hijri("2026-03-20") }, { y: 1447, m: 10, d: 1 });
  assert.equal(fns.hijri("2026-02-17", 1).m, 9, "+1 day: Ramadan a day earlier");
  assert.equal(fns.hijri("2026-02-18", -1).m, 8, "-1 day: a day later");
});

test("Ramadan: Imsak 10 min before Fajr, Maghrib is also Iftar, Umm al-Qura Isha 120 min after Maghrib (AlAdhan 4, 24 February 2026)", () => {
  const p = P(21.4225, 39.8262);
  const r = fns.islam("2026-02-24", p, {});
  near(r, { imsak: "05:19", fajr: "05:29", maghrib: "18:23", isha: "20:23" }, "Asia/Riyadh", "Mecca in Ramadan");
  assert.equal((r.fajr - r.imsak) / MIN, 10);
  assert.equal((r.isha - r.maghrib) / MIN, 120);
  assert.equal(fns.nameOf("maghrib", "2026-02-24", "islam", {}), "Maghrib, Iftar");
  assert.equal(fns.nameOf("maghrib", "2026-04-15", "islam", {}), "Maghrib");
  const off = fns.islam("2026-02-24", p, { ramadan: false });
  assert.ok(!("imsak" in off));
  assert.equal(fns.nameOf("maghrib", "2026-02-24", "islam", { ramadan: false }), "Maghrib");
  const after = fns.islam("2026-04-15", p, {});
  assert.ok(!("imsak" in after));
  assert.equal((after.isha - after.maghrib) / MIN, 90);
});

// ---------------- Judaism ----------------

test("Judaism: zmanim, Friday candle lighting and Saturday havdalah in New York (Hebcal)", () => {
  const ny = P(40.7128, -74.006), tz = "America/New_York";
  const fri = fns.momentsOf("judaism", "2026-06-12", ny, {});
  near(fri, { shacharit: "10:25", mincha_gedola: "13:34", mincha_ketana: "17:20", maariv: "21:18", candles: "20:09" }, tz, "Friday 12 June");
  assert.ok(!("havdalah" in fri));
  const sat = fns.momentsOf("judaism", "2026-06-13", ny, {});
  near(sat, { shacharit: "10:26", maariv: "21:19", havdalah: "21:19" }, tz, "Saturday 13 June");
  assert.ok(!("candles" in sat));
  assert.equal(sat.havdalah, sat.maariv);
  near(fns.momentsOf("judaism", "2026-12-04", ny, {}), { shacharit: "10:12", mincha_gedola: "12:10", mincha_ketana: "14:31", maariv: "17:14", candles: "16:10" }, tz, "Friday 4 December");
  near(fns.momentsOf("judaism", "2026-12-05", ny, {}), { havdalah: "17:14" }, tz, "Saturday 5 December");
  const wed = fns.momentsOf("judaism", "2026-06-10", ny, {});
  assert.ok(!("candles" in wed) && !("havdalah" in wed));
});

test("Judaism: candle lighting minutes setting; London and Amsterdam (Hebcal), also on the DST days", () => {
  const ny = P(40.7128, -74.006);
  const a = fns.momentsOf("judaism", "2026-06-12", ny, {}), b = fns.momentsOf("judaism", "2026-06-12", ny, { candles: 40 });
  assert.equal((a.candles - b.candles) / MIN, 22);
  near(fns.momentsOf("judaism", "2026-06-21", P(51.5074, -0.1278), {}), { shacharit: "10:16", mincha_gedola: "13:44", mincha_ketana: "17:54", maariv: "22:36" }, "Europe/London", "London");
  near(fns.momentsOf("judaism", "2026-03-29", P(52.3676, 4.9041), {}), { shacharit: "11:38", mincha_gedola: "14:18", mincha_ketana: "17:29", maariv: "21:01" }, "Europe/Amsterdam", "Amsterdam 29 March");
  near(fns.momentsOf("judaism", "2026-10-25", P(52.3676, 4.9041), {}), { shacharit: "10:44", mincha_gedola: "12:49", mincha_ketana: "15:19", maariv: "18:16" }, "Europe/Amsterdam", "Amsterdam 25 October");
});

// ---------------- The other traditions ----------------

test("Hinduism: Sandhya at sunrise, solar noon and sunset (Hebcal sunrise, chatzot, sunset: Delhi, Mumbai)", () => {
  near(fns.momentsOf("hinduism", "2026-04-15", P(28.6139, 77.209), {}), { pratah: "05:56", madhyahna: "12:21", sayam: "18:47" }, "Asia/Kolkata", "Delhi");
  near(fns.momentsOf("hinduism", "2026-04-15", P(19.076, 72.8777), {}), { pratah: "06:21", madhyahna: "12:39", sayam: "18:56" }, "Asia/Kolkata", "Mumbai");
});

test("Sikhism: Amrit vela before sunrise (setting), Rehras at sunset, Kirtan Sohila at its own time (Amritsar, Hebcal sun times)", () => {
  const p = P(31.634, 74.8723), tz = "Asia/Kolkata";
  const m = fns.momentsOf("sikhism", "2026-04-15", p, {});
  near(m, { amrit_vela: "03:02", rehras: "18:59" }, tz, "Amritsar");
  assert.equal(hm(m.kirtan_sohila, "UTC"), "22:00", "local time of the test: UTC");
  const own = fns.momentsOf("sikhism", "2026-04-15", p, { amrit: 90, times: { kirtan_sohila: "21:15" } });
  near(own, { amrit_vela: "04:32" }, tz, "90 min");
  assert.equal(hm(own.kirtan_sohila, "UTC"), "21:15");
});

test("Bahá'í: Naw-Ruz 2024 to 2031 and the Fast before it, its sunrise and sunset; the three prayer windows daily", () => {
  const want = { 2024: 20, 2025: 20, 2026: 21, 2027: 21, 2028: 20, 2029: 20, 2030: 20, 2031: 21 };
  for (const [y, d] of Object.entries(want)) assert.equal(fns.nawRuz(+y), y + "-03-" + d, "Naw-Ruz " + y);
  assert.equal(fns.inFast("2027-03-01"), false);
  assert.equal(fns.inFast("2027-03-02"), true);
  assert.equal(fns.inFast("2027-03-20"), true);
  assert.equal(fns.inFast("2027-03-21"), false);
  const tehran = P(35.6892, 51.389);
  const day = fns.momentsOf("bahai", "2027-03-10", tehran, {});
  assert.equal(day.fast_begins, day.bahai_morning);
  assert.equal(day.fast_ends, day.bahai_evening);
  const normal = fns.momentsOf("bahai", "2026-03-20", tehran, {});
  near(normal, { bahai_morning: "06:08", bahai_noon: "12:12", bahai_evening: "18:16" }, "Asia/Tehran", "Tehran 20 March 2026");
  assert.ok(fns.inFast("2026-03-20"), "2026: the Fast runs to 20 March, Naw-Ruz on the 21st");
  assert.ok(!("fast_begins" in fns.momentsOf("bahai", "2026-04-01", tehran, {})));
});

test("Zoroastrianism: the five gahs from sunrise, solar noon, noon + 3 h, sunset and solar midnight; Second Havan in winter", () => {
  const m = fns.momentsOf("zoroastrianism", "2026-04-15", P(19.076, 72.8777), {});
  near(m, { havan: "06:21", rapithwin: "12:39", uzerin: "15:39", aiwisruthrem: "18:56", ushahin: "00:39" }, "Asia/Kolkata", "Mumbai");
  assert.ok(m.ushahin > m.aiwisruthrem, "Ushahin is the night after");
  assert.equal(fns.nameOf("rapithwin", "2026-04-15", "zoroastrianism", {}), "Rapithwin Gah");
  assert.equal(fns.nameOf("rapithwin", "2026-12-01", "zoroastrianism", {}), "Second Havan");
  assert.equal(fns.nameOf("rapithwin", "2026-03-20", "zoroastrianism", {}), "Second Havan");
});

test("Christianity: Angelus at 6, 12 and 18 local, the hours at their own times, a clock change kept (Amsterdam, New York)", () => {
  const was = process.env.TZ;
  try {
    process.env.TZ = "Europe/Amsterdam";
    const p = P(52.37, 4.9);
    const before = fns.momentsOf("christianity", "2026-03-28", p, {}), after = fns.momentsOf("christianity", "2026-03-29", p, {});
    assert.equal(new Date(before.angelus_morning).toISOString(), "2026-03-28T05:00:00.000Z");
    assert.equal(new Date(after.angelus_morning).toISOString(), "2026-03-29T04:00:00.000Z", "summer time from 29 March");
    assert.equal(new Date(after.angelus_evening).toISOString(), "2026-03-29T16:00:00.000Z");
    const own = fns.momentsOf("christianity", "2026-10-25", p, { times: { vespers: "17:30", compline: "21:45" } });
    assert.equal(new Date(own.vespers).toISOString(), "2026-10-25T16:30:00.000Z", "winter time from 25 October");
    assert.equal(new Date(own.compline).toISOString(), "2026-10-25T20:45:00.000Z");
    process.env.TZ = "America/New_York";
    assert.equal(new Date(fns.momentsOf("christianity", "2026-03-08", P(40.71, -74.01), {}).angelus_morning).toISOString(), "2026-03-08T10:00:00.000Z");
    assert.equal(new Date(fns.momentsOf("christianity", "2026-11-01", P(40.71, -74.01), {}).angelus_morning).toISOString(), "2026-11-01T11:00:00.000Z");
  } finally { process.env.TZ = was; }
});

test("DST: the plan in New York's own time zone keeps local dates and times across 8 March", () => {
  const was = process.env.TZ;
  try {
    process.env.TZ = "America/New_York";
    const list = fns.plan(P(40.71, -74.01), { tr: "islam", on: {}, adj: {}, times: {}, ramadan: false }, "2026-03-07", 3);
    const fajr = JSON.parse(JSON.stringify(list.filter((m) => m.id === "fajr").map((m) => [m.date, new Date(m.t).getHours(), fns.dateOf(m.t)])));
    assert.deepEqual(fajr, [["2026-03-07", 5, "2026-03-07"], ["2026-03-08", 6, "2026-03-08"], ["2026-03-09", 6, "2026-03-09"]]);
  } finally { process.env.TZ = was; }
});

// ---------------- Conditions (pure) ----------------

test("windows: the value now and when it changes; merged when they touch", () => {
  assert.deepEqual({ ...fns.windowFact([[10, 20], [30, 40]], 5) }, { value: false, until: 10 });
  assert.deepEqual({ ...fns.windowFact([[10, 20], [30, 40]], 15) }, { value: true, until: 20 });
  assert.deepEqual({ ...fns.windowFact([[10, 20], [18, 40]], 15) }, { value: true, until: 40 });
  assert.equal(fns.windowFact([[10, 20]], 25), null);
});

// ---------------- The plugin with the app's API ----------------

const at = (s) => Date.parse(s + ":00Z");
// Mecca (rounded 21.40, 39.85), UTC clock in these tests: 15 April 2026 Dhuhr 09:21, Asr 12:52, Maghrib 15:45, Isha 17:15 UTC.
function day(h) { return fns.plan({ lat: 21.4, lon: 39.85 }, { tr: "islam", on: {}, adj: {}, times: {} }, "2026-04-15", 1).filter((m) => m.date === "2026-04-15"); }
const MOMENT = Object.fromEntries(day().map((m) => [m.id, m.t]));

test("delivery: the first run only takes note, then a message at the minute with the next one; each once", () => {
  const h = plugin({ now: MOMENT.asr - 30 * MIN });
  h.tick();
  assert.equal(h.sent.length, 0, "Dhuhr before the first run is not sent late");
  h.tick(MOMENT.asr);
  assert.equal(h.sent.length, 1);
  const s = h.sent[0];
  assert.equal(s.title, "Asr " + hm(MOMENT.asr, "UTC"));
  assert.equal(s.message, "Next: Maghrib " + hm(MOMENT.maghrib, "UTC"));
  assert.equal(s.source, "at_time");
  assert.equal(s.deadline, MOMENT.asr + 20 * MIN);
  assert.match(s.key, /^at:2026-04-15:asr$/);
  h.tick(MOMENT.asr + 5 * MIN);
  assert.equal(h.sent.length, 1, "not twice");
});

test("delivery: up to 20 min late still sent, later skipped with a log line", () => {
  const h = plugin({ now: MOMENT.dhuhr - 60 * MIN });
  h.tick();
  h.tick(MOMENT.dhuhr + 14 * MIN);
  assert.equal(h.sent.length, 1);
  assert.ok(h.logs.some((l) => /dhuhr sent, 14 min late/.test(l)));
  h.tick(MOMENT.asr + 21 * MIN);
  assert.ok(h.logs.some((l) => /asr .*missed, 21 min late/.test(l)), "Asr missed between runs");
  h.tick(MOMENT.maghrib + 25 * MIN);
  assert.ok(h.logs.some((l) => /maghrib .*missed, 25 min late/.test(l)));
  assert.equal(h.sent.length, 1);
});

test("delivery: a moment switched off on the page is not sent; the switch is kept", () => {
  const h = plugin({ now: MOMENT.asr - 30 * MIN });
  h.tick();
  h.handlers["ui:toggle"]({ id: "on.asr", value: false });
  assert.deepEqual(h.store.on, { asr: false });
  h.tick(MOMENT.asr);
  assert.equal(h.sent.length, 0);
  h.handlers["ui:toggle"]({ id: "on.sunrise", value: true });
  assert.equal(h.store.on.sunrise, true);
});

test("delivery: reminder before (setting) with its own source, and at the time", () => {
  const h = plugin({ now: MOMENT.asr - 60 * MIN, settings: { reminder: "10 min" } });
  h.tick();
  h.tick(MOMENT.asr - 10 * MIN);
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].source, "before");
  assert.equal(h.sent[0].message, "In 10 min");
  assert.equal(h.sent[0].deadline, MOMENT.asr);
  h.tick(MOMENT.asr);
  assert.equal(h.sent.length, 2);
  assert.equal(h.sent[1].source, "at_time");
});

test("delivery: an after() to the minute when a moment is within 15 min, its run sends on time", () => {
  const h = plugin({ now: MOMENT.asr - 12 * MIN - 20000 });
  h.tick();
  assert.equal(h.delays.length, 1);
  assert.ok(Math.abs(h.delays[0].ms - (7 * MIN + 20500)) < 1000, "to the next change: Next prayer within 5 min");
  while (h.delays.length && h.now < MOMENT.asr) h.fire();
  assert.equal(h.sent.length, 1);
  assert.ok(h.now - MOMENT.asr < MIN && h.now >= MOMENT.asr);
  h.tick(MOMENT.asr + 15 * MIN);
  assert.ok(h.delays.length <= 3);
});

test("delivery: moments at the same minute are one message (Maariv and Havdalah on Saturday)", () => {
  const sat = fns.plan({ lat: 21.4, lon: 39.85 }, { tr: "judaism", on: {}, adj: {}, times: {} }, "2026-04-18", 1);
  const t = sat.find((m) => m.id === "havdalah").t;
  const h = plugin({ now: t - 30 * MIN, settings: { tradition: "o_judaism" } });
  h.tick();
  h.tick(t);
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].title, "Maariv, Havdalah " + hm(t, "UTC"));
});

test("night: a moment in the watch's night window is not sent unless Also during your night; Fajr in the default night", () => {
  const ws = { night_start: "15:00", night_end: "04:00" };
  const h = plugin({ now: MOMENT.maghrib - 30 * MIN, watchSettings: ws });
  h.tick();
  h.tick(MOMENT.maghrib);
  assert.equal(h.sent.length, 0);
  assert.ok(h.logs.some((l) => /maghrib: in your night, not sent/.test(l)));
  const k = plugin({ now: MOMENT.maghrib - 30 * MIN, watchSettings: ws, settings: { night_too: true } });
  k.tick();
  k.tick(MOMENT.maghrib);
  assert.equal(k.sent.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(fns.nightSpans({}))), [[1320, 570]], "22:00 to 09:30 when the watch said nothing");
  assert.ok(fns.inNight(Date.parse("2026-04-15T01:30:00Z"), fns.nightSpans({})));
  assert.ok(!fns.inNight(Date.parse("2026-04-15T12:00:00Z"), fns.nightSpans({})));
  assert.ok(fns.inNight(Date.parse("2026-04-15T23:00:00Z"), fns.nightSpans({ bedtime: "22:45", wake_time: "07:00", night_start: "23:30", night_end: "07:00" })));
});

test("conditions: Prayer time now for its length, Next prayer within 5, 15, 30 min, with how long each holds", () => {
  const h = plugin({ now: MOMENT.asr - 10 * MIN, settings: { now_minutes: "30 min" } });
  h.tick();
  assert.deepEqual(h.conditions.prayer_now, { value: false, validMinutes: 10 });
  assert.deepEqual(h.conditions.next_within_15, { value: true, validMinutes: 10 });
  assert.deepEqual(h.conditions.next_within_5, { value: false, validMinutes: 5 });
  assert.equal(h.conditions.next_within_30.value, true);
  h.condSets.length = 0;
  h.tick(MOMENT.asr - 9 * MIN);
  assert.equal(h.condSets.length, 0, "nothing changed: nothing set");
  h.tick(MOMENT.asr + MIN);
  assert.deepEqual(h.conditions.prayer_now, { value: true, validMinutes: 29 });
  assert.equal(h.conditions.next_within_15.value, false);
  h.tick(MOMENT.asr + 31 * MIN);
  assert.equal(h.conditions.prayer_now.value, false);
});

test("conditions: Sunrise and Imsak are no prayers; unknown without a location", () => {
  const h = plugin({ now: MOMENT.sunrise + MIN, store: { on: { sunrise: true } } });
  h.tick();
  assert.equal(h.conditions.prayer_now.value, false);
  const k = plugin({ location: null });
  k.tick();
  assert.equal(k.conditions.prayer_now.value, null);
  assert.equal(k.conditions.next_within_30.value, null);
  assert.equal(k.blocks()[0].tone, "warn");
  assert.equal(k.sent.length, 0);
});

test("location: rounded to 0.05 degree, kept for later, never logged", () => {
  const h = plugin({ location: { latitude: 21.4225, longitude: 39.8262 } });
  h.tick();
  assert.deepEqual(h.store.place, { lat: 21.4, lon: 39.85 });
  h.location = null;
  h.tick(h.now + 15 * MIN);
  assert.ok(h.blocks().some((b) => b.type === "list"), "the kept place still gives times");
  assert.ok(!h.logs.some((l) => /21\.4|39\.8/.test(l)));
});

test("page: the next moment, today's list, the method, switches per moment, own times and minutes per prayer", () => {
  const h = plugin({ now: MOMENT.asr - 30 * MIN });
  h.tick();
  const b = h.blocks();
  assert.deepEqual(JSON.parse(JSON.stringify(b.slice(0, 3).map((x) => x.type))), ["value", "list", "note"], "the Today card: next, today, method");
  assert.equal(b[0].label, "Next: Asr");
  assert.equal(b[0].sub, "In 30 min");
  assert.equal(b[1].items.length, 6);
  assert.equal(b[1].items.find((i) => i.title === "Sunrise").sub, "Not on the watch");
  assert.match(b[2].text, /Umm al-Qura \(Mecca\), Asr Shafi'i/);
  assert.equal(b.filter((x) => x.type === "toggle").length, 7);
  assert.equal(b.filter((x) => x.type === "input").length, 6);
  const ids = b.filter((x) => x.id).map((x) => x.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(h.shown[0].today, true);
  h.handlers["ui:input"]({ id: "adj.asr", value: 7 });
  assert.deepEqual(h.store.adj, { asr: 7 });
  assert.equal(h.blocks()[0].sub, "In 37 min");
  h.handlers["ui:input"]({ id: "adj.asr", value: 99 });
  assert.equal(h.store.adj.asr, 30, "kept within -30 to 30");
  const c = plugin({ now: Date.parse("2026-04-15T05:00:00Z"), settings: { tradition: "o_christianity" } });
  c.tick();
  assert.equal(c.blocks().filter((x) => x.kind === "time").length, 9);
  c.handlers["ui:input"]({ id: "time.compline", value: "21:45" });
  assert.deepEqual(c.store.times, { compline: "21:45" });
  c.handlers["ui:input"]({ id: "time.lauds", value: "nonsense" });
  assert.deepEqual(c.store.times, { compline: "21:45" });
});

test("page in Dutch and every tradition shows without a missing text", () => {
  for (const tr of ["islam", "judaism", "christianity", "sikhism", "bahai", "hinduism", "zoroastrianism"]) {
    for (const dutch of [false, true]) {
      const h = plugin({ dutch, settings: { tradition: "o_" + tr } });
      h.tick();
      const text = JSON.stringify(h.blocks());
      assert.ok(!/"(m|ui|c|a|in|next)_[a-z_]+"/.test(text), tr + (dutch ? " nl" : " en") + ": " + text.slice(0, 200));
      for (const blk of h.blocks()) for (const k of ["label", "text", "title"]) if (k in blk) assert.ok(String(blk[k]).length > 0);
    }
  }
  const nl = plugin({ dutch: true, now: MOMENT.asr - 30 * MIN });
  nl.tick();
  assert.equal(nl.blocks()[0].label, "Volgende: Asr");
});

test("texts: EN and NL have the same keys, no em dash, none of the words the app keeps to itself", () => {
  assert.deepEqual(Object.keys(EN).sort(), Object.keys(NL).sort());
  for (const [k, v] of Object.entries({ ...EN, ...Object.fromEntries(Object.entries(NL).map(([a, b]) => ["nl." + a, b])) })) {
    assert.ok(!/\u2014/.test(v), k);
    assert.ok(!/provider|source|fact|automation|bron|feit|automatisering/i.test(v), k + ": " + v);
  }
  assert.match(MANIFEST, /^beta: true$/m);
  assert.match(MANIFEST, /^version: 0\.1\.0$/m);
});

test("a run with the full plan stays well under the app's 200 ms", () => {
  const h = plugin({ settings: { reminder: "5 min" } });
  h.tick();
  const start = performance.now();
  for (let i = 0; i < 20; i++) h.tick(h.now + 15 * MIN);
  assert.ok((performance.now() - start) / 20 < 20, "under 20 ms a run in node");
});

test("conditions: after a restart all are set again, the app forgot them while the plugin was off", () => {
  const h = plugin({ now: MOMENT.asr - 10 * MIN });
  h.tick();
  const k = plugin({ now: MOMENT.asr - 9 * MIN, store: h.store });
  k.tick();
  assert.equal(k.condSets.length, 4);
});

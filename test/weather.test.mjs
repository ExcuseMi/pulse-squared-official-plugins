// node --test test/*.test.mjs  (runs weather/index.js in a vm with stubs of the app's plugin API)
// The "parity" tests take the inputs and expected values of the app's own weather tests (WeatherFactsTest,
// WeatherFactSetTest, RainAheadTest, DayNotesTest, OpenMeteoWeatherTest, RainCheckTest, WeatherLoaderTest) on the same
// hand-made Open-Meteo answers (test/fixtures, a made-up place at UTC+2, 14 and 15 April 2026).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const dir = new URL("../weather/", import.meta.url);
const code = fs.readFileSync(new URL("index.js", dir), "utf8");
const MANIFEST = fs.readFileSync(new URL("manifest.yaml", dir), "utf8");
const FORECAST = fs.readFileSync(new URL("fixtures/forecast.json", import.meta.url), "utf8");
const AIR = fs.readFileSync(new URL("fixtures/air.json", import.meta.url), "utf8");

// The strings of manifest.yaml (the "  <tag>:" block, "    key: \"value\"" lines).
function strings(tag) {
  const out = {};
  let inside = false;
  for (const line of fs.readFileSync(new URL("manifest.yaml", dir), "utf8").split("\n")) {
    if (line === "  " + tag + ":") { inside = true; continue; }
    if (inside && !/^    \S/.test(line)) break;
    if (inside) { const m = /^    ([\w.]+): (".*")$/.exec(line); if (m) out[m[1]] = JSON.parse(m[2]); }
  }
  return out;
}
const EN = strings("en");
const NL = strings("nl");

const START_SEC = 1776117600; // 2026-04-14 00:00 local (UTC+2)
const OFF = 7200;
function at(hour, minute = 0, day = 0) { return (START_SEC + day * 86400 + hour * 3600 + minute * 60) * 1000; }
function hour(h, day = 0) { return START_SEC + day * 86400 + h * 3600; }
const HERE = { latitude: 45.01, longitude: 10.02 }; // rounds to 45, 10
const FAR = { latitude: 45.1, longitude: 10.0 }; // about 11 km north

// 24 h clock at UTC+2, or 12 h ("2:00 PM").
function clock(ms, h12) {
  const d = new Date(ms + OFF * 1000);
  const h = d.getUTCHours(), m = String(d.getUTCMinutes()).padStart(2, "0");
  return h12 ? ((h % 12) || 12) + ":" + m + (h < 12 ? " AM" : " PM") : String(h).padStart(2, "0") + ":" + m;
}

const store = (o) => ({
  get: (k) => (k in o ? JSON.parse(JSON.stringify(o[k])) : undefined),
  set: (k, v) => { o[k] = JSON.parse(JSON.stringify(v)); },
  remove: (k) => { delete o[k]; }, keys: () => Object.keys(o),
});

function plugin(opts = {}) {
  const lang = opts.dutch ? NL : EN;
  const h = {
    now: opts.now ?? at(9), store: opts.store ?? {}, shared: opts.shared ?? {}, timers: [], handlers: {}, sent: [], logs: [], requests: [],
    conditions: {}, condSets: [], delays: [], fired: [], shown: [], location: opts.location === undefined ? HERE : opts.location,
    route: opts.route ?? ((url) => ok(url.includes("air-quality") ? AIR : FORECAST)), off: opts.off ?? {},
  };
  class FakeDate extends Date {
    constructor(...a) { if (a.length) super(...a); else super(h.now); }
    static now() { return h.now; }
  }
  const ctx = {
    Date: FakeDate,
    settings: { morning: "08:00", say_dry: false, how_early: "60 min", ...(opts.settings || {}) },
    // As JsStorage: the instance's own store and storage.shared, one of all instances (pass the same opts.shared).
    storage: { ...store(h.store), shared: store(h.shared) },
    plugin: Object.freeze({ id: "js:weather", version: /^version: (.+)$/m.exec(MANIFEST)[1], watch: opts.watch ?? null }),
    t: (k, args) => String(lang[k] ?? k).replace(/\{(\w+)\}/g, (_, a) => String(args?.[a])),
    format: { time: (ms) => clock(ms, opts.h12), temperature: (c, d) => c.toFixed(d ?? 1) + " °C" },
    log: (s) => h.logs.push(s),
    context: () => ({ watches: [{ id: "w1", name: "Watch", model: "DW-H5600", connected: true, values: h.location ? { "phone.location": h.location } : {} }] }),
    watch: { notify: (title, message, o) => h.sent.push({ title, message, ...o }) },
    sources: { setup: (s) => ({ on: !h.off[s], remindOn: "watch", wait: 0, fields: {}, isDefault: false }) },
    conditions: { set: (id, v, o) => { h.conditions[id] = { value: v, ...(o || {}) }; h.condSets.push(id); } },
    triggers: { fire: (id, f) => h.fired.push({ id, f }) },
    ui: { show: (b) => h.shown.push(b) },
    every: (m, fn) => h.timers.push({ m, fn }),
    after: (ms, fn) => { if (h.delays.length >= 4) throw new Error("more than 4 delays waiting"); h.delays.push({ ms, fn }); },
    on: (k, fn) => { h.handlers[k] = fn; },
    fetch: async (url, init) => {
      h.requests.push(url);
      const r = await h.route(url, init);
      return r;
    },
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  h.ctx = ctx;
  // Waits for the run, then runs the delays it left (after()), each as a call of its own.
  h.settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    while (h.delays.length) h.delays.shift().fn();
  };
  h.tick = async () => { h.timers[0].fn(); await h.settle(); };
  h.event = async (kind, e = {}) => { h.handlers[kind](e); await h.settle(); };
  h.later = (min) => { h.now += min * 60000; };
  return h;
}

function ok(body, status = 200, headers = {}) {
  return { status, ok: status >= 200 && status < 300, headers, text: async () => body, json: async () => JSON.parse(body) };
}

// The fixtures as the plugin keeps them, fetched at fetchedAt.
function weather(fetchedAt = at(9), h = plugin()) {
  const f = h.ctx.parseForecast(FORECAST);
  return { lat: 45, lon: 10, at: fetchedAt, off: f.off, hours: f.hours, quarters: f.quarters, air: h.ctx.parseAir(AIR) };
}
const fact = (value, until) => ({ value, until });
const emptyState = () => ({ announced: [], left: null, pollenDay: null, airDay: null });

// ---------------- Parity: parsing and requests (OpenMeteoWeatherTest) ----------------

test("parity: parses the forecast with its quarters", () => {
  const { ctx } = plugin();
  const f = ctx.parseForecast(FORECAST);
  assert.equal(f.off, 7200);
  assert.equal(f.hours.length, 48);
  assert.deepEqual({ ...f.hours[15] }, { t: hour(15), mm: 1.6, p: 85, temp: 12.5, gust: 56.2, snow: 0 });
  assert.equal(f.quarters.length, 24);
  assert.equal(f.quarters[0].t, hour(9));
  assert.deepEqual({ ...f.quarters[19] }, { t: hour(13) + 45 * 60, mm: 0.2 });
});

test("parity: parses air quality and pollen with nulls", () => {
  const air = plugin().ctx.parseAir(AIR);
  assert.equal(air.length, 48);
  assert.equal(air[14].aqi, 40);
  assert.equal(air[14].pollen.birch, 142);
  assert.equal(air[14].pollen.olive, null);
  assert.equal(air[14].pollen.ragweed, 0);
});

test("parity: a forecast without quarters has none; an error or other shape is no answer", () => {
  const { ctx } = plugin();
  const f = ctx.parseForecast('{"utc_offset_seconds":0,"hourly":{"time":[1776117600],"precipitation":[null],"temperature_2m":[4.1]}}');
  assert.equal(f.quarters.length, 0);
  assert.equal(f.hours[0].mm, null);
  assert.equal(f.hours[0].gust, null);
  assert.equal(f.hours[0].temp, 4.1);
  assert.equal(ctx.parseForecast('{"error":true,"reason":"Latitude must be in range of -90 to 90."}'), null);
  assert.equal(ctx.parseForecast("<html>"), null);
  assert.equal(ctx.parseForecast("{}"), null);
  assert.equal(ctx.parseAir('{"hourly":{}}'), null);
});

test("parity: requests are compact, coarse and only to Open-Meteo", () => {
  const { ctx } = plugin();
  assert.equal(ctx.round(5.06), 5.05);
  assert.equal(ctx.round(52.126), 52.15);
  assert.equal(ctx.round(-3.7034), -3.7);
  const p = { lat: 45, lon: 10.05 };
  const f = ctx.forecastUrl(p);
  assert.ok(f.startsWith("https://api.open-meteo.com/v1/forecast?latitude=45&longitude=10.05&"));
  assert.ok(f.includes("minutely_15=precipitation&forecast_minutely_15=24") && f.includes("forecast_hours=30") && !f.includes("forecast_days") && f.includes("timeformat=unixtime"));
  const a = ctx.airUrl(p);
  assert.ok(a.startsWith("https://air-quality-api.open-meteo.com/v1/air-quality?latitude=45&longitude=10.05&"));
  assert.ok(a.includes("european_aqi,alder_pollen,birch_pollen,grass_pollen,mugwort_pollen,olive_pollen,ragweed_pollen") && a.includes("forecast_hours=24"));
  const r = ctx.rainUrl(p);
  assert.ok(r.includes("minutely_15=precipitation&forecast_minutely_15=8") && !r.includes("hourly"));
  const manifest = fs.readFileSync(new URL("manifest.yaml", dir), "utf8");
  assert.match(manifest, /fetch: \[api\.open-meteo\.com, air-quality-api\.open-meteo\.com\]/);
  for (const host of code.match(/https:\/\/[^/"]+/g)) assert.ok(["https://api.open-meteo.com", "https://air-quality-api.open-meteo.com"].includes(host), host);
});

// ---------------- Parity: facts (WeatherFactsTest, WeatherFactSetTest) ----------------

test("parity: rain from quarters holds for the quarter", () => {
  const { ctx } = plugin();
  assert.deepEqual({ ...ctx.rainWithin(weather(at(9)), at(9, 20), 30) }, fact(false, at(9, 30)));
  const late = weather(at(12));
  assert.deepEqual({ ...ctx.rainWithin(late, at(13, 20), 30) }, fact(true, at(13, 30)));
  assert.equal(ctx.rainWithin(late, at(13, 0), 30).value, false);
  assert.equal(ctx.rainWithin(late, at(12, 50), 60).value, true);
  assert.equal(ctx.rainWithin(late, at(12, 50), 60, 0.2, 60, 0.25).value, false);
});

test("parity: rain from hours when quarters do not cover; thresholds in mm and chance", () => {
  const { ctx } = plugin();
  assert.deepEqual({ ...ctx.rainWithin(weather(at(14)), at(14, 50), 30) }, fact(true, at(15)));
  const hourly = { ...weather(at(9)), quarters: [] };
  assert.deepEqual({ ...ctx.rainWithin(hourly, at(9, 10), 30) }, fact(false, at(10)));
  const evening = { ...weather(at(18)), quarters: [] };
  assert.equal(ctx.rainWithin(evening, at(19, 10), 30).value, true);
  assert.equal(ctx.rainWithin(evening, at(19, 10), 30, 0.2, 70).value, false);
  assert.equal(ctx.rainWithin(evening, at(19, 10), 30, 0.1, 70).value, true);
});

test("parity: colder than, windy, air quality bands, pollen", () => {
  const { ctx } = plugin();
  const w = weather(at(9));
  assert.deepEqual({ ...ctx.colderThan(w, at(9, 20), 10) }, fact(true, at(10)));
  assert.equal(ctx.colderThan(w, at(9, 20), 9).value, false);
  const late = weather(at(14));
  assert.equal(ctx.windy(late, at(15, 20)).value, true);
  assert.equal(ctx.windy(late, at(14, 20)).value, false);
  assert.equal(ctx.windy(late, at(14, 20), 44).value, true);
  assert.deepEqual({ ...ctx.airQuality(w, at(9, 20)) }, fact(1, at(10))); // fair, AQI 33
  assert.deepEqual([20, 20.5, 60, 61, 80.5, 140].map(ctx.aqiBand), [0, 1, 2, 3, 4, 4]);
  const noon = weather(at(12));
  assert.equal(ctx.pollenHigh(noon, at(13, 20), null).value, true);
  assert.equal(ctx.pollenHigh(noon, at(13, 20), "birch").value, true);
  assert.equal(ctx.pollenHigh(noon, at(13, 20), "grass").value, false);
  assert.equal(ctx.pollenHigh(noon, at(13, 20), "olive"), null);
  assert.equal(ctx.pollenHigh(w, at(9, 20), null).value, false);
  assert.equal(ctx.pollenHighValue("birch", 79.9), false);
  assert.equal(ctx.pollenHighValue("birch", 80), true);
  assert.equal(ctx.pollenHighValue("grass", 50), true);
  assert.equal(ctx.pollenHighValue("ragweed", 20), true);
  assert.equal(ctx.pollenHighValue("mugwort", 29), false);
});

test("parity: stale or uncovered is unknown; validity never passes the maximum age", () => {
  const { ctx } = plugin();
  const w = weather(at(9));
  assert.equal(ctx.colderThan(w, at(12), 10), null);
  assert.equal(ctx.windy(w, at(8, 59) - 4 * 3600000), null);
  const endless = { ...w, at: at(23, 0, 1) };
  assert.equal(ctx.colderThan(endless, at(0, 30, 2), 10), null);
  assert.equal(ctx.rainWithin(endless, at(23, 30, 1), 60), null);
  assert.equal(ctx.colderThan(weather(at(9, 30)), at(12, 10), 10).until, at(12, 30));
});

test("parity: the fact set from the fixtures, in the app's order; nothing known is all unknown", () => {
  const { ctx } = plugin();
  const f = ctx.factSet(weather(at(12)), at(13, 20));
  assert.equal(f.rain_within_15.value, false);
  assert.equal(f.rain_within_30.value, true);
  assert.equal(f.rain_within_60.value, true);
  assert.equal(f.rain_within_30.until, at(13, 30));
  assert.equal(f.pollen_high.value, true);
  assert.equal(f.pollen_high_birch.value, true);
  assert.equal(f.pollen_high_grass.value, false);
  assert.equal(f.pollen_high_olive, null);
  assert.equal(f.air_poor.value, false);
  assert.deepEqual(Object.keys(f), ["rain_within_15", "rain_within_30", "rain_within_60", "colder_than_0", "colder_than_5", "colder_than_10",
    "windy", "air_poor", "pollen_high", "pollen_high_alder", "pollen_high_birch", "pollen_high_grass", "pollen_high_mugwort", "pollen_high_olive", "pollen_high_ragweed"]);
  const morning = ctx.factSet(weather(at(9)), at(9, 20));
  assert.deepEqual([morning.colder_than_0.value, morning.colder_than_5.value, morning.colder_than_10.value], [false, false, true]);
  assert.equal(morning.colder_than_10.until, at(10));
  assert.equal(ctx.factSet(weather(at(14)), at(15, 20)).windy.value, true);
  assert.ok(Object.values(ctx.factSet(null, at(9))).every((v) => v === null));
  assert.ok(Object.values(ctx.factSet(weather(at(9)), at(12, 30))).every((v) => v === null));
  const manifest = fs.readFileSync(new URL("manifest.yaml", dir), "utf8");
  for (const id of Object.keys(f)) assert.match(manifest, new RegExp("- id: " + id + "\\n"));
});

test("parity: hourly and morning schedule", () => {
  const { ctx } = plugin();
  assert.ok(ctx.hourlyDue(null, at(9)));
  assert.ok(!ctx.hourlyDue(at(9), at(9, 45)));
  assert.ok(ctx.hourlyDue(at(9), at(9, 55)));
  const run = { morningDay: null };
  assert.ok(!ctx.morningDue(480, run, at(7, 50), OFF));
  assert.ok(ctx.morningDue(480, run, at(8, 5), OFF));
  assert.ok(!ctx.morningDue(480, { morningDay: "2026-04-14" }, at(8, 5), OFF));
  assert.ok(!ctx.morningDue(480, run, at(11, 5), OFF));
  assert.equal(ctx.minutesOf("06:30"), 390);
  assert.equal(ctx.minutesOf("nonsense"), 480);
});

// ---------------- Parity: the rain check (RainCheckTest) ----------------

test("parity: rain check cadence aligned to the quarter; facts held until the next check plus 20 min", () => {
  const { ctx } = plugin();
  assert.ok(ctx.due(null, at(10)));
  assert.ok(ctx.due(at(9, 59), at(10, 1)));
  assert.ok(!ctx.due(at(10) + 30000, at(10, 14)));
  assert.equal(ctx.validUntil(at(10) + 30000), at(10, 35));
  const held = ctx.hold({ rain_within_15: fact(false, at(10, 15)), colder_than_0: fact(false, at(11)), rain_within_30: null }, at(10, 35));
  assert.deepEqual({ ...held.rain_within_15 }, fact(false, at(10, 35)));
  assert.deepEqual({ ...held.colder_than_0 }, fact(false, at(11)));
  assert.equal(held.rain_within_30, null);
  // Newer steps of the same place replace the forecast's.
  const w = weather(at(9));
  const rain = { lat: 45, lon: 10, at: at(10), quarters: [{ t: hour(10), mm: 0 }, { t: hour(10) + 900, mm: 0.4 }] };
  const merged = ctx.merge(w, rain);
  assert.equal(merged.quarters.find((q) => q.t === hour(10) + 900).mm, 0.4);
  assert.equal(merged.quarters.length, w.quarters.length);
  assert.equal(ctx.merge(w, { ...rain, lat: 46 }), w);
});

// ---------------- Parity: rain ahead (RainAheadTest) ----------------

test("parity: morning tells the first spell with its end and marks nothing", () => {
  const { ctx } = plugin();
  const w = weather();
  const s = ctx.morning(w, at(8), emptyState(), false, OFF);
  assert.equal(s.messages.length, 1);
  const m = s.messages[0];
  assert.equal(m.text, "Rain 14:00 to 17:00");
  assert.equal(m.title, "Weather");
  assert.equal(m.key, "rain_ahead:morning:2026-04-14");
  assert.equal(m.deadline, at(14));
  assert.equal(m.reason, "morning check");
  assert.deepEqual(s.state, emptyState());
  assert.equal(ctx.morning(w, at(14, 30), emptyState(), false, OFF).messages[0].text, "Rain now to 17:00");
  assert.equal(ctx.morning(w, at(20, 30), emptyState(), false, OFF).messages.length, 0);
  const dry = ctx.morning(w, at(20, 30), emptyState(), true, OFF).messages[0];
  assert.equal(dry.text, "Dry all day");
  assert.equal(dry.deadline, at(22));
});

test("rain soon: once per spell, within How early, only in the day and while dry", () => {
  const { ctx } = plugin();
  const w = weather(at(13, 10)); // 15-minute steps to 15:00, the first wet one 13:45; the hours wet from 14:00
  assert.match(ctx.soonStep(w, at(13, 20), emptyState(), OFF, 15).note, /dry for the next 15 min/);
  const first = ctx.soonStep(w, at(13, 35), emptyState(), OFF, 15);
  assert.equal(first.messages[0].text, "Rain in 10 min");
  assert.equal(first.messages[0].key, "rain_ahead:spell:" + hour(13));
  assert.equal(first.messages[0].deadline, at(13, 45));
  assert.equal(first.messages[0].reason, "rain within 15 min");
  assert.deepEqual([...first.state.announced], [hour(13), hour(14), hour(15), hour(16)]);
  assert.match(ctx.soonStep(w, at(13, 40), first.state, OFF, 15).note, /already told/);
  assert.equal(ctx.soonStep(w, at(13, 20), emptyState(), OFF, 30).messages[0].text, "Rain in 25 min");
  assert.equal(ctx.soonStep(w, at(13, 20), emptyState(), OFF, 60).messages[0].reason, "rain within 60 min");
  assert.match(ctx.soonStep(w, at(14, 10), emptyState(), OFF, 15).note, /wet now/);
  assert.match(ctx.soonStep(weather(at(9)), at(13, 20), emptyState(), OFF, 60).note, /no fresh forecast/);
  // Without the 15-minute steps: the hours.
  const hourly = (fetched) => ({ ...weather(fetched), quarters: [] });
  const byHour = ctx.soonStep(hourly(at(13)), at(13, 20), emptyState(), OFF, 60);
  assert.equal(byHour.messages[0].text, "Rain in 40 min");
  assert.equal(byHour.messages[0].key, "rain_ahead:spell:" + hour(14));
  assert.deepEqual([...byHour.state.announced], [hour(14), hour(15), hour(16)]);
  assert.match(ctx.soonStep(hourly(at(13)), at(13, 20), emptyState(), OFF, 15).note, /dry for the next 15 min/);
  assert.equal(ctx.soonStep(hourly(at(18)), at(18, 10), byHour.state, OFF, 60).messages[0].text, "Rain in 50 min");
  assert.equal(ctx.soonStep(hourly(at(13)), at(13, 59) + 30000, emptyState(), OFF, 15).messages[0].text, "Rain in 1 min");
  for (const t of [at(7, 30), at(22, 10)]) assert.match(ctx.soonStep(hourly(t), t, emptyState(), OFF, 60).note, /outside/);
  const old = { ...emptyState(), announced: [hour(14) - 86400, hour(23) - 86400] };
  assert.deepEqual([...ctx.soonStep(hourly(at(13)), at(13, 20), old, OFF, 60).state.announced], [hour(14), hour(15), hour(16)]);
});

test("parity: leaving tells the first untold spell and waits half an hour", () => {
  const { ctx } = plugin();
  const w = weather();
  const first = ctx.leavingStep(w, at(12), emptyState(), "left home", "left home", OFF);
  assert.equal(first.messages[0].text, "Rain from 14:00");
  assert.equal(first.messages[0].reason, "left home");
  assert.equal(first.state.left, at(12));
  const soon = ctx.leavingStep(w, at(12, 10), first.state, "left an area", "left an area", OFF);
  assert.equal(soon.messages.length, 0);
  assert.deepEqual(soon.state, first.state);
  assert.equal(ctx.leavingStep(w, at(12, 40), first.state, "x", "x", OFF).messages[0].text, "Rain from 19:00");
  const nudged = ctx.soonStep(weather(at(13, 10)), at(13, 35), emptyState(), OFF, 15).state;
  const left = ctx.leavingStep(w, at(15, 10), nudged, "x", "x", OFF).messages[0];
  assert.equal(left.text, "Rain from 19:00");
  assert.equal(left.key, "rain_ahead:spell:" + hour(19));
  assert.equal(ctx.leavingStep(w, at(15, 10), emptyState(), "x", "x", OFF).messages[0].text, "Rain now");
  const none = ctx.leavingStep(null, at(12), emptyState(), "x", "x", OFF);
  assert.equal(none.messages.length, 0);
  assert.equal(none.state.left, null);
  const nothing = ctx.leavingStep(w, at(9, 30, 1), emptyState(), "x", "x", OFF);
  assert.equal(nothing.messages.length, 0);
  assert.equal(nothing.state.left, at(9, 30, 1));
  assert.equal(ctx.leavingStep(w, at(20, 30), emptyState(), "x", "x", OFF).messages[0].text, "Rain from 06:00");
});

test("parity: snow, Dutch and the 12 hour clock", () => {
  const { ctx } = plugin();
  const w = weather();
  const snowy = { ...w, hours: w.hours.map((x) => (x.t === hour(14) ? { ...x, snow: 0.4 } : x)) };
  assert.equal(ctx.morning(snowy, at(8), emptyState(), false, OFF).messages[0].text, "Snow 14:00 to 17:00");
  const snowyHours = { ...snowy, at: at(13), quarters: [] };
  assert.equal(ctx.soonStep(snowyHours, at(13, 20), emptyState(), OFF, 60).messages[0].text, "Snow in 40 min");
  const nl = plugin({ dutch: true }).ctx;
  assert.equal(nl.morning(w, at(8), emptyState(), false, OFF).messages[0].text, "Regen 14:00 tot 17:00");
  assert.equal(nl.morning(w, at(8), emptyState(), false, OFF).messages[0].title, "Weer");
  assert.equal(nl.soonStep({ ...w, at: at(13), quarters: [] }, at(13, 20), emptyState(), OFF, 60).messages[0].text, "Regen over 40 min");
  const us = plugin({ h12: true }).ctx;
  assert.equal(us.leavingStep(w, at(12), emptyState(), "x", "x", OFF).messages[0].text, "Rain from 2:00 PM");
});

// ---------------- Parity: pollen and air quality (DayNotesTest) ----------------

test("parity: high birch pollen once per day, only the rest of the day", () => {
  const { ctx } = plugin();
  const w = weather();
  const s = ctx.pollenStep(w, at(9, 20), emptyState(), OFF);
  const m = s.messages[0];
  assert.equal(m.text, "High birch pollen today");
  assert.equal(m.title, "Pollen");
  assert.equal(m.key, "pollen:2026-04-14");
  assert.equal(m.deadline, at(22));
  assert.equal(s.state.pollenDay, "2026-04-14");
  assert.match(s.note, /birch 142/);
  assert.equal(ctx.pollenStep(w, at(11), s.state, OFF).messages.length, 0);
  assert.equal(ctx.pollenStep(w, at(9, 20, 1), s.state, OFF).messages[0].key, "pollen:2026-04-15");
  for (const t of [at(6, 30), at(20, 10), at(22, 10)]) assert.equal(ctx.pollenStep(w, t, emptyState(), OFF).messages.length, 0);
  const noAir = ctx.pollenStep({ ...w, air: [] }, at(9), emptyState(), OFF);
  assert.equal(noAir.messages.length, 0);
  assert.deepEqual(noAir.state, emptyState());
});

test("parity: several pollen types in one message, EN and NL", () => {
  const w = weather();
  const grassy = { ...w, air: w.air.map((a) => ({ ...a, pollen: { ...a.pollen, grass: 62 } })) };
  assert.equal(plugin().ctx.pollenStep(grassy, at(9), emptyState(), OFF).messages[0].text, "High pollen today: birch, grass");
  const nl = plugin({ dutch: true }).ctx;
  assert.equal(nl.pollenStep(grassy, at(9), emptyState(), OFF).messages[0].text, "Veel pollen vandaag: berk, gras");
  assert.equal(nl.pollenStep(w, at(9), emptyState(), OFF).messages[0].text, "Veel berkenpollen vandaag");
});

test("parity: air quality: fair says nothing, poor once a day, very poor", () => {
  const { ctx } = plugin();
  const w = weather();
  const fair = ctx.airStep(w, at(9), emptyState(), OFF);
  assert.equal(fair.messages.length, 0);
  assert.equal(fair.note, "air quality: fair (AQI 40)");
  const smoggy = { ...w, air: w.air.map((a) => (a.t === START_SEC + 16 * 3600 ? { ...a, aqi: 72 } : a)) };
  const s = ctx.airStep(smoggy, at(9), emptyState(), OFF);
  assert.equal(s.messages[0].text, "Poor air quality today");
  assert.equal(s.messages[0].title, "Air quality");
  assert.equal(s.messages[0].key, "air_quality:2026-04-14");
  assert.equal(ctx.airStep(smoggy, at(10), s.state, OFF).messages.length, 0);
  const worse = { ...w, air: w.air.map((a) => ({ ...a, aqi: 92 })) };
  assert.equal(ctx.airStep(worse, at(9), emptyState(), OFF).messages[0].text, "Very poor air quality today");
  assert.equal(plugin({ dutch: true }).ctx.airStep(worse, at(9), emptyState(), OFF).messages[0].text, "Zeer slechte luchtkwaliteit vandaag");
});

// ---------------- The plugin end to end ----------------

test("registers a 15 minute timer and its events", () => {
  const h = plugin();
  assert.equal(h.timers.length, 1);
  assert.equal(h.timers[0].m, 15);
  assert.deepEqual(Object.keys(h.handlers).sort(), ["AREA_LEFT", "HOME_LEFT", "PLUGIN_STARTED", "SETTINGS_CHANGED", "WATCH_CONNECTION_CHANGED"]);
  assert.match(MANIFEST, /^spi: 0\.4\.28$/m);
});

// 0.4.28: fetched and drawn when the plugin starts; a changed setting runs at once.
test("PLUGIN_STARTED fetches and draws; SETTINGS_CHANGED runs again from the kept forecast", async () => {
  const h = plugin({ now: at(9, 20), settings: { morning: "06:00" } });
  await h.event("PLUGIN_STARTED");
  assert.equal(h.requests.length, 2);
  assert.equal(h.shown.length, 1);
  h.later(1);
  await h.event("SETTINGS_CHANGED", { fields: { key: "how_early" } });
  assert.equal(h.shown.length, 2);
  assert.equal(h.requests.length, 2, "nothing asked again within the hour");
});

// 0.4.28: two watches, two instances: one forecast for both (storage.shared), rain notices per watch.
test("two instances share the forecast and its backoff; each tells its own watch", async () => {
  const shared = {};
  const route = (url) => ok(url.includes("air-quality") ? AIR : FORECAST);
  const a = plugin({ now: at(9, 20), shared, route, settings: { morning: "06:00" }, watch: { id: "w1", address: null, name: "A", model: "DW-H5600" } });
  const b = plugin({ now: at(9, 20), shared, route, settings: { morning: "06:00" }, watch: { id: "w2", address: null, name: "B", model: "GBX-100" } });
  await a.event("PLUGIN_STARTED");
  await b.event("PLUGIN_STARTED");
  assert.equal(a.requests.length, 2);
  assert.equal(b.requests.length, 0, "the second instance uses the first one's forecast");
  assert.equal(b.condSets.length, 15);
  assert.ok("w" in shared && "tried" in shared);
  assert.ok(!("w" in a.store) && !("w" in b.store));
  assert.ok("run" in a.store && "run" in b.store, "the schedule and what was told stay per watch");
  // A rate limit seen by one makes the other wait too.
  const c = plugin({ now: at(11), shared, route: () => ok("", 429), watch: { id: "w1", address: null, name: "A", model: "DW-H5600" } });
  const d = plugin({ now: at(11, 15), shared, watch: { id: "w2", address: null, name: "B", model: "GBX-100" } });
  await c.tick();
  await d.tick();
  assert.equal(d.requests.length, 0);
  assert.ok(d.logs.some((l) => /rate limit/.test(l)), d.logs.join("\n"));
});

test("a tick fetches forecast and air, sets every condition with its validity, shows the page", async () => {
  const h = plugin({ now: at(9, 20), settings: { morning: "06:00" } });
  await h.tick();
  assert.equal(h.requests.length, 2);
  assert.ok(h.requests[0].startsWith("https://api.open-meteo.com/v1/forecast?latitude=45&longitude=10&"));
  assert.ok(h.requests[1].startsWith("https://air-quality-api.open-meteo.com/"));
  assert.equal(h.condSets.length, 15);
  assert.deepEqual(h.conditions.colder_than_10, { value: true, validMinutes: 60 });
  // The rain facts hold until the next quarter (09:30) plus 20 min.
  assert.deepEqual(h.conditions.rain_within_30, { value: false, validMinutes: 30 });
  assert.equal(h.conditions.pollen_high_olive.value, null);
  assert.equal(h.shown.length, 1);
  assert.ok(h.shown[0].some((b) => b.type === "list"));
  assert.ok(h.logs.some((l) => l.startsWith("fetched from Open-Meteo (no kept data): 48 h, 24 quarters, air 48 h")));
  // The hourly run: birch pollen high today; no rain within 60 min (How early's default).
  assert.deepEqual(h.sent.map((s) => [s.source, s.key, s.app]), [["pollen_air", "pollen:2026-04-14", "Weather"]]);
});

test("the cache serves within the hour; the rain check asks once per quarter", async () => {
  const h = plugin({ now: at(9, 1) });
  await h.tick();
  assert.equal(h.requests.length, 2);
  h.later(5);
  await h.tick();
  assert.equal(h.requests.length, 2);
  h.later(10); // 09:16: a new quarter, the small request
  await h.tick();
  assert.equal(h.requests.length, 3);
  assert.ok(h.requests[2].includes("forecast_minutely_15=8"));
  h.later(45); // 10:01: an hour old, the full forecast (it holds the steps too)
  await h.tick();
  assert.equal(h.requests.length, 5);
});

test("trigger rain_soon fires once when rain within 15 min turns yes (How early 15)", async () => {
  const h = plugin({ now: at(13, 20), settings: { how_early: "15 min" } });
  h.shared.w = weather(at(13, 10));
  h.shared.tried = at(13, 10);
  h.shared.rain = { lat: 45, lon: 10, at: at(13, 15), quarters: [] };
  await h.tick();
  assert.equal(h.conditions.rain_within_15.value, false);
  assert.equal(h.fired.length, 0);
  h.later(15); // 13:35: the 13:45 quarter is wet; the rain check's answer is the same steps
  h.route = () => ok(JSON.stringify({ utc_offset_seconds: 7200, minutely_15: { time: [hour(13) + 1800, hour(13) + 2700], precipitation: [0, 0.2] } }));
  await h.tick();
  assert.equal(h.conditions.rain_within_15.value, true);
  assert.deepEqual(h.fired.map((f) => f.id), ["rain_soon"]);
  h.later(5);
  await h.tick();
  assert.equal(h.fired.length, 1);
});

test("How early 30: the trigger follows rain within 30 min, the tick tells Rain in 25 min", async () => {
  const h = plugin({ now: at(13, 20), settings: { how_early: "30 min" } });
  h.shared.w = weather(at(13, 10));
  h.shared.tried = at(13, 10);
  h.shared.rain = { lat: 45, lon: 10, at: at(13, 15), quarters: [] };
  await h.tick();
  assert.equal(h.conditions.rain_within_15.value, false);
  assert.equal(h.conditions.rain_within_30.value, true);
  assert.deepEqual(h.fired.map((f) => f.id), ["rain_soon"]);
  assert.ok(h.logs.includes("trigger rain_soon: rain within 30 min"));
  const soon = h.sent.find((m) => m.key === "rain_ahead:spell:" + hour(13));
  assert.equal(soon.message, "Rain in 25 min");
  assert.equal(soon.reason, "rain within 30 min");
});

test("How early defaults to 60 min: Rain ahead up to an hour before, the trigger on rain within 60 min", async () => {
  const m = fs.readFileSync(new URL("manifest.yaml", dir), "utf8");
  assert.match(m, /key: how_early\n    type: choice\n[^]*?default: "60 min"\n    options: \["15 min", "30 min", "60 min"\]/);
  assert.match(m, /default: "08:00"\n    options: \["06:00", [^\]]*"08:00"[^\]]*"10:00"\]/);
  const h = plugin({ now: at(13, 20), settings: { how_early: undefined } });
  h.shared.w = weather(at(13, 10));
  h.shared.tried = at(13, 10);
  h.shared.rain = { lat: 45, lon: 10, at: at(13, 15), quarters: [] };
  await h.tick();
  assert.equal(h.conditions.rain_within_15.value, false);
  assert.deepEqual(h.fired.map((f) => f.id), ["rain_soon"]);
  assert.equal(h.sent.find((x) => x.key === "rain_ahead:spell:" + hour(13)).reason, "rain within 60 min");
});

test("the morning check at the set time, once a day; Dry all day only when asked", async () => {
  const h = plugin({ now: at(8, 5) });
  await h.tick();
  const morning = h.sent.find((s) => s.key === "rain_ahead:morning:2026-04-14");
  assert.equal(morning.message, "Rain 14:00 to 17:00");
  assert.equal(morning.source, "rain_ahead");
  assert.equal(morning.deadline, at(14));
  h.later(15);
  await h.tick();
  assert.equal(h.sent.filter((s) => s.key.startsWith("rain_ahead:morning")).length, 1);
  const late = plugin({ now: at(6, 40), settings: { morning: "06:30" } });
  await late.tick();
  assert.equal(late.sent.filter((s) => s.key.startsWith("rain_ahead:morning")).length, 1);
});

test("a source that is off gets nothing and is logged", async () => {
  const h = plugin({ now: at(9, 20), off: { pollen_air: true }, settings: { morning: "06:00" } });
  await h.tick();
  assert.equal(h.sent.length, 0);
  assert.ok(h.logs.some((l) => l === "message pollen:2026-04-14 not sent, pollen_air is off"));
  const none = plugin({ now: at(9, 20), off: { pollen_air: true, rain_ahead: true } });
  await none.tick();
  assert.equal(none.sent.length, 0);
  assert.equal(none.store.run, undefined);
  assert.equal(none.condSets.length, 15); // the conditions still work
});

test("leaving home tells the rain ahead, at most every 30 minutes", async () => {
  const h = plugin({ now: at(12) });
  await h.event("HOME_LEFT");
  assert.deepEqual(h.sent.map((s) => [s.message, s.reason, s.source]), [["Rain from 14:00", "left home", "rain_ahead"]]);
  const asked = h.requests.length;
  h.later(10);
  await h.event("AREA_LEFT");
  assert.equal(h.sent.length, 1);
  assert.equal(h.requests.length, asked); // the gap is checked before the network
  h.later(30);
  await h.event("AREA_LEFT");
  assert.equal(h.sent[1].message, "Rain from 19:00");
  assert.equal(h.sent[1].reason, "left an area");
});

// ---------------- Failure modes ----------------

function noCoordinates(h) {
  for (const l of h.logs) assert.ok(!/latitude|longitude|45\.0|10\.0|open-meteo\.com\//.test(l), l);
}

test("service down: HTTP 503 keeps nothing, says not known, waits 10 minutes, logs no place", async () => {
  const h = plugin({ now: at(9, 20), route: () => ok("Service Unavailable", 503) });
  await h.tick();
  assert.equal(h.requests.length, 1);
  assert.ok(h.logs.some((l) => l === "forecast failed: HTTP 503 (no kept data), no kept data"));
  assert.ok(Object.values(h.conditions).every((c) => c.value === null));
  assert.equal(h.sent.length, 0);
  assert.ok(h.shown[0].some((b) => b.type === "note" && b.tone === "warn"));
  h.later(5);
  await h.tick();
  assert.equal(h.requests.length, 1);
  assert.ok(h.logs.some((l) => l.startsWith("not asked (no kept data), last ask under 10 min ago")));
  h.later(6);
  h.route = (url) => ok(url.includes("air-quality") ? AIR : FORECAST);
  await h.tick();
  assert.equal(h.requests.length, 3);
  assert.equal(h.conditions.colder_than_10.value, true);
  noCoordinates(h);
});

test("service down with kept data: the kept forecast is used while it is fresh", async () => {
  const h = plugin({ now: at(10, 5) });
  h.shared.w = weather(at(9));
  h.shared.tried = at(9);
  h.route = () => { throw new Error("connect failed to https://api.open-meteo.com/v1/forecast?latitude=45&longitude=10"); };
  await h.tick();
  assert.ok(h.logs.some((l) => l === "forecast failed: no answer (kept data 65 min old), using kept data 65 min old"));
  assert.equal(h.conditions.colder_than_10.value, false); // 10:00 is 10.0 degrees
  assert.equal(h.conditions.colder_than_10.validMinutes, 75);
  noCoordinates(h);
});

test("an hourly fact holds 20 min past its hour, so a run after the hour renews it before it runs out", async () => {
  const h = plugin({ now: at(9, 50), settings: { morning: "06:00" } });
  await h.tick();
  assert.equal(h.conditions.colder_than_10.validMinutes, 30); // 10:20
  noCoordinates(h);
});

test("bad JSON: an answer that is not Open-Meteo's is a failure, nothing kept", async () => {
  for (const body of ["<html>oops</html>", "{\"hourly\":", "{\"error\":true,\"reason\":\"bad\"}", "[]", "null"]) {
    const h = plugin({ now: at(9, 20), route: () => ok(body) });
    await h.tick();
    assert.ok(h.logs.some((l) => l.startsWith("forecast failed: unexpected answer")), body);
    assert.equal(h.shared.w, undefined);
    assert.ok(Object.values(h.conditions).every((c) => c.value === null));
  }
});

test("bad JSON from air quality only: the forecast stays, air from before for the same place", async () => {
  const h = plugin({ now: at(9, 20) });
  h.shared.w = weather(at(8));
  h.route = (url) => ok(url.includes("air-quality") ? "garbage" : FORECAST);
  await h.tick();
  assert.equal(h.shared.w.at, at(9, 20));
  assert.equal(h.shared.w.air.length, 48);
  const away = plugin({ now: at(9, 20), location: FAR });
  away.shared.w = weather(at(8));
  away.route = h.route;
  await away.tick();
  assert.equal(away.shared.w.air.length, 0);
  assert.ok(away.logs.some((l) => l.endsWith("no air quality")));
  assert.equal(away.conditions.pollen_high.value, null);
});

test("no location: nothing asked, conditions unknown, the page says why", async () => {
  const h = plugin({ now: at(9, 20), location: null });
  await h.tick();
  assert.equal(h.requests.length, 0);
  assert.ok(h.logs.includes("no phone location, no kept data"));
  assert.ok(Object.values(h.conditions).every((c) => c.value === null));
  assert.ok(h.shown[0].some((b) => b.type === "note" && b.text === EN.ui_no_location));
  await h.event("HOME_LEFT");
  assert.equal(h.sent.length, 0);
  assert.ok(h.logs.includes("left home: no forecast"));
  // With a kept forecast it is used.
  const k = plugin({ now: at(9, 20), location: null });
  k.shared.w = weather(at(9));
  await k.tick();
  assert.equal(k.requests.length, 0);
  assert.equal(k.conditions.colder_than_10.value, true);
});

test("rate limit: 429 waits its Retry-After (or an hour) before asking again", async () => {
  const h = plugin({ now: at(9, 20), route: () => ok("{\"reason\":\"Too many requests\"}", 429, { "retry-after": "1800" }) });
  await h.tick();
  assert.equal(h.requests.length, 1);
  assert.equal(h.shared.backoff, at(9, 50));
  assert.ok(h.logs.some((l) => l.startsWith("Open-Meteo rate limit, waiting")));
  assert.ok(h.shown[0].some((b) => b.type === "note" && b.text === EN.ui_rate_limited));
  h.later(15);
  await h.tick();
  assert.equal(h.requests.length, 1);
  h.later(16); // 09:51
  h.route = (url) => ok(url.includes("air-quality") ? AIR : FORECAST);
  await h.tick();
  assert.equal(h.requests.length, 3);
  const plain = plugin({ now: at(9, 20), route: () => ok("", 429) });
  await plain.tick();
  assert.equal(plain.shared.backoff, at(10, 20));
});

test("the rain check failing keeps the forecast's steps", async () => {
  const h = plugin({ now: at(9, 20) });
  await h.tick();
  h.later(15);
  h.route = () => ok("down", 500);
  await h.tick();
  assert.ok(h.logs.includes("rain check failed: HTTP 500"));
  assert.equal(h.conditions.rain_within_30.value, false);
});

test("strings: EN and NL have the same keys; no banned words or long dashes", () => {
  assert.deepEqual(Object.keys(EN).sort(), Object.keys(NL).sort());
  for (const [k, v] of Object.entries({ ...EN, ...Object.fromEntries(Object.entries(NL).map(([a, b]) => ["nl." + a, b])) })) {
    assert.ok(!/provider|\bsources?\b|\bfacts?\b|automation|\u2014/i.test(v), k + ": " + v);
  }
  assert.ok(!/\u2014/.test(code));
});

// ---------------- Time: the app stops a call over 200 ms on the phone (conditions.set is a write there) ----------------

test("only changed conditions are set again; the first run after a start sets every one", async () => {
  const h = plugin({ now: at(9, 20), settings: { morning: "06:00" } });
  await h.tick();
  assert.equal(h.condSets.length, 15);
  h.later(5); // 09:25: nothing changed, nothing runs out within 25 min
  await h.tick();
  assert.equal(h.condSets.length, 15);
  h.later(15); // 09:40: the rain facts (held to 09:50) are extended, the hourly ones end at 10:00 anyway
  await h.tick();
  assert.deepEqual(h.condSets.slice(15), ["rain_within_15", "rain_within_30", "rain_within_60"]);
  const again = plugin({ now: at(9, 45), store: h.store, shared: h.shared, settings: { morning: "06:00" } });
  await again.tick();
  assert.equal(again.condSets.length, 15);
});

test("at most 4 conditions a call and for 50 ms; the rest a second later, in calls of their own", async () => {
  const h = plugin({ now: at(9, 20), settings: { morning: "06:00" } });
  h.timers[0].fn();
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  assert.equal(h.condSets.length, 4);
  assert.equal(h.delays.length, 1);
  assert.equal(h.delays[0].ms, 1000);
  h.delays.shift().fn();
  assert.equal(h.condSets.length, 8);
  // A slow app (20 ms a set): 3 a call.
  h.ctx.conditions.set = (id) => { h.condSets.push(id); h.now += 20; };
  h.delays.shift().fn();
  assert.equal(h.condSets.length, 11);
  await h.settle();
  assert.equal(h.condSets.length, 15);
  assert.equal(new Set(h.condSets).size, 15);
});

test("a run on a full Open-Meteo answer is quick (well under the phone's 200 ms)", async () => {
  const forecast = fs.readFileSync(new URL("fixtures/full-forecast.json", import.meta.url), "utf8");
  const air = fs.readFileSync(new URL("fixtures/full-air.json", import.meta.url), "utf8");
  const start = JSON.parse(forecast).minutely_15.time[0] * 1000;
  const times = [];
  for (let i = 0; i < 5; i++) {
    const h = plugin({ now: start + 5 * 60000, route: (url) => ok(url.includes("air-quality") ? air : forecast), settings: { morning: "00:00" } });
    const t0 = performance.now();
    await h.tick();
    times.push(performance.now() - t0);
    assert.ok(h.logs.some((l) => l.startsWith("fetched from Open-Meteo")), h.logs.join("\n"));
    assert.equal(h.condSets.length, 15);
  }
  assert.ok(Math.max(...times) < 40, times.map((t) => t.toFixed(1)).join(", ") + " ms");
});

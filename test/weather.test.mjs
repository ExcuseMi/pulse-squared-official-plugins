// node --test test/*.test.mjs  (runs weather/index.js in a vm with stubs of the app's plugin API)
// The "parity" tests take the inputs and expected values of the app's own weather tests (WeatherFactsTest,
// WeatherFactSetTest, RainAheadTest, DayNotesTest, OpenMeteoWeatherTest, RainCheckTest, WeatherLoaderTest) on the same
// hand-made Open-Meteo answers (test/fixtures, a made-up place at UTC+2, 14 and 15 April 2026), with the rain of a step or
// an hour at its end, as Open-Meteo names it.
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
    route: opts.route ?? ((url) => ok(url.includes("air-quality") ? AIR : FORECAST)), published: [],
    uses: opts.uses ?? [{ at: opts.morning ?? "08:00" }],
  };
  class FakeDate extends Date {
    constructor(...a) { if (a.length) super(...a); else super(h.now); }
    static now() { return h.now; }
  }
  const ctx = {
    Date: FakeDate,
    settings: {},
    // As JsStorage: the instance's own store and storage.shared, one of all instances (pass the same opts.shared).
    storage: { ...store(h.store), shared: store(h.shared) },
    plugin: Object.freeze({ id: "js:weather", version: /^version: (.+)$/m.exec(MANIFEST)[1], watch: opts.watch ?? null }),
    t: (k, args) => String(lang[k] ?? k).replace(/\{(\w+)\}/g, (_, a) => String(args?.[a])),
    format: { time: (ms) => clock(ms, opts.h12), temperature: (c, d) => c.toFixed(d ?? 1) + " °C" },
    log: (s) => h.logs.push(s),
    context: () => ({ watches: [{ id: "w1", name: "Watch", model: "DW-H5600", connected: true, values: h.location ? { "phone.location": h.location } : {} }] }),
    // spi 0.5.0: typed facts, the moment feed, event fires and the args of routines that are on.
    facts: { set: (id, v, o) => { h.conditions[id] = { value: v, ...(o || {}) }; h.condSets.push(id); } },
    moments: { publish: (id, list) => h.published.push({ id, list: JSON.parse(JSON.stringify(list)) }) },
    triggers: { fire: (id, f) => h.fired.push({ id, f }) },
    routines: { uses: (id) => (id === "rain_today" ? h.uses : []) },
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
const emptyState = () => ({ pollenDay: null, airDay: null });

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
  const f = ctx.parseForecast('{"utc_offset_seconds":0,"hourly":{"time":[1776117600,1776121200],"precipitation":[1,null],"temperature_2m":[4.1,5]}}');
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
  assert.ok(f.includes("minutely_15=precipitation&forecast_minutely_15=25") && f.includes("forecast_hours=49") && !f.includes("forecast_days") && f.includes("timeformat=unixtime"));
  const a = ctx.airUrl(p);
  assert.ok(a.startsWith("https://air-quality-api.open-meteo.com/v1/air-quality?latitude=45&longitude=10.05&"));
  assert.ok(a.includes("european_aqi,alder_pollen,birch_pollen,grass_pollen,mugwort_pollen,olive_pollen,ragweed_pollen") && a.includes("forecast_hours=24"));
  const r = ctx.rainUrl(p);
  assert.ok(r.includes("minutely_15=precipitation&forecast_minutely_15=9") && !r.includes("hourly"));
  const manifest = fs.readFileSync(new URL("manifest.yaml", dir), "utf8");
  assert.match(manifest, /fetch: \[api\.open-meteo\.com, air-quality-api\.open-meteo\.com\]/);
  for (const host of code.match(/https:\/\/[^/"]+/g)) assert.ok(["https://api.open-meteo.com", "https://air-quality-api.open-meteo.com"].includes(host), host);
});

// ---------------- Facts (from the app's WeatherFactsTest, WeatherFactSetTest where they still apply) ----------------

const val = (f) => f && { value: f.value, until: f.until };

test("raining and when rain starts, from the 15-minute steps, then the hours after them", () => {
  const { ctx } = plugin();
  // Steps 09:00 to 15:00, wet 13:45 to 15:00; hours wet 14:00 to 17:00 and 19:00.
  // The start holds until the forecast is stale (3 h after it); the app turns "Rain within" at its edges.
  assert.deepEqual(val(ctx.rainFacts(weather(at(9)), at(9, 20)).rain_at), fact(at(13, 45), at(12)));
  assert.deepEqual(val(ctx.rainFacts(weather(at(9)), at(9, 20)).raining), fact(false, at(9, 30)));
  assert.equal(ctx.rainFacts(weather(at(12)), at(13, 20)).rain_at.value, at(13, 45));
  assert.equal(ctx.rainFacts(weather(at(13, 10)), at(13, 35)).rain_at.value, at(13, 45));
  const wetNow = ctx.rainFacts(weather(at(14)), at(14, 50));
  assert.deepEqual(val(wetNow.raining), fact(true, at(15)));
  // Wet now: the current spell's start (13:45, from the steps back), held like raining, so "Rain within" is yes.
  assert.deepEqual(val(wetNow.rain_at), fact(at(13, 45), at(15)));
  // Without steps: the hours (19:00 is wet by its chance).
  const evening = { ...weather(at(18)), quarters: [] };
  assert.deepEqual(val(ctx.rainFacts(evening, at(18, 10)).rain_at), fact(at(19), at(21)));
  // Dry to where the forecast ends: that end, marked dry (a known "not within").
  const dry = { ...weather(at(9)), quarters: [], hours: weather(at(9)).hours.map((h) => ({ ...h, mm: 0, p: 0 })) };
  const d = ctx.rainFacts(dry, at(9, 20)).rain_at;
  assert.equal(d.dry, true);
  assert.equal(d.value, hour(0, 2) * 1000);
});

test("parity: temperature, windy, air quality bands, pollen", () => {
  const { ctx } = plugin();
  const w = weather(at(9));
  assert.deepEqual(val(ctx.temperature(w, at(9, 20))), fact(w.hours[9].temp, at(10)));
  assert.ok(ctx.temperature(w, at(9, 20)).value < 10);
  const late = weather(at(14));
  assert.equal(ctx.windy(late, at(15, 20)).value, true);
  assert.equal(ctx.windy(late, at(14, 20)).value, false);
  assert.equal(ctx.windy(late, at(14, 20), 44).value, true);
  assert.deepEqual(val(ctx.airQuality(w, at(9, 20))), fact(1, at(10))); // fair, AQI 33
  assert.deepEqual([20, 20.5, 60, 61, 80.5, 140].map(ctx.aqiBand), [0, 1, 2, 3, 4, 4]);
  const noon = weather(at(12));
  assert.equal(ctx.pollenHigh(noon, at(13, 20), null).value, true);
  assert.equal(ctx.pollenHigh(noon, at(13, 20), "birch").value, true);
  assert.equal(ctx.pollenHigh(noon, at(13, 20), "grass").value, false);
  assert.equal(ctx.pollenHigh(noon, at(13, 20), "olive"), null);
  assert.equal(ctx.pollenHigh(w, at(9, 20), null).value, false);
  assert.equal(ctx.pollenHighValue("birch", 79.9), false);
  assert.equal(ctx.pollenHighValue("birch", 80), true);
  assert.equal(ctx.pollenHighValue("ragweed", 20), true);
});

test("parity: stale or uncovered is unknown; validity never passes the maximum age", () => {
  const { ctx } = plugin();
  const w = weather(at(9));
  assert.equal(ctx.temperature(w, at(12)), null);
  assert.equal(ctx.windy(w, at(8, 59) - 4 * 3600000), null);
  const endless = { ...w, at: at(23, 0, 1) };
  assert.equal(ctx.temperature(endless, at(0, 30, 2)), null);
  assert.equal(ctx.rainFacts(w, at(12, 30)).rain_at, null);
  assert.equal(ctx.temperature(weather(at(9, 30)), at(12, 10)).until, at(12, 30));
});

test("the fact set: every declared fact, typed; nothing known is all unknown", () => {
  const { ctx } = plugin();
  const f = ctx.factSet(weather(at(12)), at(13, 20));
  assert.deepEqual(Object.keys(f), ["raining", "rain_at", "temperature", "windy", "air_poor", "pollen_high",
    "pollen_high_alder", "pollen_high_birch", "pollen_high_grass", "pollen_high_mugwort", "pollen_high_olive", "pollen_high_ragweed"]);
  assert.equal(f.raining.value, false);
  assert.equal(f.rain_at.value, at(13, 45));
  assert.equal(typeof f.temperature.value, "number");
  assert.equal(f.pollen_high_birch.value, true);
  assert.equal(f.pollen_high_olive, null);
  assert.equal(f.air_poor.value, false);
  assert.ok(Object.values(ctx.factSet(null, at(9))).every((v) => v === null));
  assert.ok(Object.values(ctx.factSet(weather(at(9)), at(12, 30))).every((v) => v === null));
  for (const id of Object.keys(f)) assert.match(MANIFEST, new RegExp("\\{id: " + id + ", type: (bool|number|time)"));
});

test("manifest: conditions on the facts, rain within and colder than with a parameter", () => {
  assert.match(MANIFEST, /\{id: rain_within, fact: rain_at, op: within,[^]*?params: \[\{id: n, type: duration, picks: \[15, 30, 60, 120, 180\]/);
  assert.match(MANIFEST, /\{id: colder_than, fact: temperature, op: lt,[^]*?params: \[\{id: n, type: number/);
  assert.match(MANIFEST, /\{id: raining, fact: raining,/);
  assert.equal(EN.c_rain_within_s, "rain or snow comes within {n}");
  assert.equal(NL.c_colder_s, "het kouder is dan {n}");
});

test("parity: hourly and morning schedule", () => {
  const { ctx } = plugin();
  assert.ok(ctx.hourlyDue(null, at(9)));
  assert.ok(!ctx.hourlyDue(at(9), at(9, 45)));
  assert.ok(ctx.hourlyDue(at(9), at(9, 55)));
  assert.ok(!ctx.morningDue(480, null, at(7, 50), OFF));
  assert.ok(ctx.morningDue(480, null, at(8, 5), OFF));
  assert.ok(!ctx.morningDue(480, "2026-04-14", at(8, 5), OFF));
  assert.ok(!ctx.morningDue(480, null, at(11, 5), OFF));
  assert.equal(ctx.minutesOf("06:30"), 390);
  assert.equal(ctx.minutesOf("nonsense"), 480);
});

// ---------------- Parity: the rain check (RainCheckTest) ----------------

test("parity: rain check cadence aligned to the quarter; rain facts held until the next check plus 20 min", () => {
  const { ctx } = plugin();
  assert.ok(ctx.due(null, at(10)));
  assert.ok(ctx.due(at(9, 59), at(10, 1)));
  assert.ok(!ctx.due(at(10) + 30000, at(10, 14)));
  assert.equal(ctx.validUntil(at(10) + 30000), at(10, 35));
  const held = ctx.hold({ raining: fact(false, at(10, 15)), temperature: fact(4, at(11)), rain_at: null }, at(10, 35));
  assert.deepEqual({ ...held.raining }, fact(false, at(10, 35)));
  assert.deepEqual({ ...held.temperature }, fact(4, at(11)));
  assert.equal(held.rain_at, null);
  const w = weather(at(9));
  const rain = { lat: 45, lon: 10, at: at(10), quarters: [{ t: hour(10), mm: 0 }, { t: hour(10) + 900, mm: 0.4 }] };
  const merged = ctx.merge(w, rain);
  assert.equal(merged.quarters.find((q) => q.t === hour(10) + 900).mm, 0.4);
  assert.equal(merged.quarters.length, w.quarters.length);
  assert.equal(ctx.merge(w, { ...rain, lat: 46 }), w);
});

// ---------------- The moment: each spell ahead ----------------

test("precipitation moments: each spell after now with its kind, start and end; one key, the app's tolerance joins moves", () => {
  const { ctx } = plugin();
  const m = JSON.parse(JSON.stringify(ctx.spellMoments(weather(at(12)), at(13, 20))));
  assert.deepEqual(m.map((x) => [x.at, x.end]).map((p) => [...p]), [[at(13, 45), at(17)], [at(19), at(20)], [at(6, 0, 1), at(9, 0, 1)]]);
  assert.deepEqual(m[0], { key: "spell", at: at(13, 45), end: at(17), attrs: { kinds: ["rain"] }, values: { kind: "Rain", start: at(13, 45), end: at(17) } });
  assert.ok(m.every((x) => x.key === "spell"));
  // Wet now: that spell is no moment any more, the next ones are.
  assert.deepEqual([...ctx.spellMoments(weather(at(14)), at(14, 50)).map((x) => x.at)], [at(19), at(6, 0, 1)]);
  // Stale forecast: none.
  assert.deepEqual([...ctx.spellMoments(weather(at(9)), at(12, 30))], []);
  // Snow and hail: hail over snow over rain within a spell.
  const w = weather(at(12));
  const wintry = { ...w, hours: w.hours.map((x) => (x.t === hour(19) ? { ...x, snow: 0.3 } : x.t === hour(15) ? { ...x, code: 96 } : x)) };
  assert.deepEqual([...ctx.spellMoments(wintry, at(13, 20)).map((x) => x.attrs.kinds[0])], ["hail", "snow", "rain"]);
  assert.equal(plugin({ dutch: true }).ctx.spellMoments(wintry, at(13, 20))[1].values.kind, "Sneeuw");
});

// ---------------- The same rain: a dry break of at most an hour ----------------

// A made-up forecast from [from] (epoch ms): 15-minute steps, one letter each (. dry, r rain, s snow, h hail: snow and
// hail count for the whole hour), dry after them.
function sky(from, text) {
  const q0 = from / 1000, h0 = Math.floor(q0 / 3600) * 3600, n = Math.max(24, text.length);
  const steps = Array.from({ length: n }, (_, i) => ({ t: q0 + i * 900, k: text[i] ?? "." }));
  const inHour = (t, k) => steps.some((x) => x.k === k && x.t >= t && x.t < t + 3600);
  const time = Array.from({ length: 49 }, (_, i) => h0 + i * 3600);
  return {
    utc_offset_seconds: OFF,
    hourly: {
      time, precipitation: time.map(() => 0), precipitation_probability: time.map(() => 0), temperature_2m: time.map(() => 8), wind_gusts_10m: time.map(() => 10),
      snowfall: time.map((t) => (inHour(t - 3600, "s") ? 0.5 : 0)), weather_code: time.map((t) => (inHour(t - 3600, "h") ? 96 : 3)),
    },
    minutely_15: { time: steps.map((x) => x.t + 900), precipitation: steps.map((x) => (x.k === "." ? 0 : 0.6)) },
  };
}
// The kept forecast made of it, and its moments as [key, kind, at, end].
function skyW(from, text, h) { const f = h.ctx.parseForecast(JSON.stringify(sky(from, text))); return { lat: 45, lon: 10, at: from, off: f.off, hours: f.hours, quarters: f.quarters, air: [] }; }
const brief = (list) => [...list].map((m) => [m.key, m.attrs.kinds[0], m.at, m.end]);
// Runs a whole plugin: h.sky is what Open-Meteo says from the current quarter on.
function rainy(opts = {}) {
  const h = plugin({ uses: [], ...opts, route: (url) => ok(url.includes("air-quality") ? AIR : JSON.stringify(sky(Math.floor(h.now / 900000) * 900000, h.sky))) });
  h.run = async (now, text) => { h.now = now; h.sky = text; await h.tick(); };
  h.ahead = () => brief(h.published[h.published.length - 1].list);
  return h;
}

test("same rain: a dry break of one step or of an hour joins, a longer one is a new spell; the end covers the breaks", () => {
  const h = plugin();
  const list = (text) => brief(h.ctx.spellMoments(skyW(at(9), text, h), at(9)));
  assert.deepEqual(list("..rr.rr"), [["spell", "rain", at(9, 30), at(10, 45)]]);
  assert.deepEqual(list("..rr....rr"), [["spell", "rain", at(9, 30), at(11, 30)]]);
  assert.deepEqual(list("..rr.....rr"), [["spell", "rain", at(9, 30), at(10)], ["spell", "rain", at(11, 15), at(11, 45)]]);
  // Raining now: what comes after a short break goes on with it.
  assert.deepEqual(list("r.r"), []);
  assert.deepEqual(list("r....r"), []);
  assert.deepEqual(list("r.....r"), [["spell", "rain", at(10, 30), at(10, 45)]]);
});

test("same rain: the first rain of the day is still told, once", async () => {
  const h = rainy();
  await h.run(at(15, 27), "...r.rr");
  assert.deepEqual(h.ahead(), [["spell", "rain", at(16), at(17)]]);
  await h.run(at(15, 42), "..r.rr");
  assert.equal(h.published.length, 1, "the same moment");
  await h.run(at(16, 1), "r.rr");
  assert.deepEqual(h.ahead(), [], "the rain has begun, its restart at 16:30 is no moment");
});

test("same rain: a new forecast that is dry now and wet again soon is no new moment (rain at 18:15 after rain until 17:45)", async () => {
  const h = rainy();
  await h.run(at(17, 43), "rrrr");
  assert.equal(h.conditions.raining.value, true);
  await h.run(at(17, 58), "..rrrr");
  assert.deepEqual(h.ahead(), []);
  // The facts stay with the forecast: dry now, rain at 18:15; the log says why it is no moment, once.
  assert.equal(h.conditions.raining.value, false);
  assert.equal(h.conditions.rain_at.value, at(18, 15));
  await h.run(at(18, 2), ".rrrr");
  assert.equal(h.logs.filter((l) => /same rain as before/.test(l)).length, 1, h.logs.join("\n"));
  // The rain stays away for over an hour after 17:45: then it is new rain.
  await h.run(at(18, 17), "..rrrr");
  assert.deepEqual(h.ahead(), [], "18:45 is an hour after it");
  await h.run(at(18, 32), "..rrrr");
  assert.deepEqual(h.ahead(), [["spell", "rain", at(19), at(20)]]);
});

test("same rain: kept over a restart of the plugin and for another watch, not far away", async () => {
  const h = rainy();
  await h.run(at(17, 43), "rrrr");
  assert.deepEqual(h.shared.wet, { lat: 45, lon: 10, until: at(17, 45), kind: "rain" });
  const copy = () => JSON.parse(JSON.stringify(h.shared));
  const again = rainy({ store: h.store, shared: copy() });
  await again.run(at(17, 58), "..rrrr");
  assert.deepEqual(again.ahead(), []);
  const other = rainy({ shared: copy() });
  await other.run(at(17, 58), "..rrrr");
  assert.deepEqual(other.ahead(), []);
  // About 11 km on it is the same rain, about 55 km on it is not.
  const near = rainy({ shared: copy(), location: FAR });
  await near.run(at(17, 58), "..rrrr");
  assert.deepEqual(near.ahead(), []);
  const far = rainy({ shared: copy(), location: { latitude: 45.5, longitude: 10 } });
  await far.run(at(17, 58), "..rrrr");
  assert.deepEqual(far.ahead(), [["spell", "rain", at(18, 15), at(19, 15)]]);
});

test("same rain: past midnight", async () => {
  const h = rainy();
  await h.run(at(23, 50), "rr");
  await h.run(at(0, 5, 1), "..rr");
  assert.deepEqual(h.ahead(), []);
  await h.run(at(0, 20, 1), "....rr");
  assert.deepEqual(h.ahead(), [["spell", "rain", at(1, 15, 1), at(1, 45, 1)]]);
});

test("same rain: hail or snow after rain is still told, under a key of its own; rain after hail and hail again are not", async () => {
  const h = plugin();
  const list = (text) => brief(h.ctx.spellMoments(skyW(at(9), text, h), at(9)));
  assert.deepEqual(list("rrr.h"), [["change", "hail", at(10), at(10, 15)]]);
  assert.deepEqual(list("rrr.s"), [["change", "snow", at(10), at(10, 15)]]);
  assert.deepEqual(list("..r.h"), [["spell", "rain", at(9, 30), at(9, 45)], ["change", "hail", at(10), at(10, 15)]]);
  assert.deepEqual(list("hhh.r"), []);
  assert.deepEqual(list("hhh.h"), []);
  assert.deepEqual(list("sss.h"), [["change", "hail", at(10), at(10, 15)]]);
  // Over runs, with a new forecast that says dry in between.
  for (const [k, kind] of [["h", "hail"], ["s", "snow"]]) {
    const p = rainy();
    await p.run(at(16, 50), ""); // the hours (which tell hail and snow) are asked again at 17:58
    await p.run(at(17, 43), "rr");
    await p.run(at(17, 58), "..." + k + k);
    assert.deepEqual(p.ahead(), [["change", kind, at(18, 30), at(19)]]);
    await p.run(at(18, 31), k + ".." + k);
    assert.deepEqual(p.ahead(), [], "told already");
    await p.run(at(18, 46), "..r");
    assert.deepEqual(p.ahead(), [], "rain after " + kind);
  }
});

test("a start that a new forecast brings within 15 min is given while it is ahead (the app then fires at once)", async () => {
  const h = rainy();
  await h.run(at(15, 42), "........");
  assert.deepEqual(h.ahead(), []);
  await h.run(at(15, 57), ".rr");
  assert.deepEqual(h.ahead(), [["spell", "rain", at(16), at(16, 30)]]);
  // Seen only once it has begun: nothing to give.
  const late = rainy();
  await late.run(at(15, 42), "........");
  await late.run(at(15, 57), "rrr");
  assert.deepEqual(late.ahead(), []);
  assert.equal(late.conditions.raining.value, true);
});

test("manifest: the moment precipitation as the interface describes it, the rain_starts triggers gone", () => {
  assert.match(MANIFEST, /moments:\n    - id: precipitation\n      group: weather\n[^]*?lead: before\n      late: 0\n      tolerance: 90\n/);
  assert.match(MANIFEST, /\{id: kinds, type: enum, multi: true, options: \[any, rain, snow, hail\], labels: k_/);
  assert.match(MANIFEST, /\{id: before, type: duration, picks: \[15, 30, 60, 120, 180\]/);
  assert.doesNotMatch(MANIFEST, /rain_starts|settings:|how_early|say_dry|watch\.notify|^  sources:/m);
  assert.match(MANIFEST, /^spi: 0\.5\.0$/m);
  assert.match(MANIFEST, /^version: 0\.2\.4$/m);
  for (const k of ["any", "rain", "snow", "hail"]) assert.ok(EN["k_" + k] && NL["k_" + k], k);
});

test("suggestion: rain within 15 min while not home and not asleep, a watch message with the start", () => {
  assert.match(MANIFEST, /suggestions:\n    - id: rain_soon\n[^]*?trigger: \{key: precipitation, args: \{kinds: \[any\], before: 15\}\}/);
  assert.match(MANIFEST, /\{key: "app:places\/at", args: [^\n]*not: true\}/);
  assert.match(MANIFEST, /\{key: "app:sleep\/asleep", not: true\}/);
  assert.match(MANIFEST, /steps: \[\{key: "app:watch\/message", args: \{title: sg_rain_msg_title, text: sg_rain_msg_text\}\}\]/);
  assert.equal(EN.sg_rain_msg_title, "{kind} about {start}");
  assert.equal(NL.sg_rain_msg_title, "{kind} rond {start}");
});

// ---------------- Triggers ----------------

const ids = (st) => [...st.fires].map((f) => f.id);

test("rain today: the first spell's start and words; nothing when dry", () => {
  const { ctx } = plugin();
  const w = weather();
  const s = ctx.morning(w, at(8), OFF);
  assert.deepEqual(ids(s), ["rain_today"]);
  assert.deepEqual({ ...s.fires[0].values }, { start: at(14), forecast: "Rain 14:00 to 17:00" });
  assert.deepEqual({ ...ctx.morning(w, at(14, 30), OFF).fires[0].values }, { start: at(14), forecast: "Rain now to 17:00" });
  assert.equal(ctx.morning(w, at(20, 30), OFF).fires.length, 0);
});

test("snow, Dutch and the 12 hour clock", () => {
  const w = weather();
  const snowy = { ...w, hours: w.hours.map((x) => (x.t === hour(14) ? { ...x, snow: 0.4 } : x)) };
  assert.equal(plugin().ctx.morning(snowy, at(8), OFF).fires[0].values.forecast, "Snow 14:00 to 17:00");
  assert.equal(plugin({ dutch: true }).ctx.morning(w, at(8), OFF).fires[0].values.forecast, "Regen 14:00 tot 17:00");
  assert.equal(plugin({ h12: true }).ctx.morning(w, at(8), OFF).fires[0].values.forecast, "Rain 2:00 PM to 5:00 PM");
});

test("pollen high today: once per day, only the rest of the day, tagged with the kinds, in EN and NL", () => {
  const { ctx } = plugin();
  const w = weather();
  const s = ctx.pollenStep(w, at(9, 20), emptyState(), OFF);
  assert.deepEqual(ids(s), ["pollen_high_today"]);
  assert.equal(s.fires[0].values.types, "birch");
  assert.deepEqual([...s.fires[0].attrs.kinds], ["birch"]);
  assert.equal(s.fires[0].key, "2026-04-14");
  assert.equal(s.state.pollenDay, "2026-04-14");
  assert.match(s.note, /birch 142/);
  assert.equal(ctx.pollenStep(w, at(11), s.state, OFF).fires.length, 0);
  assert.equal(ctx.pollenStep(w, at(9, 20, 1), s.state, OFF).fires.length, 1);
  for (const x of [at(6, 30), at(20, 10), at(22, 10)]) assert.equal(ctx.pollenStep(w, x, emptyState(), OFF).fires.length, 0);
  assert.equal(ctx.pollenStep({ ...w, air: [] }, at(9), emptyState(), OFF).fires.length, 0);
  const grassy = { ...w, air: w.air.map((a) => ({ ...a, pollen: { ...a.pollen, grass: 62 } })) };
  assert.equal(ctx.pollenStep(grassy, at(9), emptyState(), OFF).fires[0].values.types, "birch, grass");
  assert.equal(plugin({ dutch: true }).ctx.pollenStep(grassy, at(9), emptyState(), OFF).fires[0].values.types, "berk, gras");
});

test("air quality poor today: fair fires nothing, poor once a day, very poor", () => {
  const { ctx } = plugin();
  const w = weather();
  const fair = ctx.airStep(w, at(9), emptyState(), OFF);
  assert.equal(fair.fires.length, 0);
  assert.equal(fair.note, "air quality: fair (AQI 40)");
  const smoggy = { ...w, air: w.air.map((a) => (a.t === START_SEC + 16 * 3600 ? { ...a, aqi: 72 } : a)) };
  const s = ctx.airStep(smoggy, at(9), emptyState(), OFF);
  assert.deepEqual(ids(s), ["air_poor_today"]);
  assert.equal(s.fires[0].values.level, "poor");
  assert.equal(ctx.airStep(smoggy, at(10), s.state, OFF).fires.length, 0);
  const worse = { ...w, air: w.air.map((a) => ({ ...a, aqi: 92 })) };
  assert.equal(plugin({ dutch: true }).ctx.airStep(worse, at(9), emptyState(), OFF).fires[0].values.level, "zeer slecht");
});

test("manifest: the three event triggers with their params and values", () => {
  assert.match(MANIFEST, /- id: rain_today\n      group: weather\n      shape: event\n[^]*?params: \[\{id: at, type: time, default: "08:00", match: plugin/);
  assert.match(MANIFEST, /- id: rain_today\n[^]*?values: \[\{id: start, type: time, label: v_start\}, \{id: forecast, type: text/);
  assert.match(MANIFEST, /- id: pollen_high_today\n[^]*?options: \[any, alder, birch, grass, mugwort, olive, ragweed\], labels: pollen_/);
  assert.match(MANIFEST, /- id: air_poor_today\n[^]*?values: \[\{id: level, type: text/);
});

// ---------------- The plugin end to end ----------------

test("registers a 15 minute timer and its events", () => {
  const h = plugin();
  assert.equal(h.timers.length, 1);
  assert.equal(h.timers[0].m, 15);
  assert.deepEqual(Object.keys(h.handlers).sort(), ["PLUGIN_STARTED", "WATCH_CONNECTION_CHANGED"]);
});

test("PLUGIN_STARTED fetches, draws and publishes the moments; the next run publishes only a change", async () => {
  const h = plugin({ now: at(9, 20), morning: "06:00" });
  await h.event("PLUGIN_STARTED");
  assert.equal(h.requests.length, 2);
  assert.equal(h.shown.length, 1);
  assert.equal(h.published.length, 1);
  assert.equal(h.published[0].id, "precipitation");
  assert.deepEqual(h.published[0].list.map((m) => m.at), [at(13, 45), at(19), at(6, 0, 1)]);
  h.later(1);
  await h.tick();
  assert.equal(h.published.length, 1, "the same spells");
  assert.equal(h.requests.length, 2, "nothing asked again within the hour");
  // A new plugin start gives them again (the app may have none).
  const again = plugin({ now: at(9, 22), store: h.store, shared: h.shared });
  await again.tick();
  assert.equal(again.published.length, 1);
});

test("two instances share the forecast and its backoff; each tells its own watch", async () => {
  const shared = {};
  const route = (url) => ok(url.includes("air-quality") ? AIR : FORECAST);
  const a = plugin({ now: at(9, 20), shared, route, morning: "06:00", watch: { id: "w1", address: null, name: "A", model: "DW-H5600" } });
  const b = plugin({ now: at(9, 20), shared, route, morning: "06:00", watch: { id: "w2", address: null, name: "B", model: "GBX-100" } });
  await a.event("PLUGIN_STARTED");
  await b.event("PLUGIN_STARTED");
  assert.equal(a.requests.length, 2);
  assert.equal(b.requests.length, 0, "the second instance uses the first one's forecast");
  assert.equal(b.condSets.length, 12);
  assert.equal(b.published.length, 1);
  assert.ok("w" in shared && "tried" in shared);
  assert.ok(!("w" in a.store) && !("w" in b.store));
  assert.ok("run" in a.store && "run" in b.store, "the schedule and what was fired stay per watch");
  const c = plugin({ now: at(11), shared, route: () => ok("", 429), watch: { id: "w1", address: null, name: "A", model: "DW-H5600" } });
  const d = plugin({ now: at(11, 15), shared, watch: { id: "w2", address: null, name: "B", model: "GBX-100" } });
  await c.tick();
  await d.tick();
  assert.equal(d.requests.length, 0);
  assert.ok(d.logs.some((l) => /rate limit/.test(l)), d.logs.join("\n"));
});

test("a tick fetches forecast and air, sets every fact with its validity, shows the page", async () => {
  const h = plugin({ now: at(9, 20), morning: "06:00" });
  await h.tick();
  assert.equal(h.requests.length, 2);
  assert.ok(h.requests[0].startsWith("https://api.open-meteo.com/v1/forecast?latitude=45&longitude=10&"));
  assert.ok(h.requests[1].startsWith("https://air-quality-api.open-meteo.com/"));
  assert.equal(h.condSets.length, 12);
  assert.equal(h.conditions.temperature.validMinutes, 60);
  assert.ok(h.conditions.temperature.value < 10);
  // Raining holds until the next quarter (09:30) plus 20 min; the start of rain until the forecast is stale plus 20 min.
  assert.deepEqual(h.conditions.rain_at, { value: at(13, 45), validMinutes: 200 });
  assert.deepEqual(h.conditions.raining, { value: false, validMinutes: 30 });
  assert.equal(h.conditions.pollen_high_olive.value, null);
  assert.equal(h.shown.length, 1);
  const list = h.shown[0].find((b) => b.type === "list");
  assert.deepEqual([...list.items.slice(0, 2).map((i) => i.trailing)], ["No", "in about 265 min"]);
  assert.ok(h.logs.some((l) => l.startsWith("facts: raining no, rain_at in 265 min,")), h.logs.join("\n"));
  assert.ok(h.logs.some((l) => l.startsWith("fetched from Open-Meteo (no kept data): 48 h, 24 quarters (0 from 15-minute models), air 48 h")));
  // The hourly run: birch pollen high today; nothing sent to the watch.
  assert.deepEqual(h.fired.map((f) => f.id), ["pollen_high_today"]);
  assert.deepEqual(JSON.parse(JSON.stringify(h.fired[0].f)), { key: "2026-04-14", values: { types: "birch" }, attrs: { kinds: ["birch"] } });
  assert.equal(h.sent.length, 0);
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
  assert.ok(h.requests[2].includes("forecast_minutely_15=9"));
  h.later(45); // 10:01: an hour old, the full forecast (it holds the steps too)
  await h.tick();
  assert.equal(h.requests.length, 5);
});

test("a tick: the rain check moves a spell's start, the moments are published again with it", async () => {
  const h = plugin({ now: at(13, 20), morning: "06:00" });
  h.shared.w = weather(at(13, 10));
  h.shared.tried = at(13, 10);
  h.shared.rain = { lat: 45, lon: 10, at: at(13, 15), quarters: [] };
  await h.tick();
  assert.equal(h.conditions.rain_at.value, at(13, 45));
  assert.equal(h.published[0].list[0].at, at(13, 45));
  h.later(15); // 13:35: the steps now say 13:30 dry, 13:45 dry, so the spell starts with the hours at 14:00
  h.route = () => ok(JSON.stringify({ utc_offset_seconds: 7200, minutely_15: { time: [hour(13) + 2700, hour(14)], precipitation: [0, 0] } }));
  await h.tick();
  assert.equal(h.published.length, 2);
  assert.equal(h.published[1].list[0].at, at(14));
  assert.equal(h.published[1].list[0].key, "spell");
  assert.equal(h.conditions.rain_at.value, at(14));
  assert.ok(h.logs.some((l) => /^facts: .*rain_at in 25 min/.test(l)), h.logs.join("\n"));
  assert.equal(h.sent.length, 0);
});

test("a tick while it is wet: the start of rain is the current spell's, the page says rain now", async () => {
  const h = plugin({ now: at(14, 50), morning: "06:00" });
  h.shared.w = weather(at(14));
  h.shared.tried = at(14);
  h.shared.rain = { lat: 45, lon: 10, at: at(14, 45), quarters: [] };
  await h.tick();
  assert.equal(h.conditions.raining.value, true);
  assert.equal(h.conditions.rain_at.value, at(13, 45));
  const list = h.shown[0].find((b) => b.type === "list");
  assert.equal(list.items[1].trailing, EN.ui_now);
  assert.ok(h.logs.some((l) => /^facts: raining yes, rain_at now,/.test(l)), h.logs.join("\n"));
});

test("rain today at each check time routines use, once a day each, tagged with its time; none without a routine", async () => {
  const h = plugin({ now: at(8, 5) });
  await h.tick();
  assert.deepEqual(h.fired.filter((f) => f.id === "rain_today").map((f) => JSON.parse(JSON.stringify(f.f))),
    [{ key: "2026-04-14@08:00", values: { start: at(14), forecast: "Rain 14:00 to 17:00" }, attrs: { at: ["08:00"] } }]);
  h.later(15);
  await h.tick();
  assert.equal(h.fired.filter((f) => f.id === "rain_today").length, 1);
  const two = plugin({ now: at(7, 5), uses: [{ at: "07:00" }, { at: "08:00" }, { at: "07:00" }] });
  await two.tick();
  two.later(60);
  await two.tick();
  assert.deepEqual(two.fired.filter((f) => f.id === "rain_today").map((f) => f.f.attrs.at[0]), ["07:00", "08:00"]);
  const none = plugin({ now: at(8, 5), uses: [] });
  await none.tick();
  assert.equal(none.fired.filter((f) => f.id === "rain_today").length, 0);
  const unset = plugin({ now: at(8, 5), uses: [{}] });
  await unset.tick();
  assert.equal(unset.fired.filter((f) => f.id === "rain_today")[0].f.attrs.at[0], "08:00");
});

test("a refused fire is logged and the run goes on", async () => {
  const h = plugin({ now: at(9, 20), morning: "06:00" });
  h.ctx.triggers.fire = () => { throw new Error("triggers.fire: plugin off"); };
  await h.tick();
  assert.ok(h.logs.includes("trigger pollen_high_today refused: triggers.fire: plugin off"), h.logs.join("\n"));
  assert.equal(h.store.state.pollenDay, "2026-04-14");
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
  assert.equal(h.published.length, 0);
  assert.ok(h.shown[0].some((b) => b.type === "note" && b.tone === "warn"));
  h.later(5);
  await h.tick();
  assert.equal(h.requests.length, 1);
  assert.ok(h.logs.some((l) => l.startsWith("not asked (no kept data), last ask under 10 min ago")));
  h.later(6);
  h.route = (url) => ok(url.includes("air-quality") ? AIR : FORECAST);
  await h.tick();
  assert.equal(h.requests.length, 3);
  assert.equal(typeof h.conditions.temperature.value, "number");
  noCoordinates(h);
});

test("service down with kept data: the kept forecast is used while it is fresh", async () => {
  const h = plugin({ now: at(10, 5) });
  h.shared.w = weather(at(9));
  h.shared.tried = at(9);
  h.route = () => { throw new Error("connect failed to https://api.open-meteo.com/v1/forecast?latitude=45&longitude=10"); };
  await h.tick();
  assert.ok(h.logs.some((l) => l === "forecast failed: no answer (kept data 65 min old), using kept data 65 min old"));
  assert.equal(h.conditions.temperature.value, 10);
  assert.equal(h.conditions.temperature.validMinutes, 75);
  noCoordinates(h);
});

test("an hourly fact holds 20 min past its hour, so a run after the hour renews it before it runs out", async () => {
  const h = plugin({ now: at(9, 50), morning: "06:00" });
  await h.tick();
  assert.equal(h.conditions.temperature.validMinutes, 30); // 10:20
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

test("no location: nothing asked, facts unknown, the page says why", async () => {
  const h = plugin({ now: at(9, 20), location: null });
  await h.tick();
  assert.equal(h.requests.length, 0);
  assert.ok(h.logs.includes("no phone location, no kept data"));
  assert.ok(Object.values(h.conditions).every((c) => c.value === null));
  assert.ok(h.shown[0].some((b) => b.type === "note" && b.text === EN.ui_no_location));
  const k = plugin({ now: at(9, 20), location: null });
  k.shared.w = weather(at(9));
  await k.tick();
  assert.equal(k.requests.length, 0);
  assert.equal(typeof k.conditions.temperature.value, "number");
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
  assert.equal(h.conditions.rain_at.value, at(13, 45));
});

test("strings: EN and NL have the same keys and placeholders; every key the manifest names exists; no banned words or long dashes", () => {
  assert.deepEqual(Object.keys(EN).sort(), Object.keys(NL).sort());
  const ph = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
  for (const k of Object.keys(EN)) assert.equal(ph(NL[k]), ph(EN[k]), k);
  for (const [k, v] of Object.entries({ ...EN, ...Object.fromEntries(Object.entries(NL).map(([a, b]) => ["nl." + a, b])) })) {
    assert.ok(!/provider|\bsources?\b|\bfacts?\b|automation|\u2014/i.test(v), k + ": " + v);
  }
  for (const m of MANIFEST.matchAll(/\b(?:name|sentence|notSentence|line|notLine|label|title|about): (\w+)/g)) if (m[1] !== "Weather" && m[1] !== "Home") assert.ok(m[1] in EN, m[1]);
  for (const m of MANIFEST.matchAll(/\b(?:title|text): (sg_\w+)/g)) assert.ok(m[1] in EN, m[1]);
  assert.ok(!/\u2014/.test(code + MANIFEST + fs.readFileSync(new URL("README.md", dir), "utf8")));
});

// ---------------- Time: the app stops a call over 200 ms on the phone (facts.set is a write there) ----------------

test("only changed facts are set again; the first run after a start sets every one", async () => {
  const h = plugin({ now: at(9, 20), morning: "06:00" });
  await h.tick();
  assert.equal(h.condSets.length, 12);
  h.later(5); // 09:25: nothing changed (the start of rain is a time, no countdown)
  await h.tick();
  assert.deepEqual(h.condSets.slice(12), []);
  h.later(15); // 09:40: raining (held to 09:50) is extended, the hourly ones end at 10:20 anyway
  await h.tick();
  assert.deepEqual(h.condSets.slice(12), ["raining"]);
  const again = plugin({ now: at(9, 45), store: h.store, shared: h.shared, morning: "06:00" });
  await again.tick();
  assert.equal(again.condSets.length, 12);
});

test("at most 4 facts a call and for 50 ms; the rest a second later, in calls of their own", async () => {
  const h = plugin({ now: at(9, 20), morning: "06:00" });
  h.timers[0].fn();
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  assert.equal(h.condSets.length, 4);
  assert.equal(h.delays.length, 1);
  assert.equal(h.delays[0].ms, 1000);
  h.delays.shift().fn();
  assert.equal(h.condSets.length, 8);
  // A slow app (20 ms a set): 3 a call.
  h.ctx.facts.set = (id) => { h.condSets.push(id); h.now += 20; };
  h.delays.shift().fn();
  assert.equal(h.condSets.length, 11);
  await h.settle();
  assert.equal(h.condSets.length, 12);
  assert.equal(new Set(h.condSets).size, 12);
});

test("a run on a full Open-Meteo answer is quick (well under the phone's 200 ms)", async () => {
  const forecast = fs.readFileSync(new URL("fixtures/full-forecast.json", import.meta.url), "utf8");
  const air = fs.readFileSync(new URL("fixtures/full-air.json", import.meta.url), "utf8");
  const start = JSON.parse(forecast).minutely_15.time[0] * 1000;
  const three = threeModels(forecast);
  const times = [];
  for (let i = 0; i < 5; i++) {
    const h = plugin({ now: start + 5 * 60000, route: (url) => ok(url.includes("air-quality") ? air : three), morning: "00:00" });
    const t0 = performance.now();
    await h.tick();
    times.push(performance.now() - t0);
    assert.ok(h.logs.some((l) => l.startsWith("fetched from Open-Meteo")), h.logs.join("\n"));
    assert.equal(h.condSets.length, 12);
  }
  assert.ok(Math.max(...times) < 40, times.map((t) => t.toFixed(1)).join(", ") + " ms");
});

// ---------------- Rain steps from the 15-minute models ----------------

const ICON = "dwd_icon_d2", AROME = "meteofrance_arome_france_hd_15min";
// A one-model answer as Open-Meteo gives it for three models: every value by model, here all the same.
function threeModels(text) {
  const o = JSON.parse(text);
  for (const g of ["hourly", "minutely_15"]) {
    const out = { time: o[g].time };
    for (const m of ["best_match", ICON, AROME]) for (const k of Object.keys(o[g])) if (k !== "time") out[k + "_" + m] = o[g][k];
    o[g] = out;
  }
  return JSON.stringify(o);
}
// A made-up answer from the quarter [from]: each list the steps (mm) after it, models left out as Open-Meteo does.
function steps(from, { best, icon, arome }) {
  const n = Math.max(...[best, icon, arome].map((a) => (a ? a.length : 0)));
  const fill = (a) => Array.from({ length: n + 1 }, (_, i) => (i === 0 ? 0 : a[i - 1] ?? null));
  const q = { time: Array.from({ length: n + 1 }, (_, i) => from / 1000 + i * 900) };
  if (!icon && !arome) q.precipitation = fill(best);
  else {
    q.precipitation_best_match = fill(best);
    if (icon) q["precipitation_" + ICON] = fill(icon);
    if (arome) q["precipitation_" + AROME] = fill(arome);
  }
  const h0 = Math.floor(from / 3600000) * 3600, time = Array.from({ length: 49 }, (_, i) => h0 + i * 3600);
  const s = icon || arome ? "_best_match" : "";
  return JSON.stringify({ utc_offset_seconds: OFF, minutely_15: q, hourly: { time, ["precipitation" + s]: time.map(() => 0), ["precipitation_probability" + s]: time.map(() => 0), ["temperature_2m" + s]: time.map(() => 8) } });
}
const wetFrom = (ctx, text, now) => { const f = ctx.parseForecast(text); return [...ctx.spellMoments({ lat: 45, lon: 10, at: now, off: OFF, hours: f.hours, quarters: f.quarters, air: [] }, now)].map((m) => [m.at, m.end]); };
const SPLIT = [0, 0, 0, 0, 0.63, 0.63, 0.63, 0.63, 0, 0, 0, 0];

test("rain models: both requests name them, in one request each", () => {
  const { ctx } = plugin();
  for (const u of [ctx.forecastUrl({ lat: 45, lon: 10 }), ctx.rainUrl({ lat: 45, lon: 10 })]) assert.ok(u.endsWith("&models=best_match," + ICON + "," + AROME), u);
  assert.ok(!ctx.rainUrl({ lat: 45, lon: 10 }, "").includes("models"));
});

test("rain models: a step is named by its end, so rain in the step 10:15 starts at 10:00", () => {
  const { ctx } = plugin();
  const q = ctx.parseQuarters({ minutely_15: { time: [hour(10), hour(10) + 900], precipitation: [0, 0.4] } });
  assert.deepEqual([...q].map((x) => ({ ...x })), [{ t: hour(10) - 900, mm: 0 }, { t: hour(10), mm: 0.4 }]);
  const f = ctx.parseForecast(JSON.stringify({ hourly: { time: [hour(9), hour(10), hour(11)], precipitation: [0, 0, 2], snowfall: [0, 0, 1], weather_code: [3, 3, 96], temperature_2m: [5, 6, 7] } }));
  assert.deepEqual([...f.hours].map((x) => [x.t, x.mm, x.snow, x.code, x.temp].join()), [[hour(9), 0, 0, 3, 5].join(), [hour(10), 2, 1, 96, 6].join()]);
});

test("rain models: the mean of the two, from 0.1 mm; real steps give the quarter, split hours the hour", () => {
  const { ctx } = plugin();
  const from = (o) => wetFrom(ctx, steps(at(9), { best: SPLIT, ...o }), at(9));
  assert.deepEqual(from({}), [[at(10), at(11)]], "only hours: the hour");
  assert.deepEqual(from({ icon: [0, 0, 0.1, 0.4, 0.3, 0, 0, 0, 0, 0, 0, 0], arome: [0, 0, 0, 0.2, 0.5, 0.1, 0, 0, 0, 0, 0, 0] }), [[at(9, 45), at(10, 15)]]);
  assert.deepEqual(from({ icon: [0, 0, 0.1, 0.1, 0, 0, 0, 0, 0, 0, 0, 0], arome: Array(12).fill(0) }), [], "0.05 mm is dry");
  assert.deepEqual(from({ icon: [0, 0.1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], arome: [0, 0.1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }), [[at(9, 15), at(9, 30)]]);
});

test("rain models: one missing, or null for some or all steps", () => {
  const { ctx } = plugin();
  const own = [0, 0.2, 0.2, 0, 0, 0, 0, 0, 0, 0, 0, 0], none = Array(12).fill(null);
  const from = (o) => wetFrom(ctx, steps(at(9), { best: SPLIT, ...o }), at(9));
  for (const o of [{ icon: own }, { arome: own }, { icon: own, arome: none }, { icon: none, arome: own }]) assert.deepEqual(from(o), [[at(9, 15), at(9, 45)]], JSON.stringify(o));
  assert.deepEqual(from({ icon: none, arome: none }), [[at(10), at(11)]], "best_match");
  // AROME ends after some steps: ICON goes on alone.
  assert.deepEqual(from({ icon: [0, 0, 0, 0, 0, 0, 0.1, 0.1, 0, 0, 0, 0], arome: [0, 0, 0, 0] }), [[at(10, 30), at(11)]]);
});

test("rain models: another model in the next run gives no second message for the same rain", async () => {
  const h = plugin({ uses: [] });
  const run = async (now, o) => { h.now = now; const q = Math.floor(now / 900000) * 900000; h.route = (url) => ok(url.includes("air-quality") ? AIR : steps(q, o)); await h.tick(); };
  const ahead = () => brief(h.published[h.published.length - 1].list);
  const pad = (a) => [...a, ...Array(24 - a.length).fill(0)];
  await run(at(9, 46), { best: pad([0, 0.5, 0.5, 0.5, 0.5]) });
  assert.deepEqual(ahead(), [["spell", "rain", at(10), at(11)]]);
  // The models come back with their own start: one spell, the same key, moved less than the app's 90 min.
  await run(at(10, 1), { best: pad([0.5, 0.5, 0.5, 0.5]), icon: pad([0, 0, 0.3, 0.3]), arome: pad([0, 0, 0.3]) });
  assert.deepEqual(ahead(), [["spell", "rain", at(10, 30), at(11)]]);
  await run(at(10, 31), { best: pad([0.5, 0.5]), icon: pad([0.3, 0.3]), arome: pad([0.3]) });
  assert.deepEqual(ahead(), []);
  assert.equal(h.conditions.raining.value, true);
  // Without AROME dry now and wet again at 11:15, then best_match alone from 11:00: the rain it was.
  await run(at(10, 47), { best: pad([0.5]), icon: pad([0, 0, 0.3, 0.3]) });
  assert.deepEqual(ahead(), []);
  await run(at(10, 50), { best: pad([0, 0.5, 0.5, 0.5, 0.5]) });
  await run(at(11, 1), { best: pad([0, 0.5, 0.5, 0.5]) });
  assert.deepEqual(ahead(), []);
});

test("rain models: refused (HTTP 400) is one failed request, then best_match alone for a day", async () => {
  const answer = (url) => (url.includes("air-quality") ? ok(AIR) : url.includes("&models=") ? ok('{"error":true,"reason":"Invalid value"}', 400) : ok(FORECAST));
  const h = plugin({ now: at(9, 1), route: answer });
  await h.tick();
  assert.equal(h.requests.length, 1);
  assert.ok(h.logs.some((l) => l.startsWith("forecast failed: HTTP 400, the next request is without")), h.logs.join("\n"));
  h.later(15);
  await h.tick();
  assert.equal(h.requests.length, 3);
  assert.equal(h.conditions.rain_at.value, at(13, 45));
  h.later(15);
  await h.tick();
  assert.ok(!h.requests[3].includes("models"));
  // The small request refused: the kept steps stay, the next one is without the models.
  const r = plugin({ now: at(9, 1) });
  await r.tick();
  r.route = answer;
  r.later(15);
  await r.tick();
  assert.equal(r.requests.length, 3);
  assert.equal(r.conditions.rain_at.value, at(13, 45));
  r.later(15);
  await r.tick();
  assert.ok(!r.requests[3].includes("models"));
  assert.equal(r.ctx.modelsNow(at(9, 15, 1)), "");
  assert.ok(r.ctx.modelsNow(at(9, 16, 1)).includes(ICON));
});

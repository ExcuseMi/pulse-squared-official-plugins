// node --test test/*.test.mjs  (runs calories/index.js in a vm with stubs of the app's plugin API)
// Made-up days and foods only.
process.env.TZ = "UTC";
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const dir = new URL("../calories/", import.meta.url);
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
const NOW = Date.parse(DAY + "T13:00:00Z");

function plugin(opts = {}) {
  const unit = opts.unit ?? "kcal";
  const h = { now: opts.now ?? NOW, store: opts.store ?? {}, timers: [], handlers: {}, food: opts.food ?? [], days: opts.days ?? [],
    shown: [], logs: [], notified: [], fetched: [], answer: opts.answer };
  class FakeDate extends Date {
    constructor(...a) { if (a.length) super(...a); else super(h.now); }
    static now() { return h.now; }
  }
  let next = 1;
  const ctx = {
    Date: FakeDate,
    settings: { goal_mode: "g_fixed", goal: 2000, deficit: 500, reminder: false, ...(opts.settings || {}) },
    locale: { units: { energy: unit } },
    storage: {
      get: (k) => (k in h.store ? JSON.parse(JSON.stringify(h.store[k])) : undefined),
      set: (k, v) => { h.store[k] = JSON.parse(JSON.stringify(v)); },
      remove: (k) => { delete h.store[k]; },
    },
    t: (k, args) => String(EN[k] ?? k).replace(/\{(\w+)\}/g, (_, a) => String(args?.[a])),
    format: {
      time: (ms) => new Date(ms).toISOString().slice(11, 16), number: (n) => String(n),
      energy: (k) => (unit === "kj" ? Math.round(k * 4.184) + " kJ" : k + " kcal"),
    },
    log: (s) => h.logs.push(s),
    context: () => ({ watches: [{ id: "w1", name: "Watch", connected: true, values: opts.burned === undefined ? {} : { "health.kcal_today": opts.burned } }] }),
    history: async (kind, r) => {
      if (kind === "days") return h.days.filter((d) => d.date >= r.from && d.date <= r.to);
      if (kind === "food") return h.food.filter((e) => { const d = new Date(e.time).toISOString().slice(0, 10); return d >= r.from && d <= r.to; });
      throw new Error("no " + kind);
    },
    food: {
      add: async (e) => { const id = "f" + next++; h.food.push({ id, ...e }); return id; },
      remove: async (id) => { h.food = h.food.filter((e) => e.id !== id); },
    },
    fetch: async (url, o) => {
      h.fetched.push({ url, agent: o.headers["User-Agent"] });
      if (h.answer instanceof Error) throw h.answer;
      const a = h.answer || { status: 404 };
      return { status: a.status, ok: a.status === 200, json: async () => a.body };
    },
    phone: { notify: (title, text) => h.notified.push({ title, text }) },
    ui: { show: (b, o) => h.shown.push({ blocks: b, ...o }) },
    every: (m, fn) => h.timers.push({ m, fn }),
    at: (time, fn) => h.timers.push({ time, fn }),
    on: (k, fn) => { h.handlers[k] = fn; },
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  h.fire = (k, e) => h.handlers[k](e || {});
  h.last = () => h.shown[h.shown.length - 1].blocks;
  h.block = (id) => h.last().find((b) => b.id === id || b.type === id);
  return h;
}

const PRODUCT = { status: 1, product: { product_name: "Oat biscuits", brands: "Brand A, Brand B", nutriments: { "energy-kcal_100g": 450 }, serving_quantity: 25 } };

test("the page: left today against the fixed goal, eaten and burned, shown on Today", async () => {
  const h = plugin({ burned: 1800, food: [{ id: "a", time: NOW - 3600000, kcal: 600, name: "Soup" }] });
  await h.timers.find((x) => x.m === 15).fn();
  const v = h.block("value");
  assert.equal(v.label, "Left today");
  assert.equal(v.value, "1400");
  assert.equal(v.sub, "Eaten 600 kcal · burned 1800 kcal");
  assert.equal(h.shown[0].today, true);
  assert.equal(h.block("meter").value, 600);
  assert.equal(h.block("meter").max, 2000);
  const chart = h.block("chart");
  assert.equal(chart.series[0].points.length, 30);
  assert.equal(chart.series[0].points[29].y, 600);
  assert.equal(chart.series[1].points[29].y, 1800);
  assert.equal(chart.goal.y, 2000);
  assert.equal(h.block("today").items[0].title, "Soup");
});

test("over the goal; no burned yet says so", async () => {
  const h = plugin({ food: [{ id: "a", time: NOW, kcal: 2300 }] });
  await h.fire("WATCH_VALUES_CHANGED");
  assert.equal(h.block("value").label, "Over today");
  assert.equal(h.block("value").value, "300");
  assert.equal(h.block("value").sub, "Eaten 2300 kcal · burned not read yet");
});

test("goal from burned minus the margin, the fixed goal until the watch has a value, no goal line", async () => {
  const h = plugin({ burned: 2400, settings: { goal_mode: "g_burned", deficit: 400 } });
  await h.fire("WATCH_VALUES_CHANGED");
  assert.equal(h.block("meter").max, 2000);
  assert.equal(h.block("chart").goal, undefined);
  const g = plugin({ settings: { goal_mode: "g_burned", goal: 1800 } });
  await g.fire("WATCH_VALUES_CHANGED");
  assert.equal(g.block("meter").max, 1800);
});

test("burned falls back to today's day record", async () => {
  const h = plugin({ days: [{ date: DAY, kcal: 1500 }] });
  await h.fire("WATCH_VALUES_CHANGED");
  assert.match(h.block("value").sub, /burned 1500 kcal/);
});

test("quick add with a name: one entry in the app's food data, remembered, one tap adds it again", async () => {
  const h = plugin();
  await h.fire("ui:input", { id: "name", value: "  Apple " });
  assert.equal(h.block("name").value, "Apple");
  await h.fire("ui:input", { id: "quick", value: 80 });
  assert.equal(h.food.length, 1);
  assert.deepEqual({ ...h.food[0], id: undefined }, { id: undefined, time: NOW, kcal: 80, name: "Apple" });
  assert.equal(h.block("name").value, "", "the name is used once");
  const row = h.block("recent").items[0];
  assert.equal(row.title, "Apple");
  await h.fire("ui:item", { list: "recent", id: row.id });
  assert.equal(h.food.length, 2);
  assert.equal(h.block("often").items[0].title, "Apple", "twice: under Often");
  assert.equal(h.block("recent"), undefined, "and not twice on the page");
  await h.fire("ui:item", { list: "often", id: row.id, action: "forget" });
  assert.equal(h.block("often"), undefined);
});

test("quick add without a name is not remembered; remove takes the entry out", async () => {
  const h = plugin();
  await h.fire("ui:input", { id: "quick", value: 250 });
  assert.equal(h.food[0].name, undefined);
  assert.equal(h.block("recent"), undefined);
  await h.fire("ui:item", { list: "today", id: h.food[0].id, action: "remove" });
  assert.equal(h.food.length, 0);
});

test("kJ: the page shows and takes kJ, entries stay in kcal", async () => {
  const h = plugin({ unit: "kj", burned: 1000 });
  await h.fire("ui:input", { id: "quick", value: 1046 });
  assert.equal(h.food[0].kcal, 250);
  assert.equal(h.block("value").unit, "kj");
  assert.equal(h.block("value").value, String(Math.round(1750 * 4.184)));
  assert.equal(h.block("chart").series[1].points[29].y, 4184);
  assert.equal(h.block("quick").max, Math.round(5000 * 4.184));
});

test("barcode: the product at Open Food Facts, a portion adds its grams; cached after the first look-up", async () => {
  const h = plugin({ answer: { status: 200, body: PRODUCT } });
  await h.fire("ui:scan", { id: "barcode", value: "8712345678906", format: "ean13" });
  assert.match(h.fetched[0].url, /^https:\/\/world\.openfoodfacts\.org\/api\/v2\/product\/8712345678906\.json/);
  assert.match(h.fetched[0].agent, /^PulseSquared-calories\/0\.1\.0 \(https:/);
  assert.equal(h.last().find((b) => b.type === "text").text, "Oat biscuits, Brand A: 450 kcal per 100 g");
  assert.deepEqual([...h.block("portion").options.map((o) => o.id)], ["serving", "g100"]);
  await h.fire("ui:choice", { id: "portion", value: "serving" });
  assert.deepEqual({ kcal: h.food[0].kcal, amount: h.food[0].amount, unit: h.food[0].unit }, { kcal: 113, amount: 25, unit: "g" });
  assert.equal(h.block("portion"), undefined);
  await h.fire("ui:scan", { id: "barcode", value: "8712345678906", format: "ean13" });
  assert.equal(h.fetched.length, 1);
  await h.fire("ui:input", { id: "grams", value: 40 });
  assert.equal(h.food[1].kcal, 180);
  assert.equal(h.block("often").items[0].sub, "40 g");
});

test("barcode: kJ only is turned into kcal; implausible energy, not found and no answer give a note", async () => {
  const kj = plugin({ answer: { status: 200, body: { status: 1, product: { product_name: "Juice", nutriments: { "energy-kj_100g": 184 } } } } });
  await kj.fire("ui:scan", { value: "12345670" });
  assert.equal(kj.store["pending"].kcal100, 44);
  assert.deepEqual([...kj.block("portion").options.map((o) => o.id)], ["g100"]);

  const odd = plugin({ answer: { status: 200, body: { status: 1, product: { product_name: "X", nutriments: { "energy-kcal_100g": 3700 } } } } });
  await odd.fire("ui:scan", { value: "12345670" });
  assert.equal(odd.store["pending"], undefined);
  assert.equal(odd.last().find((b) => b.type === "note").text, EN.not_found);

  const none = plugin();
  await none.fire("ui:scan", { value: "12345670" });
  assert.equal(none.last().find((b) => b.type === "note").text, EN.not_found);

  const off = plugin({ answer: new Error("offline") });
  await off.fire("ui:scan", { value: "12345670" });
  assert.equal(off.last().find((b) => b.type === "note").text, EN.lookup_failed);
  assert.equal(off.store["off:12345670"], undefined, "a failure is not cached");
  await off.fire("ui:button", { id: "cancel" });
  assert.equal(off.last().filter((b) => b.type === "note").length, 1, "only the about line left");
});

test("week average: the 7 days before today that have entries", async () => {
  const days = [{ date: "2026-03-02", eatenKcal: 5000 }, { date: "2026-03-03", eatenKcal: 1800 }, { date: "2026-03-09", eatenKcal: 2200 }, { date: DAY, eatenKcal: 100 }];
  const h = plugin({ days });
  await h.fire("WATCH_VALUES_CHANGED");
  assert.equal(h.last().find((b) => b.type === "note").text, "Eaten per day, last 7 days: 2000 kcal");
});

test("reminder at 20:00 only when on and nothing entered", async () => {
  const at20 = (h) => h.timers.find((x) => x.time === "20:00").fn();
  const off = plugin();
  await at20(off);
  assert.equal(off.notified.length, 0);
  const on = plugin({ settings: { reminder: true } });
  await at20(on);
  assert.deepEqual(on.notified.map((n) => ({ ...n })), [{ title: "Calories", text: "Nothing entered today yet" }]);
  const ate = plugin({ settings: { reminder: true }, food: [{ id: "a", time: NOW, kcal: 300 }] });
  await at20(ate);
  assert.equal(ate.notified.length, 0);
});

test("logs carry no food names", async () => {
  const h = plugin({ answer: { status: 200, body: PRODUCT } });
  await h.fire("ui:input", { id: "name", value: "Apple" });
  await h.fire("ui:input", { id: "quick", value: 80 });
  await h.fire("ui:scan", { value: "8712345678906" });
  assert.ok(h.logs.length >= 2);
  assert.ok(!h.logs.some((l) => /Apple|Oat|8712345678906/.test(l)), h.logs.join("\n"));
});

test("strings: EN and NL have the same keys, every t() key and setting label exists, no dashes as punctuation", () => {
  assert.deepEqual(Object.keys(NL).sort(), Object.keys(EN).sort());
  const used = [...code.matchAll(/\bt\("(\w+)"/g)].map((m) => m[1]);
  for (const k of used) assert.ok(k in EN, k);
  for (const m of MANIFEST.matchAll(/^    (?:label|description|default): (\w+)$/gm)) if (!/^\d+$|^(true|false)$/.test(m[1])) assert.ok(m[1] in EN, m[1]);
  for (const k of ["not_found", "lookup_failed"]) assert.ok(k in EN);
  assert.ok(!/\u2014|\u2013/.test(MANIFEST + code));
});

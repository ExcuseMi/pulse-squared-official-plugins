// node --test test/*.test.mjs  (runs calories/index.js in a vm with stubs of the app's plugin API)
// Made-up days and foods only. Every test runs in UTC and in Europe/Amsterdam; the day tests also on both clock
// changes there. The stubs refuse what the app refuses (FoodBook: a name over 100, another plugin's entry; JsUi: a
// blank text, a repeated id) and can be told to fail.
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

// The shipped defaults of manifest.yaml settings.
const DEFAULTS = (() => {
  const out = {};
  let key = null;
  for (const line of MANIFEST.split("\n")) {
    let m = /^  - key: (\w+)$/.exec(line);
    if (m) { key = m[1]; continue; }
    m = /^    default: (.+)$/.exec(line);
    if (m && key) out[key] = /^\d+$/.test(m[1]) ? Number(m[1]) : m[1] === "true" ? true : m[1] === "false" ? false : m[1];
  }
  return out;
})();

const ZONES = ["UTC", "Europe/Amsterdam"];
const pad = (n) => String(n).padStart(2, "0");
const dayOf = (ms) => { const d = new Date(ms); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };
const isoLocal = (ms) => { const d = new Date(ms); return dayOf(ms) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":00"; };
const local = (s) => new Date(s).getTime(); // wall time in the zone of the test
const DAY = "2026-03-10";
const noon = () => local(DAY + "T13:00:00");

function plugin(opts = {}) {
  const unit = opts.unit ?? "kcal";
  const now = opts.now ?? noon();
  const h = { now, store: opts.store ?? {}, shared: opts.shared ?? {}, timers: [], handlers: {}, food: opts.food ?? [], days: opts.days ?? [],
    shown: [], logs: [], facts: [], fetched: [], answer: opts.answer, refuse: opts.refuse ?? {} };
  class FakeDate extends Date {
    constructor(...a) { if (a.length) super(...a); else super(h.now); }
    static now() { return h.now; }
  }
  let next = 1;
  const values = opts.values ?? (opts.burned === undefined ? {} : { "health.kcal_today": opts.burned, "health.recorded_at": isoLocal(now - 600000) });
  const blank = (s) => typeof s !== "string" || !s.trim();
  const self = opts.pluginId ?? "js:calories";
  // As JsStorage: an instance's own store, and storage.shared one store of all instances (pass the same opts.shared).
  const store = (o) => ({
    get: (k) => (k in o ? JSON.parse(JSON.stringify(o[k])) : undefined),
    set: (k, v) => { o[k] = JSON.parse(JSON.stringify(v)); },
    remove: (k) => { delete o[k]; },
    keys: () => Object.keys(o),
  });
  const ctx = {
    Date: FakeDate,
    settings: { ...DEFAULTS, ...(opts.settings || {}) },
    locale: { units: { energy: unit } },
    storage: { ...store(h.store), shared: store(h.shared) },
    plugin: Object.freeze({ id: self, version: /^version: (.+)$/m.exec(MANIFEST)[1], watch: opts.watch ?? null }),
    t: (k, args) => String(EN[k] ?? k).replace(/\{(\w+)\}/g, (_, a) => String(args?.[a])),
    format: {
      time: (ms) => isoLocal(ms).slice(11, 16), number: (n) => String(n),
      energy: (k) => (unit === "kj" ? Math.round(k * 4.184) + " kJ" : k + " kcal"),
    },
    log: (s) => h.logs.push(s),
    context: () => ({ watches: opts.watches ?? [{ id: "w1", name: "Watch", connected: true, values }] }),
    history: async (kind, r) => {
      await null;
      if (h.refuse.history) throw new Error("history: refused");
      if (kind === "days") return h.days.filter((d) => d.date >= r.from && d.date <= r.to);
      if (kind === "food") return h.food.filter((e) => dayOf(e.time) >= r.from && dayOf(e.time) <= r.to);
      throw new Error("no " + kind);
    },
    food: { // as FoodBook: name at most 100, kcal 0 to 20000, only the writer removes
      add: async (e) => {
        await null;
        if (h.refuse.add) throw new Error("food: refused");
        if (e.name !== undefined && (blank(e.name) || e.name.length > 100)) throw new Error("food: a name of 1 to 100 characters");
        if (!(e.kcal >= 0 && e.kcal <= 20000)) throw new Error("food: kcal 0 to 20000");
        const id = "f" + next++; h.food.push({ id, plugin: self, ...e }); return id;
      },
      remove: async (id) => {
        await null;
        const e = h.food.find((x) => x.id === id);
        if (h.refuse.remove || !e || e.plugin !== self) throw new Error("food: no food entry " + id + " of this plugin");
        h.food = h.food.filter((x) => x.id !== id);
      },
    },
    fetch: async (url, o) => {
      await null;
      h.fetched.push({ url, agent: o.headers["User-Agent"] });
      if (h.answer instanceof Error) throw h.answer;
      const a = h.answer || { status: 404 };
      return { status: a.status, ok: a.status === 200, json: async () => a.body };
    },
    // spi 0.5.0: typed facts for routines (no phone.notify any more).
    facts: { set: (id, value, o) => { if (h.refuse.facts) throw new Error("facts: refused"); h.facts.push({ id, value, ...(o || {}) }); } },
    ui: { show: (b, o) => { // as JsUi: no blank text, ids unique
      const ids = new Set();
      for (const blk of b) {
        if (blk.id) { assert.ok(!ids.has(blk.id), "ui.show: id " + blk.id + " twice"); ids.add(blk.id); }
        for (const f of ["label", "text"]) if (f in blk) assert.ok(!blank(blk[f]), "ui.show: " + blk.type + " " + f + " blank");
        for (const it of blk.items || []) assert.ok(!blank(it.title), "ui.show: list " + blk.id + ": title a text");
      }
      h.shown.push({ blocks: b, ...o });
    } },
    every: (m, fn) => h.timers.push({ m, fn }),
    at: (time, fn) => h.timers.push({ time, fn }),
    on: (k, fn) => { h.handlers[k] = fn; },
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  h.ctx = ctx;
  h.fire = (k, e) => h.handlers[k](e || {});
  h.render = () => h.fire("PLUGIN_STARTED");
  h.last = () => h.shown[h.shown.length - 1].blocks;
  h.block = (id) => h.last().find((b) => b.id === id || b.type === id);
  h.note = () => h.last().filter((b) => b.type === "note").map((b) => b.text);
  return h;
}

// A test run once per zone.
function zoned(name, fn, zones = ZONES) {
  for (const z of zones) test(name + " [" + z + "]", async () => { process.env.TZ = z; await fn(); });
}

const PRODUCT = { status: 1, product: { product_name: "Oat biscuits", brands: "Brand A, Brand B", nutriments: { "energy-kcal_100g": 450 }, serving_quantity: 25 } };
const product = (p) => ({ status: 200, body: { status: 1, product: p } });

zoned("the page: left today against the fixed goal, eaten and burned, shown on Today", async () => {
  const h = plugin({ burned: 1800, food: [{ id: "a", plugin: "js:calories", time: noon() - 3600000, kcal: 600, name: "Soup" }] });
  await h.render();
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

zoned("over the goal; no burned yet says so", async () => {
  const h = plugin({ food: [{ id: "a", plugin: "js:calories", time: noon(), kcal: 2300 }] });
  await h.fire("WATCH_VALUES_CHANGED");
  assert.equal(h.block("value").label, "Over today");
  assert.equal(h.block("value").value, "300");
  assert.equal(h.block("value").sub, "Eaten 2300 kcal · burned not read yet");
});

// R6: numbers that differ from the fixed goal.
zoned("goal from burned minus the margin, the fixed goal until anything is known, no goal line", async () => {
  const h = plugin({ burned: 2400, settings: { goal_mode: "g_burned", deficit: 300 } });
  await h.render();
  assert.equal(h.block("meter").max, 2100);
  assert.equal(h.block("value").value, "2100");
  assert.equal(h.block("value").label, "Left today");
  assert.equal(h.block("chart").goal, undefined);
  const g = plugin({ settings: { goal_mode: "g_burned", goal: 1800 } });
  await g.render();
  assert.equal(g.block("meter").max, 1800);
});

// R1: in the morning the day's burned is at least the last 7 days' average.
zoned("goal from burned in the morning: breakfast is not over", async () => {
  const now = local("2026-06-10T08:00:00");
  const days = ["2026-06-03", "2026-06-05", "2026-06-09"].map((date) => ({ date, kcal: 2500 }));
  days.push({ date: "2026-06-02", kcal: 9000 }); // 8 days back: not counted
  const h = plugin({ now, burned: 450, days, settings: { goal_mode: "g_burned" },
    food: [{ id: "a", plugin: "js:calories", time: now - 1000, kcal: 400 }] });
  await h.render();
  assert.equal(h.block("value").label, "Left today");
  assert.equal(h.block("value").value, "1600");
  assert.equal(h.block("meter").label, "Eaten of 2000 kcal");
  assert.equal(h.block("value").sub, "Eaten 400 kcal · burned 450 kcal", "the sub still says burned so far");
  const late = plugin({ now: local("2026-06-10T21:00:00"), burned: 3100, days, settings: { goal_mode: "g_burned" } });
  await late.render();
  assert.equal(late.block("meter").max, 2600, "burned so far once it is above the average");
});

// 0.4.28: a missing health.kcal_today is "not read yet" (never 0, never another record).
zoned("no kcal_today: burned not read yet, also with a day record of today", async () => {
  const h = plugin({ days: [{ date: DAY, kcal: 1500 }] });
  await h.render();
  assert.equal(h.block("value").sub, "Eaten 0 kcal · burned not read yet");
  assert.equal(h.block("chart").series[1].points[29].y, null);
});

// 0.4.28: several watches at once, burned is this instance's watch's (plugin.watch), not the connected one's.
zoned("burned of this instance's watch", async () => {
  const watches = [{ id: "w1", connected: true, values: { "health.kcal_today": 900 } }, { id: "w2", connected: false, values: { "health.kcal_today": 1700 } }];
  const h = plugin({ watches, watch: { id: "w2", address: null, name: "Second", model: "DW-H5600" } });
  await h.render();
  assert.match(h.block("value").sub, /burned 1700 kcal/);
});

// 0.4.28: the page draws when the plugin starts and when a setting changes, without a timer.
zoned("drawn on start and on a changed setting; no 15-minute timer", async () => {
  const h = plugin({ settings: { goal: 1800 } });
  await h.fire("PLUGIN_STARTED");
  assert.equal(h.block("meter").max, 1800);
  h.ctx.settings.goal = 2500;
  await h.fire("SETTINGS_CHANGED", { fields: { key: "goal" } });
  assert.equal(h.shown.length, 2);
  assert.equal(h.block("meter").max, 2500);
  assert.ok(!h.timers.some((x) => x.m), "no every()");
});

// 0.4.28: own entries by plugin.id, so a renamed or packed copy removes its own.
zoned("Remove on entries of plugin.id", async () => {
  const h = plugin({ pluginId: "js:mine__calories", food: [{ id: "a", plugin: "js:calories", time: noon(), kcal: 100 }, { id: "b", plugin: "js:mine__calories", time: noon(), kcal: 200 }] });
  await h.render();
  const items = h.block("today").items;
  assert.equal(items.find((i) => i.id === "b").actions[0].id, "remove");
  assert.equal(items.find((i) => i.id === "a").actions, undefined);
});

// 0.5.0: the fact entered_today (any plugin's food of the local day), valid to midnight, set only when it changes.
zoned("entered_today: no, then yes after an add, set once per change, no again after midnight", async () => {
  const h = plugin({ food: [{ id: "y", plugin: "js:other", time: local("2026-03-09T23:30:00"), kcal: 300 }] });
  await h.render();
  assert.deepEqual(h.facts.map((f) => ({ ...f })), [{ id: "entered_today", value: false, validMinutes: 11 * 60 }]);
  await h.render();
  assert.equal(h.facts.length, 1, "unchanged: not set again");
  await h.fire("ui:input", { id: "quick", value: 80 });
  assert.deepEqual(h.facts.map((f) => f.value), [false, true]);
  h.now = local("2026-03-11T00:01:00");
  await h.timers.find((x) => x.time === "00:01").fn();
  assert.deepEqual(h.facts.map((f) => f.value), [false, true, false]);
  assert.equal(h.facts[2].validMinutes, 23 * 60 + 59);
  assert.ok(!h.timers.some((x) => x.time === "20:00"), "no own reminder");
});

zoned("entered_today: another plugin's food counts; a refused set is logged and the page still draws", async () => {
  const h = plugin({ food: [{ id: "a", plugin: "js:other", time: local(DAY + "T08:00:00"), kcal: 300 }] });
  await h.render();
  assert.equal(h.facts[0].value, true);
  const r = plugin({ refuse: { facts: true } });
  await r.render();
  assert.equal(r.shown.length, 1);
  assert.ok(r.logs.some((l) => l === "Calories: fact not set: facts: refused"), r.logs.join("\n"));
});

test("manifest: the fact, its condition and the 20:00 suggestion as a routine; no phone.notify, no reminder setting", () => {
  assert.match(MANIFEST, /facts:\n    - \{id: entered_today, type: bool/);
  assert.match(MANIFEST, /conditions:\n    - \{id: entered_today, fact: entered_today, name: c_entered, sentence: c_entered_s, notSentence: c_entered_not, line: c_entered_l, notLine: c_entered_nl\}/);
  assert.match(MANIFEST, /trigger: \{key: "app:time\/at", args: \{time: "20:00"\}\}\n        conditions: \[\{key: entered_today, not: true\}\]\n        steps: \[\{key: "app:phone\/notify", args: \{title: sg_remind_msg_title, text: sg_remind_msg_text\}\}\]/);
  assert.doesNotMatch(MANIFEST, /phone\.notify|key: reminder|s_reminder/);
  assert.doesNotMatch(code, /phone\.notify|settings\.reminder/);
  assert.match(MANIFEST, /^spi: 0\.5\.0$/m);
  assert.match(MANIFEST, /^version: 0\.2\.1$/m);
  for (const k of ["c_entered", "c_entered_s", "c_entered_not", "sg_remind", "sg_remind_about", "sg_remind_msg_title", "sg_remind_msg_text"]) assert.ok(EN[k] && NL[k], k);
});

// B1
zoned("after midnight yesterday's last read is not today's burned", async () => {
  const now = local("2026-06-11T00:20:00");
  // As the app (0.4.28): after midnight today's values are left out until a read of today; recorded_at stays.
  const h = plugin({ now, values: { "health.recorded_at": "2026-06-10T21:50:00" }, settings: { goal_mode: "g_burned" } });
  await h.render();
  assert.equal(h.block("value").sub, "Eaten 0 kcal · burned not read yet");
  assert.equal(h.block("meter").label, "Eaten of 2000 kcal");
  assert.equal(h.block("chart").series[1].points[29].y, null);
  const read = plugin({ now, values: { "health.kcal_today": 120, "health.recorded_at": "2026-06-11T00:10:00" } });
  await read.render();
  assert.match(read.block("value").sub, /burned 120 kcal/, "a read of today counts");
}, [...ZONES, "America/New_York"]);

zoned("quick add with a name: one entry in the app's food data, remembered, one tap adds it again", async () => {
  const h = plugin();
  await h.fire("ui:input", { id: "name", value: "  Apple " });
  assert.equal(h.block("name").value, "Apple");
  await h.fire("ui:input", { id: "quick", value: 80 });
  assert.equal(h.food.length, 1);
  assert.deepEqual({ ...h.food[0], id: undefined }, { id: undefined, plugin: "js:calories", time: h.now, kcal: 80, name: "Apple" });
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

zoned("quick add without a name is not remembered; remove takes the entry out", async () => {
  const h = plugin();
  await h.fire("ui:input", { id: "quick", value: 250 });
  assert.equal(h.food[0].name, undefined);
  assert.equal(h.block("recent"), undefined);
  await h.fire("ui:item", { list: "today", id: h.food[0].id, action: "remove" });
  assert.equal(h.food.length, 0);
});

// B3
zoned("another plugin's entry is listed without Remove; a refused remove gives a note", async () => {
  const now = noon();
  const h = plugin({ food: [{ id: "x1", plugin: "js:other", time: now - 2000, kcal: 300, name: "Imported" },
    { id: "f9", plugin: "js:calories", time: now - 1000, kcal: 200, name: "Mine" }] });
  await h.render();
  const items = h.block("today").items;
  assert.equal(items.find((i) => i.id === "x1").actions, undefined);
  assert.deepEqual([...items.find((i) => i.id === "f9").actions.map((a) => a.id)], ["remove"]);
  await h.fire("ui:item", { list: "today", id: "x1", action: "remove" });
  assert.equal(h.food.length, 2);
  assert.ok(h.note().includes(EN.remove_failed));
  await h.fire("ui:item", { list: "today", id: "f9", action: "remove" });
  assert.deepEqual(h.food.map((e) => e.id), ["x1"]);
  assert.ok(!h.note().includes(EN.remove_failed), "the note goes after a remove that worked");
});

// N1, N3
zoned("kJ: the page shows and takes kJ (written kJ), entries stay in kcal, the smallest amount is 1 kcal", async () => {
  const h = plugin({ unit: "kj", burned: 1000 });
  await h.fire("ui:input", { id: "quick", value: 1046 });
  assert.equal(h.food[0].kcal, 250);
  assert.equal(h.block("value").unit, "kJ");
  assert.equal(h.block("chart").yUnit, "kJ");
  assert.equal(h.block("quick").unit, "kJ");
  assert.equal(h.block("value").value, String(Math.round(1750 * 4.184)));
  assert.equal(h.block("chart").series[1].points[29].y, 4184);
  assert.equal(h.block("quick").max, Math.round(5000 * 4.184));
  const min = h.block("quick").min;
  assert.equal(Math.round(min / 4.184), 1, "the smallest kJ the field takes is at least 1 kcal");
});

zoned("barcode: the product at Open Food Facts, a portion adds its grams; cached after the first look-up", async () => {
  const h = plugin({ answer: { status: 200, body: PRODUCT } });
  await h.fire("ui:scan", { id: "barcode", value: "8712345678906", format: "ean13" });
  assert.match(h.fetched[0].url, /^https:\/\/world\.openfoodfacts\.org\/api\/v2\/product\/8712345678906\.json/);
  assert.match(h.fetched[0].agent, /^PulseSquared-calories\/0\.2\.1 \(https:/);
  assert.equal(h.last().find((b) => b.type === "text").text, "Oat biscuits, Brand A: 450 kcal per 100 g");
  assert.deepEqual([...h.block("portion").options.map((o) => o.label)], ["1 portion (25 g)", "100 g"]);
  await h.fire("ui:choice", { id: "portion", value: "serving" });
  assert.deepEqual({ kcal: h.food[0].kcal, amount: h.food[0].amount, unit: h.food[0].unit }, { kcal: 113, amount: 25, unit: "g" });
  assert.equal(h.block("portion"), undefined);
  await h.fire("ui:scan", { id: "barcode", value: "8712345678906", format: "ean13" });
  assert.equal(h.fetched.length, 1);
  await h.fire("ui:input", { id: "grams", value: 40 });
  assert.equal(h.food[1].kcal, 180);
  assert.equal(h.block("often").items[0].sub, "40 g");
});

// B2
zoned("barcode: a product name over 100 characters is cut and added", async () => {
  const h = plugin({ answer: product({ product_name: "N".repeat(150), brands: "Brand", nutriments: { "energy-kcal_100g": 200 } }) });
  await h.fire("ui:scan", { value: "12345670" });
  await h.fire("ui:choice", { id: "portion", value: "g100" });
  assert.equal(h.food.length, 1);
  assert.ok(h.food[0].name.length <= 100);
  assert.equal(h.store.pending, undefined);
});

// B2: a refused add keeps the product and says so.
zoned("a refused add keeps the product and gives a note; quick add keeps the name", async () => {
  const h = plugin({ answer: { status: 200, body: PRODUCT }, refuse: { add: true } });
  await h.fire("ui:scan", { value: "8712345678906" });
  await h.fire("ui:choice", { id: "portion", value: "g100" });
  assert.equal(h.food.length, 0);
  assert.ok(h.store.pending);
  assert.ok(h.note().includes(EN.add_failed));
  await h.fire("ui:input", { id: "name", value: "Pear" });
  await h.fire("ui:input", { id: "quick", value: 90 });
  assert.equal(h.store.name, "Pear");
  h.refuse.add = false;
  await h.fire("ui:input", { id: "quick", value: 90 });
  assert.equal(h.food[0].name, "Pear");
  assert.ok(!h.note().includes(EN.add_failed));
});

// B5
zoned("barcode: a blank product name becomes the barcode and the page still draws", async () => {
  const h = plugin({ answer: product({ product_name: "  ", brands: " ", nutriments: { "energy-kcal_100g": 100 } }) });
  await h.fire("ui:scan", { value: "12345670" });
  await h.fire("ui:choice", { id: "portion", value: "g100" });
  assert.equal(h.food[0].name, "12345670");
  await h.render();
  assert.equal(h.block("recent").items[0].title, "12345670");
  const old = plugin({ store: { recent: [{ id: "r1", name: "  ", kcal: 100, count: 1 }] } });
  await old.render();
  assert.equal(old.block("recent").items[0].title, "100 kcal", "a blank name kept before is shown by its energy");
});

// R2
zoned("two quick taps on a portion add it once", async () => {
  const h = plugin({ answer: product({ product_name: "Bar", nutriments: { "energy-kcal_100g": 400 }, serving_quantity: 50 }) });
  await h.fire("ui:scan", { value: "12345670" });
  await Promise.all([h.fire("ui:choice", { id: "portion", value: "serving" }), h.fire("ui:choice", { id: "portion", value: "serving" }),
    h.fire("ui:input", { id: "grams", value: 30 })]);
  assert.equal(h.food.length, 1);
  assert.equal(h.food[0].kcal, 200);
});

// R5
zoned("a drink in ml is stored and shown in ml", async () => {
  const h = plugin({ answer: product({ product_name: "Cola", nutriments: { "energy-kcal_100g": 42 }, serving_quantity: 330, serving_quantity_unit: "ml" }) });
  await h.fire("ui:scan", { value: "5449000000996" });
  assert.equal(h.last().find((b) => b.type === "text").text, "Cola: 42 kcal per 100 ml");
  assert.deepEqual([...h.block("portion").options.map((o) => o.label)], ["1 portion (330 ml)", "100 ml"]);
  assert.equal(h.block("grams").unit, "ml");
  assert.equal(h.block("grams").label, EN.millilitres);
  await h.fire("ui:choice", { id: "portion", value: "serving" });
  assert.deepEqual({ amount: h.food[0].amount, unit: h.food[0].unit, kcal: h.food[0].kcal }, { amount: 330, unit: "ml", kcal: 139 });
  assert.equal(h.block("recent").items[0].sub, "330 ml");
});

// N2
zoned("a 0 kcal product is added as 0 kcal", async () => {
  const h = plugin({ answer: product({ product_name: "Water", nutriments: { "energy-kcal_100g": 0 } }) });
  await h.fire("ui:scan", { value: "12345670" });
  await h.fire("ui:choice", { id: "portion", value: "g100" });
  assert.equal(h.food.length, 1);
  assert.equal(h.food[0].kcal, 0);
  assert.equal(h.store.pending, undefined);
});

zoned("barcode: kJ only is turned into kcal; implausible energy, not found and no answer give a note", async () => {
  const kj = plugin({ answer: product({ product_name: "Juice", nutriments: { "energy-kj_100g": 184 } }) });
  await kj.fire("ui:scan", { value: "12345670" });
  assert.equal(kj.store["pending"].kcal100, 44);
  assert.deepEqual([...kj.block("portion").options.map((o) => o.id)], ["g100"]);

  const odd = plugin({ answer: product({ product_name: "X", nutriments: { "energy-kcal_100g": 3700 } }) });
  await odd.fire("ui:scan", { value: "12345670" });
  assert.equal(odd.store["pending"], undefined);
  assert.ok(odd.note().includes(EN.not_found));

  const none = plugin();
  await none.fire("ui:scan", { value: "12345670" });
  assert.ok(none.note().includes(EN.not_found));

  const off = plugin({ answer: new Error("offline") });
  await off.fire("ui:scan", { value: "12345670" });
  assert.ok(off.note().includes(EN.lookup_failed));
  assert.equal(off.store["off:12345670"], undefined, "a failure is not cached");
  await off.fire("ui:button", { id: "cancel" });
  assert.equal(off.note().length, 1, "only the about line left");
});

// N5
zoned("a looked-up product is asked again after 30 days, the kept one used when that fails; at most 300 kept", async () => {
  const old = { code: "12345670", name: "Old name", kcal100: 100, serving: null, unit: "g", at: "2026-01-01" };
  const h = plugin({ store: { "off:12345670": old }, answer: product({ product_name: "New name", nutriments: { "energy-kcal_100g": 120 } }) });
  await h.fire("ui:scan", { value: "12345670" });
  assert.equal(h.fetched.length, 1);
  assert.equal(h.store.pending.name, "New name");
  assert.equal(h.store["off:12345670"].at, DAY);
  const down = plugin({ store: { "off:12345670": old }, answer: new Error("offline") });
  await down.fire("ui:scan", { value: "12345670" });
  assert.equal(down.store.pending.name, "Old name");

  const store = {};
  for (let i = 0; i < 300; i++) store["off:" + (10000000 + i)] = { code: String(10000000 + i), name: "P", kcal100: 1, at: "2026-03-" + pad(1 + (i % 9)) };
  const full = plugin({ store, answer: { status: 200, body: PRODUCT } });
  await full.fire("ui:scan", { value: "8712345678906" });
  const keys = Object.keys(full.store).filter((k) => k.startsWith("off:"));
  assert.equal(keys.length, 300);
  assert.ok(keys.includes("off:8712345678906"));
  assert.ok(!keys.includes("off:10000000"), "an oldest one went");
});

// N6
zoned("a UPC-E code is looked up as its UPC-A", async () => {
  const h = plugin({ answer: { status: 200, body: PRODUCT } });
  await h.fire("ui:scan", { value: "01234565", format: "upce" });
  assert.match(h.fetched[0].url, /\/012345000065\.json/);
  await h.fire("ui:scan", { value: "04252614", format: "upce" });
  assert.match(h.fetched[1].url, /\/042100005264\.json/);
  await h.fire("ui:scan", { value: "12345670", format: "ean8" });
  assert.match(h.fetched[2].url, /\/12345670\.json/);
});

// B4, R7: calendar days across the clock changes.
zoned("chart: 30 distinct calendar days, also just after a clock change", async () => {
  for (const at of ["2026-10-27T23:30:00", "2026-03-31T00:30:00", "2026-03-29T12:00:00", "2026-10-25T23:59:00", DAY + "T00:05:00"]) {
    const now = local(at);
    const h = plugin({ now, days: [{ date: "2026-03-29", eatenKcal: 1900, kcal: 2400 }, { date: "2026-10-25", eatenKcal: 1700, kcal: 2200 }] });
    await h.render();
    const pts = h.block("chart").series[0].points;
    const d = pts.map((p) => dayOf(p.t));
    assert.equal(new Set(d).size, 30, at + ": " + d.join(" "));
    assert.equal(d[29], at.slice(0, 10), at);
    for (const p of pts) assert.equal(isoLocal(p.t).slice(11), "00:00:00", at + ": each point at local midnight");
    for (let i = 1; i < 30; i++) assert.ok(d[i] > d[i - 1]);
    const first = new Date(at.slice(0, 10) + "T12:00:00"); first.setDate(first.getDate() - 29);
    assert.equal(d[0], dayOf(first.getTime()), at);
  }
}, [...ZONES, "America/New_York"]);

// B4
zoned("week average: the 7 calendar days before today that have entries, also after a 23-hour day", async () => {
  const days = [{ date: "2026-03-02", eatenKcal: 5000 }, { date: "2026-03-03", eatenKcal: 1800 }, { date: "2026-03-09", eatenKcal: 2200 }, { date: DAY, eatenKcal: 100 }];
  const h = plugin({ days });
  await h.render();
  assert.ok(h.note().includes("Eaten per day, last 7 days: 2000 kcal"));
  const dst = plugin({ now: local("2026-03-31T12:00:00"), days: [{ date: "2026-03-23", eatenKcal: 9000 }, { date: "2026-03-30", eatenKcal: 2000 }] });
  await dst.render();
  assert.ok(dst.note().includes("Eaten per day, last 7 days: 2000 kcal"), dst.note().join("|"));
  const fall = plugin({ now: local("2026-11-01T23:30:00"), days: [{ date: "2026-10-25", eatenKcal: 2400 }, { date: "2026-10-24", eatenKcal: 9000 }] });
  await fall.render();
  assert.ok(fall.note().includes("Eaten per day, last 7 days: 2400 kcal"), fall.note().join("|"));
});

zoned("an entry at 00:30 local counts for that day", async () => {
  const now = local("2026-06-10T09:00:00");
  const h = plugin({ now, food: [{ id: "a", plugin: "js:calories", time: local("2026-06-10T00:30:00"), kcal: 300 },
    { id: "b", plugin: "js:calories", time: local("2026-06-09T23:30:00"), kcal: 900 }] });
  await h.render();
  assert.equal(h.block("meter").value, 300);
});

// N4
zoned("Recent: a food used often stays when many others come after it", async () => {
  const h = plugin();
  const add = async (n) => { await h.fire("ui:input", { id: "name", value: n }); await h.fire("ui:input", { id: "quick", value: 100 }); };
  await add("Coffee");
  const id = h.store.recent[0].id;
  for (let i = 0; i < 9; i++) await h.fire("ui:item", { list: "recent", id });
  for (let i = 0; i < 14; i++) await add("Other " + i);
  assert.equal(h.store.recent.length, 12);
  assert.ok(h.store.recent.some((r) => r.name === "Coffee"));
  assert.equal(h.store.recent[0].name, "Other 13", "the newest is kept");
  assert.ok(!h.store.recent.some((r) => r.name === "Other 0"), "the oldest of the least used went");
  assert.equal(h.block("often").items[0].title, "Coffee");
});

// R3, N6
zoned("a connection or a zone change draws the page", async () => {
  const h = plugin();
  await h.fire("WATCH_CONNECTION_CHANGED", { fields: { connected: true } });
  assert.equal(h.shown.length, 1);
  await h.fire("TIMEZONE_CHANGED");
  assert.equal(h.shown.length, 2);
  for (const e of ["WATCH_CONNECTION_CHANGED", "TIMEZONE_CHANGED"]) assert.match(MANIFEST, new RegExp("events: \\[[^\\]]*" + e));
});

zoned("history refused: the page still draws, entered_today is not set (unknown, never a wrong no)", async () => {
  const h = plugin({ refuse: { history: true } });
  await h.render();
  assert.equal(h.block("value").label, "Left today");
  assert.equal(h.facts.length, 0);
});

zoned("logs carry no food names, barcodes or entry ids", async () => {
  const h = plugin({ answer: { status: 200, body: PRODUCT } });
  await h.fire("ui:input", { id: "name", value: "Apple" });
  await h.fire("ui:input", { id: "quick", value: 80 });
  await h.fire("ui:scan", { value: "8712345678906" });
  await h.fire("ui:item", { list: "today", id: h.food[0].id, action: "remove" });
  assert.ok(h.logs.length >= 3);
  assert.ok(!h.logs.some((l) => /Apple|Oat|8712345678906|\bf1\b/.test(l)), h.logs.join("\n"));
});

test("shipped defaults: fixed goal 2000; the reminder is a suggested routine, not a setting", () => {
  assert.deepEqual(DEFAULTS, { goal_mode: "g_fixed", goal: 2000, deficit: 500 });
});

test("strings: EN and NL have the same keys and placeholders, every t() key and setting label exists, no dashes as punctuation", () => {
  assert.deepEqual(Object.keys(NL).sort(), Object.keys(EN).sort());
  const ph = (s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
  for (const k of Object.keys(EN)) assert.equal(ph(NL[k]), ph(EN[k]), k);
  const used = [...code.matchAll(/\bt\("(\w+)"/g)].map((m) => m[1]);
  for (const k of used) assert.ok(k in EN, k);
  for (const k of ["not_found", "lookup_failed", "add_failed", "remove_failed", "millilitres", "grams"]) assert.ok(k in EN, k);
  for (const m of MANIFEST.matchAll(/^    (?:label|description|default): (\w+)$/gm)) if (!/^\d+$|^(true|false)$/.test(m[1])) assert.ok(m[1] in EN, m[1]);
  for (const m of MANIFEST.matchAll(/^    options: \[(.*)\]$/gm)) for (const o of m[1].split(", ")) assert.ok(o in EN && o in NL, o);
  const readme = fs.readFileSync(new URL("README.md", dir), "utf8");
  assert.ok(!/\u2014|\u2013/.test(MANIFEST + code + readme));
});

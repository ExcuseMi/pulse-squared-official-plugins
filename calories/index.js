// Calories: what you ate against what the watch says you burned, per day. What is eaten is the app's data (food.add,
// history("food")), so other plugins, Export data and Health Connect see it too. Burned is the watch's energy as it
// is: already the day's total (resting included), nothing is added to it.
// Storage holds caches only: "recent" foods (name, kcal per portion, last amount, how often), "next" the next row id,
// "name" the name waiting for the next quick add, "off:<code>" looked-up products (with the day they were asked),
// "pending" the scanned product waiting for a portion, "note" a line about the last scan, add or remove.
// The fact entered_today (any food today) is for routines: the suggested 20:00 reminder is one, nothing is sent here.
// Energy is kept in kcal; the page shows and takes the app's unit (kcal or kJ).
// Days are calendar days in the phone's zone (a clock change day has 23 or 25 hours).

const CHART_DAYS = 30;
const MAX_RECENT = 12;
const MAX_NAME = 100; // food.add refuses a longer name
const MAX_PRODUCTS = 300; // looked-up products kept; the oldest go first
const PRODUCT_DAYS = 30; // a looked-up product is asked again after this many days
const KJ = 4.184;
const OFF = "https://world.openfoodfacts.org/api/v2/product/";
function agent() { return "PulseSquared-calories/" + plugin.version + " (https://github.com/ExcuseMi/pulse-squared-official-plugins)"; }

function pad(n) { return (n < 10 ? "0" : "") + n; }
function dayOf(ms) { const d = new Date(ms); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
// Local midnight of the calendar day `back` days before the day of ms.
function dayStart(ms, back) { const d = new Date(ms); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - (back || 0)); return d.getTime(); }
function factor() { return locale.units.energy === "kj" ? KJ : 1; }
function unitLabel() { return locale.units.energy === "kj" ? "kJ" : "kcal"; }
function shown(kcal) { return Math.round(kcal * factor()); }
function fromShown(v) { return Number(v) / factor(); }
function energy(kcal) { return format.energy(Math.round(kcal)); }
function clean(s) { return typeof s === "string" ? s.replace(/\s+/g, " ").trim() : ""; }
function why(e) { return e && e.message ? e.message : String(e); }

let running = null;
function serial(fn) {
  const next = (running || Promise.resolve()).then(fn, fn).catch((e) => log("Calories: " + why(e)));
  running = next;
  return next;
}

// Today so far from this instance's watch (else the connected one), new after each read; null when it is not read
// today yet (the app leaves it out after midnight until the first read of the day), never 0.
function burnedToday() {
  const ws = context().watches || [];
  const own = plugin.watch;
  const w = (own && ws.find((x) => x.id === own.id)) || ws.find((x) => x.connected) || ws[0];
  const v = w && w.values ? w.values["health.kcal_today"] : undefined;
  return typeof v === "number" ? v : null;
}

// The 7 calendar days before today.
function lastWeek(days, now) {
  const from = dayOf(dayStart(now, 7));
  const today = dayOf(now);
  return days.filter((d) => d.date >= from && d.date < today);
}

function average(list) { return list.length ? list.reduce((s, x) => s + x, 0) / list.length : null; }

// Fixed, or the day's burned minus a margin. The day's burned is the larger of burned so far and the average burned of
// the last 7 days, so a morning is not "over" before the watch has counted much; the fixed goal while neither is known.
function goalFor(burned, days, now) {
  const fixed = Number(settings.goal) || 2000;
  if (settings.goal_mode !== "g_burned") return fixed;
  const avg = average(lastWeek(days, now).map((d) => d.kcal).filter((k) => typeof k === "number" && k > 0));
  if (burned === null && avg === null) return fixed;
  const day = Math.max(burned || 0, avg || 0);
  return Math.max(0, Math.round(day - (Number(settings.deficit) || 0)));
}

// Average eaten per day over the 7 days before today, counting only days with something entered.
function weekAverage(days, now) {
  return average(lastWeek(days, now).map((d) => d.eatenKcal).filter((k) => typeof k === "number"));
}

function recent() { return storage.get("recent") || []; }
function remember(item) {
  const all = recent();
  const old = all.find((r) => r.name === item.name);
  let id = old && old.id;
  if (!id) { const n = storage.get("next") || 1; id = "r" + n; storage.set("next", n + 1); }
  const row = { id: id, name: item.name, kcal: item.kcal, amount: item.amount, unit: item.unit, count: (old ? old.count : 0) + 1 };
  const list = [row].concat(all.filter((r) => r.name !== item.name));
  // Over the limit: the least used goes, the oldest of those first; never the one just added.
  while (list.length > MAX_RECENT) {
    let drop = 1;
    for (let i = 2; i < list.length; i++) if (list[i].count <= list[drop].count) drop = i;
    list.splice(drop, 1);
  }
  storage.set("recent", list);
}

// Adds an entry; false with a note on the page when the app refused it.
async function eat(item, how) {
  const kcal = Math.round(item.kcal);
  if (!(kcal >= 0)) return false;
  const entry = { time: Date.now(), kcal: kcal };
  const name = clean(item.name).slice(0, MAX_NAME);
  if (name) entry.name = name;
  if (item.amount) { entry.amount = item.amount; entry.unit = item.unit || "g"; }
  try {
    await food.add(entry);
  } catch (e) {
    storage.set("note", "add_failed");
    log("Calories: not added (" + how + "): " + why(e));
    return false;
  }
  if (storage.get("note") === "add_failed") storage.remove("note");
  if (name) remember({ name: name, kcal: kcal, amount: entry.amount, unit: entry.unit });
  log("Calories: added " + kcal + " kcal (" + how + ")");
  return true;
}

// The fact entered_today (any food of today, of any plugin), valid until the next local midnight; set again only when
// it changes or a new day starts (the page draws often, a fact is a write in the app).
let factHeld = null;
function entered(value, now) {
  const key = dayOf(now) + ":" + value;
  if (factHeld === key) return;
  try {
    facts.set("entered_today", value, { validMinutes: Math.max(1, Math.ceil((dayStart(now, -1) - now) / 60000)) });
    factHeld = key;
    log("Calories: entered today " + (value ? "yes" : "no"));
  } catch (e) { log("Calories: fact not set: " + why(e)); }
}

function amountOf(r) { return r.amount ? r.amount + " " + (r.unit || "g") : t("portion_one"); }

async function blocks() {
  const now = Date.now();
  const today = dayOf(now);
  let days = [];
  let entries = [];
  try { days = await history("days", { from: dayOf(dayStart(now, CHART_DAYS + 7)), to: today }); } catch (e) { log("Calories: days not read: " + why(e)); }
  let read = false;
  try { entries = await history("food", { from: today, to: today }); read = true; } catch (e) { log("Calories: food not read: " + why(e)); }
  if (read) entered(entries.length > 0, now);
  const byDate = {};
  days.forEach((d) => { byDate[d.date] = d; });
  const eatenToday = entries.reduce((s, e) => s + (e.kcal || 0), 0);
  const burned = burnedToday();
  const goal = goalFor(burned, days, now);
  const left = goal - eatenToday;

  const eaten = [], burnedPts = [];
  for (let i = CHART_DAYS - 1; i >= 0; i--) {
    const tm = dayStart(now, i);
    const d = byDate[dayOf(tm)];
    const e = i === 0 ? eatenToday : d && typeof d.eatenKcal === "number" ? d.eatenKcal : null;
    const b = i === 0 ? burned : d && typeof d.kcal === "number" ? d.kcal : null;
    eaten.push({ t: tm, y: e === null ? null : shown(e) });
    burnedPts.push({ t: tm, y: b === null ? null : shown(b) });
  }

  const unit = unitLabel();
  const chart = { type: "chart", label: t("chart"), kind: "bar", yUnit: unit,
    series: [{ label: t("eaten"), points: eaten }, { label: t("burned"), points: burnedPts }], ranges: ["week", "month"], range: "week" };
  // A fixed goal is one level for every day; a goal from burned differs per day, so it gets no line.
  if (settings.goal_mode !== "g_burned") chart.goal = { y: shown(goal), label: t("goal") };
  const out = [
    { type: "value", label: left >= 0 ? t("left") : t("over"), value: format.number(shown(Math.abs(left))), unit: unit,
      sub: burned === null ? t("eaten_only", { eaten: energy(eatenToday) }) : t("eaten_burned", { eaten: energy(eatenToday), burned: energy(burned) }) },
    { type: "meter", label: t("eaten_of", { goal: energy(goal) }), value: shown(Math.min(eatenToday, goal * 2)), max: Math.max(1, shown(goal)) },
    chart,
  ];
  const avg = weekAverage(days, now);
  if (avg !== null) out.push({ type: "note", text: t("week_avg", { kcal: energy(avg) }) });

  out.push({ type: "input", id: "name", label: t("name"), kind: "text", value: storage.get("name") || "", placeholder: t("name_hint"), button: t("keep") });
  // At least 1 kcal: a smaller amount would be stored as 0.
  out.push({ type: "input", id: "quick", label: t("quick"), kind: "number", unit: unit, min: shown(1), max: shown(5000), step: 1, button: t("add") });
  out.push({ type: "scan", id: "barcode", label: t("scan"), formats: ["ean13", "ean8", "upca", "upce"] });
  const note = storage.get("note");
  if (note) out.push({ type: "note", text: t(note) });
  const p = storage.get("pending");
  if (p) {
    const pu = p.unit === "ml" ? "ml" : "g";
    out.push({ type: "text", text: t("product", { name: p.name, kcal: energy(p.kcal100), unit: pu }) });
    const options = [{ id: "g100", label: t("per_100", { unit: pu }) }];
    if (p.serving) options.unshift({ id: "serving", label: t("serving", { amount: p.serving, unit: pu }) });
    out.push({ type: "choice", id: "portion", label: t("add_portion"), options: options });
    out.push({ type: "input", id: "grams", label: t(pu === "ml" ? "millilitres" : "grams"), kind: "number", unit: pu, min: 1, max: 2000, step: 1, button: t("add") });
    out.push({ type: "button", id: "cancel", label: t("cancel") });
  }

  // Every plugin's food of today; only this plugin's own entries can be removed here.
  if (entries.length) out.push({ type: "list", id: "today", label: t("today"), items: entries.slice(-20).reverse().map((e) => {
    const item = { id: String(e.id), title: clean(e.name) || energy(e.kcal), sub: format.time(e.time), trailing: energy(e.kcal) };
    if (e.plugin === plugin.id) item.actions = [{ id: "remove", label: t("remove") }];
    return item;
  }) });
  const row = (r) => ({ id: r.id, title: clean(r.name) || energy(r.kcal), sub: amountOf(r), trailing: energy(r.kcal), actions: [{ id: "forget", label: t("forget") }] });
  const all = recent();
  const often = all.filter((r) => r.count > 1).sort((a, b) => b.count - a.count).slice(0, 5);
  const rest = all.filter((r) => !often.includes(r)).slice(0, 8);
  if (often.length) out.push({ type: "list", id: "often", label: t("often"), items: often.map(row) });
  if (rest.length) out.push({ type: "list", id: "recent", label: t("recent"), items: rest.map(row) });
  out.push({ type: "note", text: t("about") });
  return out;
}

async function render() { ui.show(await blocks(), { today: true }); }

// UPC-E (8 digits, number system 0 or 1) written out as the UPC-A it stands for; other codes as read.
function expandUpcE(code) {
  if (!/^[01]\d{7}$/.test(code)) return code;
  const s = code[0], m = code.slice(1, 7), c = code[7], last = m[5];
  let body;
  if (last <= "2") body = m.slice(0, 2) + last + "0000" + m.slice(2, 5);
  else if (last === "3") body = m.slice(0, 3) + "00000" + m.slice(3, 5);
  else if (last === "4") body = m.slice(0, 4) + "00000" + m[4];
  else body = m.slice(0, 5) + "0000" + last;
  return s + body + c;
}

// Keeps a looked-up product; over the limit the oldest asked go.
function keepProduct(product) {
  storage.set("off:" + product.code, product);
  const keys = storage.keys().filter((k) => k.indexOf("off:") === 0);
  if (keys.length <= MAX_PRODUCTS) return;
  const aged = keys.map((k) => ({ k: k, at: (storage.get(k) || {}).at || "" })).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  aged.slice(0, keys.length - MAX_PRODUCTS).forEach((x) => storage.remove(x.k));
}

// A product at Open Food Facts by its barcode: kcal per 100 g or ml (from kJ when only that is given) and the serving;
// kept in storage and asked again after PRODUCT_DAYS (the kept one is used when the ask fails). null: not there or
// no usable energy.
async function lookup(code) {
  const cached = storage.get("off:" + code);
  const fresh = cached && cached.at && cached.at >= dayOf(dayStart(Date.now(), PRODUCT_DAYS));
  if (fresh) return cached;
  let res;
  try {
    res = await fetch(OFF + code + ".json?fields=product_name,brands,nutriments,serving_quantity,serving_quantity_unit", { headers: { "User-Agent": agent() } });
    if (res.status !== 404 && !res.ok) throw new Error("HTTP " + res.status);
  } catch (e) {
    if (cached) return cached;
    throw e;
  }
  if (res.status === 404) return null;
  const body = await res.json();
  const p = body && body.status === 1 ? body.product : null;
  const n = (p && p.nutriments) || {};
  let k = typeof n["energy-kcal_100g"] === "number" ? n["energy-kcal_100g"] : typeof n["energy-kj_100g"] === "number" ? n["energy-kj_100g"] / KJ : null;
  if (!p || k === null || k < 0 || k > 900) return null;
  const brand = p.brands ? clean(String(p.brands).split(",")[0]) : "";
  const name = ([clean(p.product_name), brand].filter(Boolean).join(", ") || code).slice(0, MAX_NAME);
  const unit = /^ml$/i.test(clean(p.serving_quantity_unit)) ? "ml" : "g";
  const sq = Number(p.serving_quantity);
  const serving = sq > 0 && sq <= 2000 ? Math.round(sq) : null;
  const product = { code: code, name: name, kcal100: Math.round(k), serving: serving, unit: unit, at: dayOf(Date.now()) };
  keepProduct(product);
  return product;
}

async function addPending(amount) {
  const p = storage.get("pending");
  if (!p) return;
  const unit = p.unit === "ml" ? "ml" : "g";
  if (await eat({ name: p.name, kcal: p.kcal100 * amount / 100, amount: amount, unit: unit }, "barcode")) storage.remove("pending");
}

on("ui:scan", (e) => serial(async () => {
  storage.remove("note");
  storage.remove("pending");
  const read = String(e.value).trim();
  const code = /^\d{8,14}$/.test(read) ? (e.format === "upce" ? expandUpcE(read) : read) : null;
  if (!code) { storage.set("note", "not_found"); return render(); }
  try {
    const product = await lookup(code);
    if (product) storage.set("pending", product); else storage.set("note", "not_found");
    log("Open Food Facts: " + (product ? "found" : "not found or no energy"));
  } catch (err) {
    storage.set("note", "lookup_failed");
    log("Open Food Facts: lookup failed: " + why(err));
  }
  return render();
}));

on("ui:choice", (e) => serial(async () => {
  const p = storage.get("pending");
  if (e.id === "portion" && p) await addPending(e.value === "serving" && p.serving ? p.serving : 100);
  return render();
}));

on("ui:input", (e) => serial(async () => {
  if (e.id === "name") {
    const name = clean(String(e.value || "")).slice(0, 60);
    if (name) storage.set("name", name); else storage.remove("name");
  } else if (e.id === "quick") {
    if (await eat({ name: storage.get("name"), kcal: fromShown(e.value) }, "quick add")) storage.remove("name");
  } else if (e.id === "grams") await addPending(Math.round(Number(e.value)));
  return render();
}));

on("ui:button", (e) => serial(() => {
  if (e.id === "cancel") { storage.remove("pending"); storage.remove("note"); }
  return render();
}));

on("ui:item", (e) => serial(async () => {
  if (e.list === "today") {
    if (e.action === "remove") {
      try {
        await food.remove(e.id);
        if (storage.get("note") === "remove_failed") storage.remove("note");
        log("Calories: removed an entry");
      } catch (err) {
        storage.set("note", "remove_failed");
        log("Calories: not removed: " + why(err));
      }
    }
    return render();
  }
  const r = recent().find((x) => x.id === e.id);
  if (r && e.action === "forget") storage.set("recent", recent().filter((x) => x.id !== e.id));
  else if (r && !e.action) await eat(r, "again");
  return render();
}));

for (const k of ["PLUGIN_STARTED", "SETTINGS_CHANGED", "WATCH_VALUES_CHANGED", "WATCH_CONNECTION_CHANGED", "UNITS_CHANGED", "TIMEZONE_CHANGED"]) on(k, () => serial(render));
// A new day starts at 0 eaten, and entered_today at no.
at("00:01", () => serial(render));

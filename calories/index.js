// Calories: what you ate against what the watch says you burned, per day. What is eaten is the app's data (food.add,
// history("food")), so other plugins, Export data and Health Connect see it too. Burned is the watch's energy as it
// is: already the day's total (resting included), nothing is added to it.
// Storage holds caches only: "recent" foods (name, kcal per portion, last amount, how often), "next" the next row id,
// "name" the name waiting for the next quick add, "off:<code>" looked-up products, "pending" the scanned product
// waiting for a portion, "note" a line about the last scan.
// Energy is kept in kcal; the page shows and takes the app's unit (kcal or kJ).

const DAY_MS = 86400000;
const CHART_DAYS = 30;
const MAX_RECENT = 12;
const KJ = 4.184;
const OFF = "https://world.openfoodfacts.org/api/v2/product/";
const AGENT = "PulseSquared-calories/0.1.0 (https://github.com/ExcuseMi/pulse-squared-official-plugins)";

function pad(n) { return (n < 10 ? "0" : "") + n; }
function dayOf(ms) { const d = new Date(ms); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
function midnight(ms) { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); }
function factor() { return locale.units.energy === "kj" ? KJ : 1; }
function shown(kcal) { return Math.round(kcal * factor()); }
function fromShown(v) { return Number(v) / factor(); }
function energy(kcal) { return format.energy(Math.round(kcal)); }

// Today so far from the watch (context, new after each read), else today's day record; null when the watch gave none.
function burnedToday(days) {
  const ws = context().watches || [];
  const w = ws.find((x) => x.connected) || ws[0];
  const v = w && w.values ? w.values["health.kcal_today"] : undefined;
  if (typeof v === "number") return v;
  const d = (days || []).find((x) => x.date === dayOf(Date.now()));
  return d && typeof d.kcal === "number" ? d.kcal : null;
}

// Fixed, or burned so far minus a margin (grows through the day as the watch counts; the fixed goal until it has a value).
function goalFor(burned) {
  const fixed = Number(settings.goal) || 2000;
  if (settings.goal_mode !== "g_burned" || burned === null) return fixed;
  return Math.max(0, Math.round(burned - (Number(settings.deficit) || 0)));
}

// Average eaten per day over the 7 days before today, counting only days with something entered.
function weekAverage(days, today) {
  const from = dayOf(midnight(Date.parse(today + "T12:00:00")) - 7 * DAY_MS);
  const list = days.filter((d) => d.date >= from && d.date < today && typeof d.eatenKcal === "number");
  return list.length ? list.reduce((s, d) => s + d.eatenKcal, 0) / list.length : null;
}

function recent() { return storage.get("recent") || []; }
function remember(item) {
  const all = recent();
  const old = all.find((r) => r.name === item.name);
  let id = old && old.id;
  if (!id) { const n = storage.get("next") || 1; id = "r" + n; storage.set("next", n + 1); }
  const row = { id: id, name: item.name, kcal: item.kcal, amount: item.amount, unit: item.unit, count: (old ? old.count : 0) + 1 };
  storage.set("recent", [row].concat(all.filter((r) => r.name !== item.name)).slice(0, MAX_RECENT));
}

async function eat(item, how) {
  const kcal = Math.round(item.kcal);
  if (!(kcal > 0)) return;
  const entry = { time: Date.now(), kcal: kcal };
  if (item.name) entry.name = item.name;
  if (item.amount) { entry.amount = item.amount; entry.unit = item.unit || "g"; }
  const id = await food.add(entry);
  if (item.name) remember(item);
  log("Calories: added " + kcal + " kcal (" + how + "), entry " + id);
}

function amountOf(r) { return r.amount ? r.amount + " " + (r.unit || "g") : t("portion_one"); }

async function blocks() {
  const now = Date.now();
  const today = dayOf(now);
  let days = [];
  let entries = [];
  try { days = await history("days", { from: dayOf(now - (CHART_DAYS + 7) * DAY_MS), to: today }); } catch (e) { log("Calories: days not read: " + e.message); }
  try { entries = await history("food", { from: today, to: today }); } catch (e) { log("Calories: food not read: " + e.message); }
  const byDate = {};
  days.forEach((d) => { byDate[d.date] = d; });
  const eatenToday = entries.reduce((s, e) => s + (e.kcal || 0), 0);
  const burned = burnedToday(days);
  const goal = goalFor(burned);
  const left = goal - eatenToday;

  const eaten = [], burnedPts = [];
  for (let i = CHART_DAYS - 1; i >= 0; i--) {
    const tm = midnight(now - i * DAY_MS);
    const d = byDate[dayOf(tm)];
    const e = i === 0 ? eatenToday : d && typeof d.eatenKcal === "number" ? d.eatenKcal : null;
    const b = i === 0 ? burned : d && typeof d.kcal === "number" ? d.kcal : null;
    eaten.push({ t: tm, y: e === null ? null : shown(e) });
    burnedPts.push({ t: tm, y: b === null ? null : shown(b) });
  }

  const chart = { type: "chart", label: t("chart"), kind: "bar", yUnit: locale.units.energy,
    series: [{ label: t("eaten"), points: eaten }, { label: t("burned"), points: burnedPts }], ranges: ["week", "month"], range: "week" };
  // A fixed goal is one level for every day; a goal from burned differs per day, so it gets no line.
  if (settings.goal_mode !== "g_burned") chart.goal = { y: shown(goal), label: t("goal") };
  const out = [
    { type: "value", label: left >= 0 ? t("left") : t("over"), value: format.number(shown(Math.abs(left))), unit: locale.units.energy,
      sub: burned === null ? t("eaten_only", { eaten: energy(eatenToday) }) : t("eaten_burned", { eaten: energy(eatenToday), burned: energy(burned) }) },
    { type: "meter", label: t("eaten_of", { goal: energy(goal) }), value: shown(Math.min(eatenToday, goal * 2)), max: Math.max(1, shown(goal)) },
    chart,
  ];
  const avg = weekAverage(days, today);
  if (avg !== null) out.push({ type: "note", text: t("week_avg", { kcal: energy(avg) }) });

  out.push({ type: "input", id: "name", label: t("name"), kind: "text", value: storage.get("name") || "", placeholder: t("name_hint"), button: t("keep") });
  out.push({ type: "input", id: "quick", label: t("quick"), kind: "number", unit: locale.units.energy, min: 1, max: shown(5000), step: 1, button: t("add") });
  out.push({ type: "scan", id: "barcode", label: t("scan"), formats: ["ean13", "ean8", "upca", "upce"] });
  const note = storage.get("note");
  if (note) out.push({ type: "note", text: t(note) });
  const p = storage.get("pending");
  if (p) {
    out.push({ type: "text", text: t("product", { name: p.name, kcal: energy(p.kcal100) }) });
    const options = [{ id: "g100", label: t("per_100") }];
    if (p.serving) options.unshift({ id: "serving", label: t("serving", { grams: p.serving }) });
    out.push({ type: "choice", id: "portion", label: t("add_portion"), options: options });
    out.push({ type: "input", id: "grams", label: t("grams"), kind: "number", unit: "g", min: 1, max: 2000, step: 1, button: t("add") });
    out.push({ type: "button", id: "cancel", label: t("cancel") });
  }

  if (entries.length) out.push({ type: "list", id: "today", label: t("today"), items: entries.slice(-20).reverse().map((e) => ({
    id: String(e.id), title: e.name || energy(e.kcal), sub: format.time(e.time), trailing: energy(e.kcal), actions: [{ id: "remove", label: t("remove") }],
  })) });
  const row = (r) => ({ id: r.id, title: r.name, sub: amountOf(r), trailing: energy(r.kcal), actions: [{ id: "forget", label: t("forget") }] });
  const all = recent();
  const often = all.filter((r) => r.count > 1).sort((a, b) => b.count - a.count).slice(0, 5);
  const rest = all.filter((r) => !often.includes(r)).slice(0, 8);
  if (often.length) out.push({ type: "list", id: "often", label: t("often"), items: often.map(row) });
  if (rest.length) out.push({ type: "list", id: "recent", label: t("recent"), items: rest.map(row) });
  out.push({ type: "note", text: t("about") });
  return out;
}

async function render() { ui.show(await blocks(), { today: true }); }

// A product at Open Food Facts by its barcode: kcal per 100 g (from kJ when only that is given) and the serving in
// grams; kept in storage so a product is asked for once. null: not there or no usable energy.
async function lookup(code) {
  const cached = storage.get("off:" + code);
  if (cached) return cached;
  const res = await fetch(OFF + code + ".json?fields=product_name,brands,nutriments,serving_quantity", { headers: { "User-Agent": AGENT } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error("HTTP " + res.status);
  const body = await res.json();
  const p = body && body.status === 1 ? body.product : null;
  const n = (p && p.nutriments) || {};
  let k = typeof n["energy-kcal_100g"] === "number" ? n["energy-kcal_100g"] : typeof n["energy-kj_100g"] === "number" ? n["energy-kj_100g"] / KJ : null;
  if (!p || k === null || k < 0 || k > 900) return null;
  const name = [p.product_name, p.brands ? String(p.brands).split(",")[0].trim() : ""].filter(Boolean).join(", ") || code;
  const serving = typeof p.serving_quantity === "number" && p.serving_quantity > 0 && p.serving_quantity <= 2000 ? Math.round(p.serving_quantity) : null;
  const product = { code: code, name: name, kcal100: Math.round(k), serving: serving };
  storage.set("off:" + code, product);
  return product;
}

async function addPending(grams) {
  const p = storage.get("pending");
  if (!p) return;
  await eat({ name: p.name, kcal: p.kcal100 * grams / 100, amount: grams, unit: "g" }, "barcode");
  storage.remove("pending");
}

on("ui:scan", async (e) => {
  storage.remove("note");
  storage.remove("pending");
  const code = /^\d{8,14}$/.test(String(e.value).trim()) ? String(e.value).trim() : null;
  if (!code) { storage.set("note", "not_found"); return render(); }
  try {
    const product = await lookup(code);
    if (product) storage.set("pending", product); else storage.set("note", "not_found");
    log("Open Food Facts: " + (product ? "found" : "not found or no energy"));
  } catch (err) {
    storage.set("note", "lookup_failed");
    log("Open Food Facts: lookup failed: " + (err && err.message ? err.message : err));
  }
  return render();
});

on("ui:choice", async (e) => {
  const p = storage.get("pending");
  if (e.id === "portion" && p) await addPending(e.value === "serving" && p.serving ? p.serving : 100);
  return render();
});

on("ui:input", async (e) => {
  if (e.id === "name") {
    const name = String(e.value || "").trim().slice(0, 60);
    if (name) storage.set("name", name); else storage.remove("name");
  } else if (e.id === "quick") {
    const name = storage.get("name");
    await eat({ name: name, kcal: fromShown(e.value) }, "quick add");
    storage.remove("name");
  } else if (e.id === "grams") await addPending(Math.round(Number(e.value)));
  return render();
});

on("ui:button", (e) => {
  if (e.id === "cancel") { storage.remove("pending"); storage.remove("note"); }
  return render();
});

on("ui:item", async (e) => {
  if (e.list === "today") {
    if (e.action === "remove") { await food.remove(e.id); log("Calories: removed entry " + e.id); }
    return render();
  }
  const r = recent().find((x) => x.id === e.id);
  if (r && e.action === "forget") storage.set("recent", recent().filter((x) => x.id !== e.id));
  else if (r && !e.action) await eat(r, "again");
  return render();
});

on("WATCH_VALUES_CHANGED", () => render());
on("UNITS_CHANGED", () => render());
every(15, () => render());

at("20:00", async () => {
  if (!settings.reminder) return render();
  const today = dayOf(Date.now());
  const list = await history("food", { from: today, to: today });
  if (!list.length) { phone.notify(t("reminder_title"), t("reminder_text")); log("Calories: reminder sent, nothing entered today"); }
  return render();
});

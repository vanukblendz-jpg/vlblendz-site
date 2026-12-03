import { getStore } from "@netlify/blobs";

/* ---- shared rules (keep in step with public/index.html) ---- */
const STEP = 45, OPEN = 12 * 60, CLOSE = 16 * 60, FIRST = OPEN - STEP * 5, LAST = 22 * 60;
const SERVICES = { cut: { mins: 45, days: [1, 2, 3, 4] }, content: { mins: 120, days: [5, 6] } };
const TZ = "Europe/Oslo";

const pad = n => String(n).padStart(2, "0");
const hm = m => pad(Math.floor(m / 60)) + ":" + pad(m % 60);
const slotKeys = (day, start, mins) => { const k = []; for (let m = start; m < start + mins; m += STEP) k.push(day + "_" + hm(m).replace(":", "")); return k; };
const emailOk = e => /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(e);
const mailKey = e => { let v = String(e || "").trim().toLowerCase(); const at = v.indexOf("@"); if (at > 0 && /@(gmail|googlemail)\.com$/.test(v)) v = v.slice(0, at).split("+")[0].replace(/\./g, "") + "@gmail.com"; return v.replace(/[^a-z0-9]/g, "_"); };
const rand = n => { const a = new Uint8Array(n); crypto.getRandomValues(a); return Array.from(a, b => "abcdefghijklmnopqrstuvwxyz0123456789"[b % 36]).join(""); };
const clip = (v, n) => String(v ?? "").trim().slice(0, n);

function osloNow() {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, mins: +p.hour * 60 + +p.minute };
}
const weekday = day => { const [y, m, d] = day.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
const dayDiff = (a, b) => { const t = s => { const [y, m, d] = s.split("-").map(Number); return Date.UTC(y, m - 1, d); }; return Math.round((t(b) - t(a)) / 864e5); };

function busyFor(busy, day) {
  const v = busy && busy.days && busy.days[day];
  if (typeof v === "string") return v ? v.split(",").map(x => x.split("-").map(Number)) : [];
  return weekday(day) === 0 ? [[0, 1440]] : [[0, OPEN], [CLOSE, 1440]];
}

/* ---- storage ---- */
const store = () => getStore({ name: "vlblendz", consistency: "strong" });
async function listJSON(s, prefix) {
  const { blobs } = await s.list({ prefix });
  const out = {};
  await Promise.all(blobs.map(async b => { const v = await s.get(b.key, { type: "json" }); if (v != null) out[b.key.slice(prefix.length)] = v; }));
  return out;
}

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const bad = (msg, status = 400) => json({ error: msg }, status);
const publicBooking = b => { if (!b) return null; const { token, ...rest } = b; return rest; };

/* client log: one visit per booking id */
async function logVisit(s, b) {
  const k = mailKey(b.email);
  const c = await s.get("client/" + k, { type: "json" });
  const next = c
    ? { ...c, name: c.name || b.name, visits: { ...(c.visits || {}), [b.id]: b.day } }
    : { name: b.name, email: b.email, first: b.id, firstDay: b.day, visits: { [b.id]: b.day }, drink: false };
  await s.setJSON("client/" + k, next);
}
async function unlogVisit(s, b) {
  const k = mailKey(b.email);
  const c = await s.get("client/" + k, { type: "json" });
  if (!c || !c.visits || !c.visits[b.id]) return;
  const visits = { ...c.visits }; delete visits[b.id];
  if (c.first === b.id && !Object.keys(visits).length) { await s.delete("client/" + k); return; }
  const next = { ...c, visits };
  if (c.first === b.id) { const e = Object.entries(visits).sort((a, z) => String(a[1]).localeCompare(String(z[1]))); next.first = e[0][0]; next.firstDay = e[0][1]; }
  await s.setJSON("client/" + k, next);
}
async function freeSlots(s, b) { await Promise.all((b.slots || []).map(async k => { const v = await s.get("slot/" + k, { type: "json" }); if (v && v.by === b.id) await s.delete("slot/" + k); })); }

/* ---- handlers ---- */
async function availability(s) {
  const [{ blobs }, busy] = await Promise.all([s.list({ prefix: "slot/" }), s.get("meta/busy", { type: "json" })]);
  return json({ taken: blobs.map(b => b.key.slice(5)), busy: busy ? { days: busy.days, from: busy.from } : null });
}

async function book(s, body) {
  const svc = SERVICES[body.svc];
  const day = String(body.day || ""), start = +body.start;
  const name = clip(body.name, 80), email = clip(body.email, 120).toLowerCase(), note = clip(body.note, 500);
  if (!svc) return bad("Unknown service.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isInteger(start)) return bad("Pick a day and time.");
  if (!name) return bad("Add your name.");
  if (!emailOk(email)) return bad("Add a valid email.");
  if (!body.terms || !body.mkt || (body.svc === "content" && !body.film)) return bad("Accept the terms to continue.");
  const now = osloNow(), diff = dayDiff(now.day, day);
  if (diff < 0 || diff > 75) return bad("That day can't be booked.");
  if (!svc.days.includes(weekday(day))) return bad("That service isn't offered that day.");
  if ((start - FIRST) % STEP || start < FIRST || start + svc.mins > LAST) return bad("That time isn't available.");
  if (diff === 0 && start <= now.mins + 30) return bad("That time has passed.");
  const busy = await s.get("meta/busy", { type: "json" });
  if (busyFor(busy, day).some(([a, z]) => start < z && start + svc.mins > a)) return bad("That time isn't available.", 409);

  /* moving an existing booking? */
  let old = null;
  if (body.id && body.token) { old = await s.get("booking/" + body.id, { type: "json" }); if (!old || old.token !== body.token) old = null; }

  const id = rand(10), keys = slotKeys(day, start, svc.mins), got = [];
  for (const k of keys) {
    const cur = await s.get("slot/" + k, { type: "json" });
    if (cur && old && cur.by === old.id) { await s.setJSON("slot/" + k, { by: id }); got.push(k); continue; }
    const r = await s.setJSON("slot/" + k, { by: id }, { onlyIfNew: true });
    if (!r.modified) { await Promise.all(got.map(g => s.delete("slot/" + g))); return bad("Someone just took that time. Please pick another.", 409); }
    got.push(k);
  }
  const b = { id, token: old ? old.token : rand(24), day, start, svc: body.svc, name, email, note, slots: keys, at: Date.now(), terms: "v1", film: body.svc === "content", mkt: true, firstClaim: !!body.firstClaim };
  await s.setJSON("booking/" + id, b);
  if (old) { await freeSlots(s, { ...old, slots: old.slots.filter(k => !keys.includes(k)) }); await s.delete("booking/" + old.id); await unlogVisit(s, old); }
  await logVisit(s, b);
  return json({ booking: publicBooking(b), id, token: b.token });
}

async function cancel(s, body) {
  const b = await s.get("booking/" + String(body.id || ""), { type: "json" });
  if (!b || b.token !== body.token) return bad("Booking not found.", 404);
  await freeSlots(s, b); await s.delete("booking/" + b.id); await unlogVisit(s, b);
  return json({ ok: true });
}

async function mine(s, url) {
  const b = await s.get("booking/" + (url.searchParams.get("id") || ""), { type: "json" });
  if (!b || b.token !== url.searchParams.get("token")) return json({ booking: null });
  return json({ booking: publicBooking(b) });
}

async function unsubscribe(s, body) {
  const email = clip(body.email, 120).toLowerCase();
  if (!emailOk(email)) return bad("Enter a valid email.");
  await s.setJSON("unsub/" + mailKey(email), { email, at: Date.now(), via: body.via === "email" ? "email" : "page" });
  return json({ ok: true });
}

/* ---- owner / automation ---- */
async function admin(s, req, path, body) {
  const key = process.env.ADMIN_KEY;
  if (!key || req.headers.get("x-admin-key") !== key) return bad("Wrong owner key.", 401);
  const [, , what] = path.split("/"); // admin/<what>
  if (what === "data" && req.method === "GET") {
    const [bookings, sent, clients, unsub, cal, busy] = await Promise.all([listJSON(s, "booking/"), listJSON(s, "sent/"), listJSON(s, "client/"), listJSON(s, "unsub/"), listJSON(s, "cal/"), s.get("meta/busy", { type: "json" })]);
    for (const b of Object.values(bookings)) delete b.token;
    return json({ bookings: Object.values(bookings), sent, clients, unsub, cal, busy, today: osloNow().day });
  }
  if (req.method !== "POST") return bad("Use POST.", 405);
  const okKey = v => typeof v === "string" && /^[A-Za-z0-9_\-]{1,160}$/.test(v);
  switch (what) {
    case "busy":
      if (!body.days || typeof body.days !== "object") return bad("days missing");
      await s.setJSON("meta/busy", { days: body.days, from: body.from || osloNow().day, at: Date.now() });
      return json({ ok: true });
    case "sent":
      if (!okKey(body.key)) return bad("key");
      if (body.on === false) await s.delete("sent/" + body.key); else await s.setJSON("sent/" + body.key, { at: Date.now(), ...(body.info || {}) });
      return json({ ok: true });
    case "cal":
      if (!okKey(body.key)) return bad("key");
      if (body.remove) await s.delete("cal/" + body.key); else await s.setJSON("cal/" + body.key, { id: String(body.eventId || ""), day: String(body.day || "") });
      return json({ ok: true });
    case "client": {
      if (!okKey(body.key)) return bad("key");
      if (body.remove) { await s.delete("client/" + body.key); return json({ ok: true }); }
      if (body.patch) { const c = await s.get("client/" + body.key, { type: "json" }); if (!c) return bad("not found", 404); await s.setJSON("client/" + body.key, { ...c, ...body.patch }); return json({ ok: true }); }
      if (!body.data) return bad("data");
      await s.setJSON("client/" + body.key, body.data);
      return json({ ok: true });
    }
    case "unsub":
      if (!emailOk(String(body.email || ""))) return bad("email");
      if (body.remove) await s.delete("unsub/" + mailKey(body.email)); else await s.setJSON("unsub/" + mailKey(body.email), { email: String(body.email).toLowerCase(), at: Date.now(), via: body.via || "email" });
      return json({ ok: true });
    case "hold": {
      /* block a time (e.g. a Christmas fresh-up booked by email) */
      const day = String(body.day || ""), start = +body.start, mins = +body.mins || STEP;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isInteger(start)) return bad("day/start");
      const by = "hold_" + rand(6), keys = slotKeys(day, start - ((start - FIRST) % STEP + STEP) % STEP, mins + ((start - FIRST) % STEP + STEP) % STEP);
      for (const k of keys) await s.setJSON("slot/" + k, { by, label: clip(body.label, 80) });
      return json({ ok: true, slots: keys });
    }
    case "cancel": {
      const b = await s.get("booking/" + String(body.id || ""), { type: "json" });
      if (!b) return bad("not found", 404);
      await freeSlots(s, b); await s.delete("booking/" + b.id); await unlogVisit(s, b);
      return json({ ok: true });
    }
  }
  return bad("Unknown action.", 404);
}

export default async (req) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api\/?/, "").replace(/\/$/, "");
  let body = {};
  if (req.method === "POST") { try { body = await req.json(); } catch { return bad("Bad JSON."); } }
  const s = store();
  try {
    if (path === "availability" && req.method === "GET") return await availability(s);
    if (path === "mine" && req.method === "GET") return await mine(s, url);
    if (path === "book" && req.method === "POST") return await book(s, body);
    if (path === "cancel" && req.method === "POST") return await cancel(s, body);
    if (path === "unsubscribe" && req.method === "POST") return await unsubscribe(s, body);
    if (path.startsWith("admin/")) return await admin(s, req, "x/" + path, body);
    return bad("Not found.", 404);
  } catch (e) {
    console.error(e);
    return bad("Something went wrong. Please try again.", 500);
  }
};

export const config = { path: "/api/*" };

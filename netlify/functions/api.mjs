import { getStore } from "@netlify/blobs";
import nodemailer from "nodemailer";
import crypto from "node:crypto";
import dns from "node:dns/promises";
import { ImapFlow } from "imapflow";

/* ---- shared rules (keep in step with public/index.html) ---- */
const STEP = 45, OPEN = 12 * 60, CLOSE = 16 * 60, FIRST = OPEN - STEP * 5, LAST = 22 * 60;
const SERVICES = { cut: { mins: 45, days: [1, 2, 3, 4] }, content: { mins: 120, days: [5, 6] }, fresh: { mins: 45, days: [1, 2, 3, 4, 5, 6] } };
const SVC_NAME = { cut: "Haircut", content: "Content cut", fresh: "Gratis juleklipp" };
const TZ = "Europe/Oslo";

const pad = n => String(n).padStart(2, "0");
const hm = m => pad(Math.floor(m / 60)) + ":" + pad(m % 60);
/* taken time is stored in 15-minute chunks, so 45-min and 2-hour grids can't overlap unnoticed */
const CHUNK = 15;
/* content cuts: 12:00–18:00, only this week and next week */
const CONTENT_FROM = 12 * 60, CONTENT_TO = 18 * 60;
const inTwoWeeks = (today, day) => { const d = dayDiff(today, day); return d >= 0 && d + (weekday(today) + 6) % 7 < 14; };
const slotKeys = (day, start, mins) => { const k = []; for (let m = start - ((start % CHUNK) + CHUNK) % CHUNK; m < start + mins; m += CHUNK) k.push(day + "_" + hm(m).replace(":", "")); return k; };
const gridOf = svc => svc === "content" ? 120 : STEP;
const onGrid = (svc, start) => (((start - OPEN) % gridOf(svc)) + gridOf(svc)) % gridOf(svc) === 0;
const emailOk = e => /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(e);
/* does the email's domain exist and take mail? Unsure (slow DNS, other errors) counts as yes */
const gone = e => e && (e.code === "ENOTFOUND" || e.code === "ENODATA");
async function domainOk(email) {
  const dom = String(email).split("@")[1] || "";
  const check = (async () => {
    try { const mx = await dns.resolveMx(dom); return !mx.every(m => !m.exchange || m.exchange === "."); }
    catch (e) { if (!gone(e)) return true; try { await dns.resolve4(dom); return true; } catch (e2) { if (!gone(e2)) return true; }
      /* only say no if lookups work at all (gmail.com resolves) */
      try { await dns.resolveMx("gmail.com"); return false; } catch (e3) { return true; } }
  })();
  return Promise.race([check, new Promise(res => setTimeout(() => res(true), 2500))]);
}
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
  return weekday(day) === 0 ? [[0, 1440]] : [[0, OPEN], [weekday(day) >= 5 ? 18 * 60 : CLOSE, 1440]];
}


/* ---- instant confirmation email (needs GMAIL_USER + GMAIL_APP_PASSWORD in Netlify) ---- */
const SITE = "https://vlblendz-site.netlify.app";
const ADDRESS = "Ordfører Tveteraas gate 1";
const MAP = "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(ADDRESS + ", Norway");
const MAP_BTN = { label: "Vis vei", href: MAP };
const osloDayOf = ms => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
const NWD = ["søndag", "mandag", "tirsdag", "onsdag", "torsdag", "fredag", "lørdag"];
const NMO = ["januar", "februar", "mars", "april", "mai", "juni", "juli", "august", "september", "oktober", "november", "desember"];
const noDate = (day, m) => { const [, mo, d] = day.split("-").map(Number); return `${NWD[weekday(day)]} ${d}. ${NMO[mo - 1]} kl. ${hm(m)}`; };
const escH = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const manageLink = b => `${SITE}/#b=${b.id}.${b.token}`;
function emailHtml(text, link) {
  const stop = "mailto:vanukblendz@gmail.com?subject=STOPP";
  const links = (Array.isArray(link) ? link : link ? [link] : []);
  const btn = links.length ? `<p style="padding:0 20px 20px;margin:0">${links.map((l, i) => `<a href="${l.href}" style="display:inline-block;margin:0 8px 8px 0;background:${i === 0 && l.main ? "#d8262d" : "#12305c"};color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 18px;border-radius:8px">${escH(l.label)}</a>`).join("")}</p>` : "";
  return `<div style="background:#ffffff;font-family:Arial,Helvetica,sans-serif;color:#12305c;max-width:560px;margin:0 auto"><div style="background:#12305c;color:#ffffff;font-weight:bold;font-size:22px;padding:16px 20px">VL.Blendz</div><p style="font-size:16px;line-height:1.5;padding:20px;margin:0;color:#1b2333;white-space:pre-line">${escH(text)}</p>${btn}<div style="padding:0 20px 20px;font-size:12px;color:#7a8394"><p style="margin:0 0 12px">Instagram @vl.blendz · TikTok @vl.blendz</p><a href="${stop}" style="display:inline-block;background:#d8262d;color:#ffffff;text-decoration:none;font-weight:bold;padding:8px 14px;border-radius:6px">Meld meg av</a><p style="margin:12px 0 0">Eller meld deg av her: <a href="${SITE}/#unsubscribe" style="color:#7a8394">${SITE}/#unsubscribe</a></p></div></div>`;
}
const emailText = (text, link) => `${text}${(Array.isArray(link) ? link : link ? [link] : []).map(l => `\n\n${l.label}: ${l.href}`).join("")}\n\n--\nInstagram @vl.blendz · TikTok @vl.blendz\nMeld meg av: svar STOPP på denne e-posten, eller gå til ${SITE}/#unsubscribe`;
/* Gmail login: Netlify env vars if set, otherwise saved from the owner view (meta/mail, never sent back out) */
async function mailCreds() {
  if (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD) return { user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASSWORD.replace(/\s+/g, "") };
  const m = await store().get("meta/mail", { type: "json" });
  return m && m.user && m.pass ? m : null;
}
const mailOn = async () => !!(await mailCreds());
/* calendar invite (.ics): same UID for the life of a booking, so moves update and cancels remove it in the client's calendar */
const icsDate = (day, m) => day.replace(/-/g, "") + "T" + hm(m).replace(":", "") + "00";
const icsEsc = v => String(v ?? "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const OSLO_TZ = ["BEGIN:VTIMEZONE", "TZID:Europe/Oslo", "BEGIN:DAYLIGHT", "TZOFFSETFROM:+0100", "TZOFFSETTO:+0200", "TZNAME:CEST", "DTSTART:19700329T020000", "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU", "END:DAYLIGHT", "BEGIN:STANDARD", "TZOFFSETFROM:+0200", "TZOFFSETTO:+0100", "TZNAME:CET", "DTSTART:19701025T030000", "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU", "END:STANDARD", "END:VTIMEZONE"];
function ics(b, method, organizer) {
  const svc = SERVICES[b.svc] || { mins: 45 }, now = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
  const lines = ["BEGIN:VCALENDAR", "PRODID:-//VL.Blendz//Booking//NO", "VERSION:2.0", "CALSCALE:GREGORIAN", "METHOD:" + method, ...OSLO_TZ, "BEGIN:VEVENT",
    `UID:${b.uid || b.id}@vlblendz-site.netlify.app`, "SEQUENCE:" + ((b.seq || 0) + (method === "CANCEL" ? 1 : 0)), "DTSTAMP:" + now,
    `DTSTART;TZID=Europe/Oslo:${icsDate(b.day, b.start)}`, `DTEND;TZID=Europe/Oslo:${icsDate(b.day, b.start + svc.mins)}`,
    "SUMMARY:" + icsEsc(`${SVC_NAME[b.svc] || "Klipp"} hos VL.Blendz`),
    "DESCRIPTION:" + icsEsc(`Endre eller avbestill: ${manageLink(b)}\nInstagram @vl.blendz`), "LOCATION:" + icsEsc(ADDRESS),
    ...(method === "PUBLISH" ? [] : [`ORGANIZER;CN=VL.Blendz:mailto:${organizer}`, `ATTENDEE;CN="${String(b.name || "").replace(/["\r\n]/g, "")}";ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;RSVP=FALSE:mailto:${b.email}`]),
    "STATUS:" + (method === "CANCEL" ? "CANCELLED" : "CONFIRMED"), "TRANSP:OPAQUE", "END:VEVENT", "END:VCALENDAR"];
  return lines.join("\r\n");
}
async function sendMail(to, subject, text, link, cal, owner) {
  const c = await mailCreds();
  if (!c) return null;
  const { user, pass } = c;
  try {
    const t = nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user, pass } });
    const msg = { from: `"VL.Blendz" <${user}>`, to, subject, text: owner ? text : emailText(text, link), html: emailHtml(text, link) };
    if (owner) msg.html = msg.html.replace(/<div style="padding:0 20px 20px;font-size:12px[\s\S]*<\/div><\/div>$/, "</div>");
    if (cal) msg.icalEvent = { method: cal.method, filename: cal.method === "CANCEL" ? "avbestilt.ics" : "invite.ics", content: ics(cal.b, cal.method, user) };
    const info = await t.sendMail(msg);
    return info.messageId || "sent";
  } catch (e) { console.error("email failed", e && e.message); return null; }
}
const CHANGE = b => ({ label: "Endre eller avbestill timen", href: manageLink(b) });
const freeLink = b => `${SITE}/#free=${b.id}.${b.token}`;
const FREE_BTN = b => ({ label: "Book din GRATIS juleklipp", href: freeLink(b), main: true });
/* kind: "new" (booked), "moved" (client moved it), "owner-moved" */
async function sendConfirm(s, b, kind = "new") {
  const when = noDate(b.day, b.start), content = b.svc === "content", fresh = b.svc === "fresh";
  let text = kind === "new"
      ? (fresh ? `Din GRATIS juleklipp er booket: ${when}. Sees!`
        : content ? `yoo da er du klar for time hos Vanuk (vl.blendz) på ${when} og får GRATIS cut før julen, den 24. når som helst. Book tid for din gratis klipp med knappen under, når det passer deg.`
        : `yoo da er du klar for time hos Vanuk (vl.blendz) på ${when}`)
    : kind === "moved" ? `Timen din er flyttet. Ny tid: ${when}. Sees!`
    : kind === "owner-changed" ? `Hei! Vanuk har endret timen din til ${SVC_NAME[b.svc] || "ny time"}, ${when}.${content ? " Med content cut får du også GRATIS cut før julen, den 24. når som helst. Book den gratis klippen med knappen under." : ""} Passer ikke det, kan du endre eller avbestille med knappen under, eller sende meg en DM på Instagram @vl.blendz.`
    : `Hei! Vanuk har flyttet timen din til ${when}. Passer ikke det, kan du endre eller avbestille med knappen under, eller sende meg en DM på Instagram @vl.blendz.`;
  text += `\n\nAdresse: ${ADDRESS}`;
  const subject = kind === "new" ? (fresh ? "Din gratis juleklipp er booket" : "Timen din hos VL.Blendz er booket") : kind === "owner-changed" ? "Timen din hos VL.Blendz er endret" : "Timen din hos VL.Blendz er flyttet";
  const id = await sendMail(b.email, subject, text, content && (kind === "new" || kind === "owner-changed") ? [FREE_BTN(b), CHANGE(b), MAP_BTN] : [CHANGE(b), MAP_BTN], String(b.id).startsWith("test_") ? null : { b, method: "REQUEST" });
  if (id && !String(b.id).startsWith("test_")) await s.setJSON("sent/" + b.id + "_confirm", { at: Date.now(), via: "site", messageId: id });
  return !!id;
}
/* alert to the owner only (no unsubscribe footer). Skipped when the owner books with his own email: he gets the customer email anyway */
/* emails that bounced ("Address not found") since a time: read from the Gmail inbox over IMAP with the same app password */
async function bouncedSince(sinceMs) {
  const c = await mailCreds(), out = new Set();
  if (!c) return out;
  const client = new ImapFlow({ host: "imap.gmail.com", port: 993, secure: true, auth: { user: c.user, pass: c.pass }, logger: false });
  const work = (async () => {
    await client.connect();
    const lock = await client.getMailboxLock("INBOX");
    try {
      const uids = await client.search({ from: "mailer-daemon", since: new Date(sinceMs - 864e5) }, { uid: true });
      if (uids && uids.length) for await (const m of client.fetch(uids.slice(-40), { source: true, internalDate: true }, { uid: true })) {
        if (m.internalDate && new Date(m.internalDate).getTime() < sinceMs - 60e3) continue;
        const t = m.source.toString("utf8");
        for (const x of t.matchAll(/Final-Recipient:\s*rfc822;\s*<?([^\s<>;]+@[^\s<>;]+)/gi)) out.add(x[1].toLowerCase());
      }
    } finally { lock.release(); }
    await client.logout();
  })();
  try { await Promise.race([work, new Promise((_, no) => setTimeout(() => no(new Error("imap timeout")), 7000))]); }
  catch (e) { console.error("bounce check", e.message); try { client.close(); } catch (e2) {} }
  return out;
}
const isBounced = (bounces, b) => !!(bounces[b.id] && bounces[b.id].email === b.email);
async function flagBounce(s, b) {
  const f = await s.get("bounce/" + b.id, { type: "json" });
  if (f && f.email === b.email) return;
  await s.setJSON("bounce/" + b.id, { email: b.email, at: Date.now() });
  await notifyOwner("E-posten til en kunde virker ikke", `E-posten ${b.email} (${b.name}) finnes ikke, så bekreftelsen kom ikke fram.\nTime: ${noDate(b.day, b.start)}\n\nSiden ber kunden rette e-posten. Kan du, send en DM så han får beskjed.`, b);
}
/* the done screen asks a few seconds after booking: did the confirmation bounce? */
async function delivery(s, url) {
  const b = await findMine(s, url.searchParams.get("id"), url.searchParams.get("token"));
  if (!b) return json({ bounced: false });
  const f = await s.get("bounce/" + b.id, { type: "json" });
  if (f && f.email === b.email) return json({ bounced: true, email: b.email });
  const sent = await s.get("sent/" + b.id + "_confirm", { type: "json" });
  if (!sent || Date.now() - sent.at > 6 * 3600e3) return json({ bounced: false });
  if ((await bouncedSince(sent.at)).has(b.email)) { await flagBounce(s, b); return json({ bounced: true, email: b.email }); }
  return json({ bounced: false });
}
/* the client types the right email: update the booking and send the confirmation again */
async function fixEmail(s, body) {
  const b = await findMine(s, body.id, body.token);
  if (!b) return bad("Booking not found.", 404);
  const f = await s.get("bounce/" + b.id, { type: "json" });
  if (!f || f.email !== b.email) return bad("Your email already works.", 409);
  const email = clip(body.email, 120).toLowerCase();
  if (!emailOk(email)) return bad("That email isn't valid. It should look like navn@gmail.com.");
  if (email === b.email) return bad("That's the same email that didn't work. Check the spelling.");
  if (!(await domainOk(email))) return bad(`That email doesn't exist: we can't find "@${email.split("@")[1]}". Check the spelling.`);
  await unlogVisit(s, b);
  const nb = { ...b, email };
  await s.setJSON("booking/" + b.id, nb);
  await logVisit(s, nb);
  await s.delete("sent/" + b.id + "_confirm");
  const emailed = await sendConfirm(s, nb, "new").catch(() => false);
  await notifyOwner("Kunden rettet e-posten sin", `${b.name} rettet e-posten fra ${b.email} til ${email}. Bekreftelsen er sendt på nytt.\nTime: ${noDate(b.day, b.start)}`, nb);
  return json({ ok: true, email, emailed });
}

async function notifyOwner(subject, text, b) {
  const c = await mailCreds();
  if (!c || (b && mailKey(b.email) === mailKey(c.user))) return;
  await sendMail(c.user, "[Varsel] " + subject, "Bare til deg, kunden ser ikke denne.\n\n" + text, null, null, true);
}

/* ---- Google Calendar, direct (service account the owner shared his calendar with) ---- */
const CAL_ID = "vanuk.blendz@gmail.com";
let gTok = null;
const b64u = v => Buffer.from(v).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
async function gToken(sa) {
  if (gTok && gTok.who === sa.client_email && gTok.exp > Date.now() + 60e3) return gTok.t;
  const now = Math.floor(Date.now() / 1000);
  const head = b64u(JSON.stringify({ alg: "RS256", typ: "JWT" })), claim = b64u(JSON.stringify({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/calendar", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
  const sig = crypto.createSign("RSA-SHA256").update(head + "." + claim).sign(sa.private_key, "base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=" + head + "." + claim + "." + sig });
  const d = await r.json();
  if (!d.access_token) throw new Error("google token: " + (d.error_description || d.error || r.status));
  gTok = { t: d.access_token, exp: Date.now() + (d.expires_in || 3600) * 1000, who: sa.client_email };
  return gTok.t;
}
async function gcal(s, method, path, body) {
  const sa = await s.get("meta/gcal", { type: "json" });
  if (!sa) return null;
  const r = await fetch("https://www.googleapis.com/calendar/v3/calendars/" + encodeURIComponent(CAL_ID) + path, { method, headers: { authorization: "Bearer " + await gToken(sa), "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 204 || r.status === 404 || r.status === 410) return {};
  const d = await r.json();
  if (!r.ok) throw new Error("google calendar " + r.status + ": " + (d.error && d.error.message));
  return d;
}
const gEvent = b => {
  const mins = (SERVICES[b.svc] || { mins: 45 }).mins, t = m => `${b.day}T${hm(m)}:00`;
  return { summary: `${SVC_NAME[b.svc] || "Klipp"}: ${b.name}`, status: "confirmed", location: ADDRESS, start: { dateTime: t(b.start), timeZone: TZ }, end: { dateTime: t(b.start + mins), timeZone: TZ },
    description: `Email: ${b.email}\nMessage: ${b.note || "-"}${b.parent ? `\nParent: ${b.parent}` : ""}\nBooked on vlblendz-site.netlify.app [vlb]` };
};
/* new or moved booking: keep the same calendar event when moving */
async function gcalPut(s, b, old) {
  try {
    const prev = old && await s.get("cal/" + old.id, { type: "json" });
    let ev = prev && prev.id ? await gcal(s, "PATCH", "/events/" + encodeURIComponent(prev.id), gEvent(b)) : null;
    if (ev && !ev.id) ev = null; // event was deleted: make a new one
    if (!ev) ev = await gcal(s, "POST", "/events", gEvent(b));
    if (!ev) return;
    await s.setJSON("cal/" + b.id, { id: ev.id, day: b.day });
    if (old) await s.delete("cal/" + old.id);
  } catch (e) { console.error("calendar add failed", e.message); }
}
async function gcalDrop(s, b) {
  try {
    const c = await s.get("cal/" + b.id, { type: "json" });
    if (!c || !c.id || !(await s.get("meta/gcal", { type: "json" }))) return;
    await gcal(s, "DELETE", "/events/" + encodeURIComponent(c.id));
    await s.delete("cal/" + b.id);
  } catch (e) { console.error("calendar delete failed", e.message); }
}

/* ---- storage ---- */
const store = () => getStore({ name: "vlblendz", consistency: "strong" });
/* monthly counters for the business overview (cancellations, moves) */
async function bump(s, field) { const k = "stats/" + osloNow().day.slice(0, 7), v = (await s.get(k, { type: "json" })) || {}; v[field] = (v[field] || 0) + 1; await s.setJSON(k, v); }
async function listJSON(s, prefix) {
  const { blobs } = await s.list({ prefix });
  const out = {};
  await Promise.all(blobs.map(async b => { const v = await s.get(b.key, { type: "json" }); if (v != null) out[b.key.slice(prefix.length)] = v; }));
  return out;
}

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const bad = (msg, status = 400) => json({ error: msg }, status);
const publicBooking = b => { if (!b) return null; const { token, freeOf, ...rest } = b; return rest; };

/* client log: one visit per booking id */
async function logVisit(s, b) {
  if (b.svc === "fresh") return;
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
  if (!(await domainOk(email))) return bad(`That email doesn't exist: we can't find "@${email.split("@")[1]}". Check the spelling.`);
  if (!body.terms || (body.svc === "content" && !body.film)) return bad("Accept the terms to continue.");
  if (body.svc === "fresh" && day >= osloNow().day.slice(0, 4) + "-12-24") return bad("The free fresh-up must be before 24 December.");
  const now = osloNow(), diff = dayDiff(now.day, day);
  if (diff < 0 || diff > 75) return bad("That day can't be booked.");
  if (!svc.days.includes(weekday(day))) return bad("That service isn't offered that day.");
  if (!onGrid(body.svc, start) || start < FIRST || start + svc.mins > LAST) return bad("That time isn't available.");
  if (body.svc === "content" && (!inTwoWeeks(osloNow().day, day) || start < CONTENT_FROM || start + svc.mins > CONTENT_TO)) return bad("Content cuts can be booked this week and next week, 12:00–18:00.");
  if (diff === 0 && start <= now.mins + 30) return bad("That time has passed.");
  const busy = await s.get("meta/busy", { type: "json" });
  if (busyFor(busy, day).some(([a, z]) => start < z && start + svc.mins > a)) return bad("That time isn't available.", 409);

  /* moving an existing booking? */
  let old = null;
  if (body.id && body.token) old = await findMine(s, body.id, body.token);

  /* content cuts are filmed: 18+ confirms, under 18 needs a parent's name and phone */
  let parent = "";
  if (body.svc === "content") {
    if (body.minor) {
      const pn = clip(body.parentName, 80), pp = clip(body.parentPhone, 30);
      if (!pn || !/^\+?[\d\s]{8,}$/.test(pp)) return bad("Under 18: add a parent's name and phone number.");
      parent = `${pn}, ${pp}`;
    } else if (!body.adult && !(old && old.svc === "content")) return bad("Content cuts: confirm you are 18 or older, or add a parent.");
    if (!parent && old && old.parent) parent = old.parent;
  }

  /* the free fresh-up: only with the link from a content cut, once per content cut */
  let freeOf = null;
  if (body.svc === "fresh") {
    if (old && old.svc === "fresh") freeOf = old.freeOf;
    else {
      const src = await findMine(s, body.freeId, body.freeToken);
      if (!src || src.svc !== "content") return bad("Open the free fresh-up link from your content cut email to book it.", 403);
      if (await s.get("free/" + src.token, { type: "json" })) return bad("You have already booked your free fresh-up. Use the link in its email to change it.", 409);
      freeOf = src.token;
    }
  } else if (old && old.svc === "fresh") return bad("Your free fresh-up can only be moved to another time, not changed to another service.");

  const fields = { day, start, svc: body.svc, name, email, note, terms: "v1", film: body.svc === "content", mkt: !!body.mkt, firstClaim: !!body.firstClaim };
  if (freeOf) fields.freeOf = freeOf;
  if (parent) fields.parent = parent;
  if (freeOf && !old) { const r = await s.setJSON("free/" + freeOf, { at: Date.now() }, { onlyIfNew: true }); if (!r.modified) return bad("You have already booked your free fresh-up.", 409); }
  const known = !!body.mkt || !!old || !!(await s.get("client/" + mailKey(email), { type: "json" })) || !!(await s.get("unsub/" + mailKey(email), { type: "json" }));
  const b = await place(s, old, fields);
  /* no follow-up emails unless they ticked the box (new clients only; returning clients keep their earlier choice) */
  if (!known)
    await s.setJSON("unsub/" + mailKey(email), { email, at: Date.now(), via: "booking" });
  if (!b && freeOf && !old) await s.delete("free/" + freeOf);
  if (!b) return bad("Someone just took that time. Please pick another.", 409);
  const emailed = await sendConfirm(s, b, old ? "moved" : "new");
  const what = `${SVC_NAME[b.svc] || "Time"}: ${noDate(b.day, b.start)}`;
  await notifyOwner(old ? `Flyttet: ${b.name} – ${noDate(b.day, b.start)}` : `Ny booking: ${b.name} – ${noDate(b.day, b.start)}`,
    `${old ? `${b.name} flyttet timen sin.\nFør: ${noDate(old.day, old.start)}\nNå: ` : `${b.name} har booket.\n`}${what}\nE-post: ${b.email}${b.note ? `\nMelding: ${b.note}` : ""}${b.parent ? `\nForelder (under 18): ${b.parent}` : ""}\n\nSe alle timer: ${SITE}/owner`, b);
  return json({ booking: publicBooking(b), id: b.id, token: b.token, emailed });
}

/* take the slots, save the booking, retire the old one if moving. Returns null if a slot is taken. */
async function place(s, old, f) {
  const svc = SERVICES[f.svc], id = rand(10), keys = slotKeys(f.day, f.start, svc.mins), got = [];
  for (const k of keys) {
    const cur = await s.get("slot/" + k, { type: "json" });
    if (cur && old && cur.by === old.id) { await s.setJSON("slot/" + k, { by: id }); got.push(k); continue; }
    const r = await s.setJSON("slot/" + k, { by: id }, { onlyIfNew: true });
    if (!r.modified) { await Promise.all(got.map(g => s.delete("slot/" + g))); return null; }
    got.push(k);
  }
  const b = { ...f, id, token: old ? old.token : rand(24), slots: keys, at: Date.now(), uid: (old && (old.uid || old.id)) || f.uid || rand(16), seq: old ? (old.seq || 0) + 1 : 0 };
  if (old) { b.movedFrom = old.id; await s.setJSON("moved/" + old.id, { to: id }); await bump(s, "moved"); }
  await s.setJSON("booking/" + id, b);
  if (old) {
    await freeSlots(s, { ...old, slots: old.slots.filter(k => !keys.includes(k)) });
    await s.delete("booking/" + old.id); await unlogVisit(s, old);
    /* Christmas follow-ups already sent for the old booking count for the new one */
    for (const k of ["xmas", "week"]) { const v = await s.get(`sent/${old.id}_${k}`, { type: "json" }); if (v) await s.setJSON(`sent/${id}_${k}`, v); }
  }
  await logVisit(s, b);
  await gcalPut(s, b, old);
  return b;
}

/* find a client's booking by id + token, following moves so old email links keep working */
async function findMine(s, id, token) {
  id = String(id || "");
  for (let i = 0; i < 12 && /^[a-z0-9]{1,20}$/.test(id); i++) {
    const b = await s.get("booking/" + id, { type: "json" });
    if (b) return b.token === token ? b : null;
    const m = await s.get("moved/" + id, { type: "json" });
    if (!m) return null; id = m.to;
  }
  return null;
}

async function freeInfo(s, url) {
  const src = await findMine(s, url.searchParams.get("id"), url.searchParams.get("token"));
  if (!src || src.svc !== "content") return json({ ok: false });
  const used = await s.get("free/" + src.token, { type: "json" });
  return json({ ok: true, name: src.name, email: src.email, used: !!used, until: osloNow().day.slice(0, 4) + "-12-23" });
}
/* remove a booking for good (cancel), freeing its slots and its free fresh-up claim */
async function retire(s, b) {
  await gcalDrop(s, b);
  await freeSlots(s, b); await s.delete("booking/" + b.id); await unlogVisit(s, b);
  if (b.svc === "fresh" && b.freeOf) await s.delete("free/" + b.freeOf);
}

async function cancel(s, body) {
  const b = await findMine(s, body.id, body.token);
  if (!b || b.token !== body.token) return bad("Booking not found.", 404);
  await retire(s, b); await bump(s, "cancel");
  if (b.day >= osloNow().day) {
    await sendMail(b.email, "Timen din hos VL.Blendz er avbestilt", `Timen din ${noDate(b.day, b.start)} er avbestilt. Vil du booke en ny tid, finner du ledige tider her: ${SITE}`, null, { b, method: "CANCEL" });
    await notifyOwner(`Avbestilt: ${b.name} – ${noDate(b.day, b.start)}`, `${b.name} avbestilte timen ${noDate(b.day, b.start)} på nettsiden. Tiden er ledig igjen.\n\nSe alle timer: ${SITE}/owner`, b);
  }
  return json({ ok: true });
}

async function mine(s, url) {
  const b = await findMine(s, url.searchParams.get("id"), url.searchParams.get("token"));
  if (!b) return json({ booking: null });
  return json({ booking: publicBooking(b) });
}

/* add-to-calendar file for the client's own booking */
async function icsFile(s, url) {
  const b = await findMine(s, url.searchParams.get("id"), url.searchParams.get("token"));
  if (!b) return bad("Booking not found.", 404);
  return new Response(ics(b, "PUBLISH", "vanukblendz@gmail.com"), { headers: { "content-type": "text/calendar; charset=utf-8", "content-disposition": 'attachment; filename="vlblendz.ics"', "cache-control": "no-store" } });
}

/* "lost your link?": email the client the links to their upcoming bookings (same answer either way) */
async function resend(s, body) {
  const email = clip(body.email, 120).toLowerCase();
  if (!emailOk(email)) return bad("Enter a valid email.");
  const mk = mailKey(email), last = await s.get("resend/" + mk, { type: "json" });
  if (last && Date.now() - last.at < 10 * 60e3) return json({ ok: true });
  const today = osloNow().day;
  const mine = Object.values(await listJSON(s, "booking/")).filter(b => mailKey(b.email) === mk && b.day >= today).sort((a, b) => (a.day + hm(a.start)).localeCompare(b.day + hm(b.start)));
  if (!mine.length) return json({ ok: true });
  await s.setJSON("resend/" + mk, { at: Date.now() });
  const lines = mine.map(b => `${SVC_NAME[b.svc] || "Time"}: ${noDate(b.day, b.start)}`).join("\n");
  const btns = mine.map(b => ({ label: mine.length > 1 ? `Endre/avbestill ${noDate(b.day, b.start)}` : "Endre eller avbestill timen", href: manageLink(b) }));
  await sendMail(mine[0].email, "Dine timer hos VL.Blendz", `Her er timene dine:\n${lines}\n\nAdresse: ${ADDRESS}`, [...btns, MAP_BTN]);
  return json({ ok: true });
}

/* reminders, checked every 10 min: day before at 20:00, morning of at 09:00; booked after that time = 30 min after booking */
async function remind(s) {
  const now = osloNow(), sent = new Set(Object.keys(await listJSON(s, "sent/"))), out = { evening: 0, morning: 0, bounced: 0 };
  const all = Object.values(await listJSON(s, "booking/")).filter(b => !String(b.id).startsWith("test_"));
  const bounces = await listJSON(s, "bounce/");
  /* catch bounces for clients who left the page before the done screen could ask */
  const recent = all.filter(b => !isBounced(bounces, b) && b.day >= now.day && Date.now() - (b.at || 0) < 2 * 864e5 && sent.has(b.id + "_confirm"));
  if (recent.length) {
    const gone = await bouncedSince(Math.min(...recent.map(b => b.at || Date.now())));
    for (const b of recent) if (gone.has(b.email)) { await flagBounce(s, b); bounces[b.id] = { email: b.email }; out.bounced++; }
  }
  for (const b of all) {
    if (isBounced(bounces, b)) continue;
    const when = noDate(b.day, b.start);
    if (now.mins >= 20 * 60 && dayDiff(now.day, b.day) === 1 && !sent.has(b.id + "_remind") && Date.now() - (b.at || 0) >= 30 * 60e3) {
      const id = await sendMail(b.email, "Påminnelse: timen din i morgen", `yoo! Påminnelse om timen din i morgen, ${when}, hos Vanuk (vl.blendz).\n\nAdresse: ${ADDRESS}\n\nPasser det ikke lenger, kan du endre eller avbestille med knappen under, eller sende meg en DM på Instagram @vl.blendz.`, [CHANGE(b), MAP_BTN]);
      if (id) { await s.setJSON("sent/" + b.id + "_remind", { at: Date.now(), via: "site", messageId: id }); out.evening++; }
    }
    if (now.mins >= 9 * 60 && b.day === now.day && b.start > now.mins + 30 && !sent.has(b.id + "_morning") && Date.now() - (b.at || 0) >= 30 * 60e3) {
      const id = await sendMail(b.email, `Timen din er i dag kl. ${hm(b.start)}`, `God morgen! Sees i dag kl. ${hm(b.start)}.\n\nAdresse: ${ADDRESS}\n\nBlir du forsinket, send meg en DM på Instagram @vl.blendz. Jeg holder timen i 15 min.`, [MAP_BTN, CHANGE(b)]);
      if (id) { await s.setJSON("sent/" + b.id + "_morning", { at: Date.now(), via: "site", messageId: id }); out.morning++; }
    }
  }
  return json({ ok: true, ...out });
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
    const [bounce, bookings, sent, clients, unsub, cal, busy, stats] = await Promise.all([listJSON(s, "bounce/"), listJSON(s, "booking/"), listJSON(s, "sent/"), listJSON(s, "client/"), listJSON(s, "unsub/"), listJSON(s, "cal/"), s.get("meta/busy", { type: "json" }), listJSON(s, "stats/")]);
    for (const b of Object.values(bookings)) { b.link = manageLink(b); if (b.svc === "content") b.freeLink = freeLink(b); delete b.token; delete b.freeOf; }
    return json({ bookings: Object.values(bookings), bounce, sent, clients, unsub, cal, busy, stats, today: osloNow().day, mail: await mailOn(), gcal: ((await s.get("meta/gcal", { type: "json" })) || {}).client_email || "" });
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
      const by = "hold_" + rand(6), keys = slotKeys(day, start, mins);
      for (const k of keys) await s.setJSON("slot/" + k, { by, label: clip(body.label, 80) });
      return json({ ok: true, slots: keys });
    }
    case "calsetup": {
      /* save the Google service account key, then prove it can write to the calendar */
      if (body.remove) { await s.delete("meta/gcal"); return json({ ok: true }); }
      let sa; try { sa = JSON.parse(String(body.key || "")); } catch { return bad("That isn't the JSON key file. Open the downloaded .json file and paste all of it."); }
      if (!sa.client_email || !sa.private_key) return bad("That JSON is not a service account key.");
      const keep = { client_email: sa.client_email, private_key: sa.private_key, at: Date.now() };
      gTok = null;
      try {
        const tok = await gToken(keep);
        const r = await fetch("https://www.googleapis.com/calendar/v3/calendars/" + encodeURIComponent(CAL_ID) + "/events?maxResults=1", { headers: { authorization: "Bearer " + tok } });
        if (!r.ok) return bad(r.status === 404 || r.status === 403 ? `Key works, but your calendar isn't shared yet. Share it with ${sa.client_email} ("Make changes to events"), then try again.` : "Google said " + r.status + ". Is the Google Calendar API enabled?");
      } catch (e) { return bad("Google refused that key: " + e.message); }
      await s.setJSON("meta/gcal", keep);
      /* add upcoming bookings that aren't on the calendar yet */
      const today = osloNow().day; let added = 0;
      for (const b of Object.values(await listJSON(s, "booking/"))) if (b.day >= today && !(await s.get("cal/" + b.id, { type: "json" }))) { await gcalPut(s, b, null); added++; }
      return json({ ok: true, email: sa.client_email, added });
    }
    case "mailsetup": {
      /* save the Gmail app password, then prove it works by emailing the owner */
      if (body.remove) { await s.delete("meta/mail"); return json({ ok: true }); }
      const user = clip(body.user, 120).toLowerCase(), pass = String(body.pass || "").replace(/\s+/g, "");
      if (!emailOk(user) || !/^[a-z]{16}$/i.test(pass)) return bad("Use your Gmail address and the 16-letter app password from Google.");
      try {
        const t = nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user, pass } });
        await t.verify();
      } catch (e) { return bad("Gmail refused that app password. Check it, or make a new one at myaccount.google.com/apppasswords."); }
      await s.setJSON("meta/mail", { user, pass, at: Date.now() });
      const ok = await sendConfirm(s, { id: "test_" + rand(4), token: "test", day: osloNow().day, start: 720, email: user });
      return json({ ok });
    }
    case "reslot": {
      const all = await listJSON(s, "booking/"), want = new Map();
      for (const b of Object.values(all)) { const keys = slotKeys(b.day, b.start, SERVICES[b.svc].mins); for (const k of keys) want.set(k, b.id); if (keys.join() !== (b.slots || []).join()) await s.setJSON("booking/" + b.id, { ...b, slots: keys }); }
      const { blobs } = await s.list({ prefix: "slot/" }); let removed = 0, added = 0;
      for (const x of blobs) { const k = x.key.slice(5), v = await s.get(x.key, { type: "json" }); if (!want.has(k) && !(v && String(v.by).startsWith("hold_"))) { await s.delete(x.key); removed++; } }
      for (const [k, id] of want) { await s.setJSON("slot/" + k, { by: id }); added++; }
      return json({ ok: true, removed, added });
    }
    case "purge": {
      /* privacy: forget clients 6 months after their last visit */
      const cut = new Date(Date.now() - 183 * 864e5).toISOString().slice(0, 10);
      const [all, clients, sent] = await Promise.all([listJSON(s, "booking/"), listJSON(s, "client/"), listJSON(s, "sent/")]);
      let n = 0;
      for (const b of Object.values(all)) if (b.day < cut) { await s.delete("booking/" + b.id); for (const k of Object.keys(sent)) if (k.startsWith(b.id + "_")) await s.delete("sent/" + k); n++; }
      for (const [k, c] of Object.entries(clients)) { const last = Object.values(c.visits || {}).sort().pop() || c.firstDay || ""; if (!last || last < cut) { if (c.first === "before" && !last && (c.at === undefined || c.at > Date.now() - 183 * 864e5)) continue; await s.delete("client/" + k); n++; } }
      for (const [k, v] of Object.entries(await listJSON(s, "bounce/"))) if (!all[k] || all[k].day < cut) await s.delete("bounce/" + k);
      for (const [k, v] of Object.entries(await listJSON(s, "resend/"))) if (!v.at || v.at < Date.now() - 864e5) await s.delete("resend/" + k);
      return json({ ok: true, removed: n, before: cut });
    }
    case "remind": return await remind(s);
    case "testmail": {
      const c = await mailCreds();
      const ok = await sendConfirm(s, { id: "test_" + rand(4), token: "test", day: osloNow().day, start: 720, email: String(body.to || (c && c.user) || "") });
      return json({ ok, configured: !!c });
    }
    case "cancel": {
      const b = await s.get("booking/" + String(body.id || ""), { type: "json" });
      if (!b) return bad("not found", 404);
      await retire(s, b); await bump(s, "cancel");
      let emailed = false;
      if (body.notify && b.day >= osloNow().day) emailed = !!(await sendMail(b.email, "Timen din hos VL.Blendz er avlyst", `Hei ${b.name.split(" ")[0]}! Timen din ${noDate(b.day, b.start)} er dessverre avlyst.${body.reason ? " " + clip(body.reason, 300) : ""} Book en ny tid her: ${SITE} eller send meg en DM på Instagram @vl.blendz.`, null, { b, method: "CANCEL" }));
      return json({ ok: true, emailed });
    }
    case "move": {
      /* owner moves a booking: any grid time, only clashes with other bookings are refused */
      const old = await s.get("booking/" + String(body.id || ""), { type: "json" });
      if (!old) return bad("not found", 404);
      const day = String(body.day || ""), start = +body.start, sid = SERVICES[body.svc] ? body.svc : old.svc, svc = SERVICES[sid];
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isInteger(start) || !onGrid(sid, start) || start < FIRST || start + svc.mins > 24 * 60) return bad("Pick a valid day and time.");
      const { id: _i, token: _t, slots: _s, at: _a, movedFrom: _m, link: _l, ...keep } = old;
      const b = await place(s, old, { ...keep, svc: sid, day, start });
      if (!b) return bad("That time clashes with another booking.", 409);
      let emailed = false;
      if (body.notify) emailed = await sendConfirm(s, b, sid !== old.svc ? "owner-changed" : "owner-moved");
      else await s.setJSON("sent/" + b.id + "_confirm", { at: Date.now(), via: "owner-silent" });
      return json({ ok: true, id: b.id, emailed });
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
    if (path === "free" && req.method === "GET") return await freeInfo(s, url);
    if (path === "checkemail" && req.method === "GET") { const e = clip(url.searchParams.get("e"), 120).toLowerCase(); return json({ ok: emailOk(e) && await domainOk(e) }); }
    if (path === "delivery" && req.method === "GET") return await delivery(s, url);
    if (path === "fixemail" && req.method === "POST") return await fixEmail(s, body);
    if (path === "book" && req.method === "POST") return await book(s, body);
    if (path === "cancel" && req.method === "POST") return await cancel(s, body);
    if (path === "ics" && req.method === "GET") return await icsFile(s, url);
    if (path === "resend" && req.method === "POST") return await resend(s, body);
    if (path === "unsubscribe" && req.method === "POST") return await unsubscribe(s, body);
    if (path.startsWith("admin/")) return await admin(s, req, "x/" + path, body);
    return bad("Not found.", 404);
  } catch (e) {
    console.error(e);
    return bad("Something went wrong. Please try again.", 500);
  }
};

export const config = { path: "/api/*" };

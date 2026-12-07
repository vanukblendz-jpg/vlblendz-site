# VL.Blendz booking site: notes for Claude

Read this first in every new session. Keep it up to date when something changes.

## How the owner (Vanuk) wants to work
- Replies: concise, easy, no more words than needed.
- Suggest first, then wait for a go-ahead before bigger changes.
- Never ask for secrets in chat (Gmail app password, owner key, tokens). Use secure forms only. He declined giving a Netlify token: don't ask again.
- Keep client names and emails out of summaries, commits and outside services.
- Customer emails are Norwegian; the website is English.

## Business facts
- VL.Blendz, barber. Instagram/TikTok @vl.blendz. Gmail vanukblendz@gmail.com (= vanuk.blendz@gmail.com, same inbox, also the Google Calendar).
- Address: Ordfører Tveteraas gate 1. Website shows only the area (Jåttå / Hinna, Stavanger) before booking; exact address only after booking (done screen, emails, calendar invite).
- Open Mon–Thu 12:00–16:00 (haircuts), Fri–Sat 12:00–18:00 (content cuts), Sunday closed.
- Haircut: 45 min, 150 kr, Mon–Thu, starts every 45 min from 12:00.
- Content cut: 120 min, 200 kr, Fri–Sat 12:00–18:00 (starts 12, 14, 16), bookable only this week and next week. Comes with a FREE Christmas fresh-up (45 min, any day before Dec 24), booked through a personal link in the confirmation email. Customers mistake it for a free cut: always say it is a paid 200 kr haircut while he films content, and the free fresh-up is the bonus.
- Running late: chair held 15 minutes.
- First visit: free white Monster. Every 3rd cut free.
- Client data deleted 6 months after last visit (do not change this).

## How it works
- Repo vanukblendz-jpg/vlblendz-site, deployed on Netlify (free plan, no paid features) at https://vlblendz-site.netlify.app. Pushing to main deploys in about 1 minute.
- `public/index.html`: the whole site, including the owner view at `/owner` (= `#admin`, unlocked with the owner key) with a business overview.
- `netlify/functions/api.mjs`: the backend (`/api/*`), data in Netlify Blobs. Admin routes need header `X-Admin-Key` = env `ADMIN_KEY`.
- `netlify/functions/remind.mjs`: runs every 10 min; sends the evening-before (20:00) and morning-of (09:00) reminders, or 30 min after booking if booked later than that.
- The site emails clients instantly (Gmail login saved from the owner view): confirmations with a calendar invite, moves, cancellations, reminders, and "find my booking" links.
- Instant Google Calendar: once the owner pastes a service account key in the owner view (stored in blob meta/gcal), the site adds/moves/deletes calendar events itself on every booking change (`gcalPut`/`gcalDrop` in api.mjs).
- A Claude scheduled task, "VL.Blendz booking emails", runs every 1.5 hours from 08:00 to 22:00 (two schedules). It syncs Google Calendar both ways, sends Christmas emails (content cuts only), answers replies, and runs the daily 6-month cleanup. Its instructions live in the scheduled task itself, so when the email rules change, update both schedules.
- Commits: author "VL.Blendz" <vanukblendz@users.noreply.github.com>.

## Netlify credits (important)
- Free plan: every production deploy (= every push to main) costs credits. On 3 Dec 2026 about 25 pushes used up the month's credits: production deploys are paused until the cycle resets on 2 January.
- Batch changes: test locally, then push once. Never push small fixes one by one.
- Not yet live (pushed while paused): "Undo Monster given" button and removal of the pre-Christmas finder, area-instead-of-address on the site, legal fixes (self-hosted fonts, business details in terms, optional follow-up emails, under-18 parent name+phone for content cuts, privacy line), Confirm-tap fix.
- Follow-up emails are opt-in: a new client who leaves the box unticked gets an unsub/ record (via "booking"), so the automation's follow-ups skip them.
- Content cut under 18: booking stores `parent` (name, phone); shown in owner view, owner alert and calendar.

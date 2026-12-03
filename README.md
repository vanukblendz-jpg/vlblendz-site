# VL.Blendz booking site

Static page (`public/`) plus one Netlify Function (`netlify/functions/api.mjs`) that stores bookings in Netlify Blobs.

## Setup on Netlify
1. Import this repo in Netlify (Add new site → Import from GitHub). Build settings come from `netlify.toml`.
2. Site configuration → Environment variables → add `ADMIN_KEY` with a long secret of your choice.
3. Redeploy. Open `/#admin` and enter the key to see bookings, emails and the client log.

## API
Public: `GET /api/availability`, `GET /api/mine?id&token`, `POST /api/book`, `POST /api/cancel`, `POST /api/unsubscribe`.
Owner (header `X-Admin-Key`): `GET /api/admin/data`, `POST /api/admin/{busy,sent,cal,client,unsub,hold,cancel}`.

Instant confirmation emails: set `GMAIL_USER` (vanukblendz@gmail.com) and `GMAIL_APP_PASSWORD` (a Google app password) in Netlify. Without them, the scheduled automation sends confirmations instead.

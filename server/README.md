# FlightView server

One Cloudflare Worker, `flightview` (https://flightview.rohandighe1.workers.dev): the flights API (D1), flight lookup
and live position, the website (Workers KV `SITE`) and public share links. Sign-in is TripBook's: every request's
`Authorization: Bearer <token>` is checked with TripBook's `GET /api/me` over the `TRIPBOOK` service binding (cached
5 minutes per token), and flights are keyed by the TripBook user id.

| File | What it does |
|---|---|
| `worker.js` | Routing, CORS for `ALLOWED_ORIGINS`, static files from KV (unknown paths without a dot get `index.html`). |
| `auth.js` | TripBook session check; `Dev <name>` sign-in when `ALLOW_DEV_AUTH` is on (local only). |
| `api.js` | The `/api/*` routes and the Flight object (cleaning, distance, duration, status from the clock). |
| `lookup.js` | AeroDataBox, adsbdb and adsb.lol, with timeouts and short caches. |
| `data.js`, `data/` | Airports, airlines and aircraft type names, in memory (`tools/build-data.mjs` writes the JSON). |
| `parse-booking.js` | Reads flights from a confirmation's text or HTML, a pasted itinerary or a Wallet `pass.json` (heuristics, no AI), then looks each one up; the booking's route and times win when the lookup disagrees. |
| `bcbp.js`, `mime.js` | The IATA boarding-pass barcode (BCBP) reader, and a small MIME reader for email (multipart, quoted-printable, base64, charsets). |
| `inbox.js` | The `email()` handler for `flights@foodscape.blog`: matches the sender to an account, adds the flights, logs to `fv_inbox`. |
| `friends.js` | Friends' flights: sharing by email or invite link, following, alerts per friend, `friendWatchers(env, userId)` for push. |
| `tests/` | `node --test` (run in `server/`): the booking parser on synthetic airline and agency emails, BCBP, pass.json, MIME. |

## Endpoints

Public: `GET /api/config` → `{liveStatus}`, `GET /api/airports?q=` → `[Airport]` (up to 12),
`GET /api/airlines?q=` → `[{iata, icao, name, callsign}]` (up to 12), `GET /api/shared/:token` → `{flight, by}`.

Signed in: `GET|POST /api/flights`, `PATCH|DELETE /api/flights/:id`, `POST /api/flights/import`,
`POST /api/flights/:id/refresh`, `POST|DELETE /api/flights/:id/share`, `GET /api/lookup?number=&date=`,
`GET /api/live/:id`, `GET /api/tripbook-flights`, `DELETE /api/me`, and:
- `POST /api/parse` `{text}` or `{pass}` (a Wallet pass.json) → `{drafts, pnr, passenger}` (drafts as in `/api/tripbook-flights`).
- `GET /api/inbox` → `{address, items: [{sender, subject, added, skipped, flights, created}]}`.
- `/api/friends`: `GET` → `{following, sharing, requests, invite}`; `POST {email}`; `POST /:id/accept {shareBack}`;
  `PATCH /:id {alerts}`; `DELETE /:id`; `POST|DELETE /invite`; `GET /invite/:code`; `POST /invite/:code/accept {shareBack}`;
  `GET /flights` (friends' upcoming and in-air flights, without seat, confirmation, notes); `GET /live/:flightId`;
  `GET /suggestions` (TripBook tripmates). Invite links are `<origin>/?join=<code>` and last 30 days.

Shapes of the rest are in `../SPEC.md`; extras:
`from`/`to` may be sent as IATA codes (`"LHR"`), `/api/live` also returns `position.on_ground` and `aircraft.name`,
and TripBook drafts can have `from`/`to` null when neither the trip nor the lookup names the airports.

## Email import (flights@foodscape.blog)

People forward airline and agency confirmations to `flights@foodscape.blog` from the address they sign in with. The
Worker's `email` handler (`inbox.js`) reads the message, finds the account in `fv_users` (filled whenever someone uses
the app) by the envelope sender, the From header or `X-Forwarded-For` (`+tags` ignored, so Gmail's automatic forwarding
works), drops mail that fails DMARC or SPF, adds new flights (duplicates skipped) and logs one `fv_inbox` row. Unknown
senders are ignored without a reply. Nothing is sent back; the app shows the log.

Set up once in the Cloudflare dashboard (this cannot be done from wrangler.toml):
1. Before anything else, look at foodscape.blog's DNS records (Websites → foodscape.blog → DNS). If there are MX
   records already (mail for foodscape.blog goes somewhere today), do not enable Email Routing yet: it replaces the MX
   records, and that mail would stop arriving. Either move that mail into Email Routing too (a custom address per
   mailbox forwarding to the real inbox), or use a subdomain for FlightView instead (e.g. `flights@in.foodscape.blog`,
   and set `INBOX_ADDRESS` in `[vars]` so the app shows it).
2. Email → Email Routing → Enable Email Routing, and let it add its MX and TXT (SPF) records.
3. Email Routing → Routing rules → Create address: custom address `flights`, action "Send to a Worker", destination
   `flightview`. Save.
4. Send a test: forward a booking from your own sign-in address, then look at Settings in FlightView (the import log)
   or `npx wrangler tail flightview` (lines start with `inbox:`).

Test locally: `curl -X POST 'http://localhost:8787/cdn-cgi/handler/email?from=you%40example.com&to=flights%40foodscape.blog'
--data-binary @tests/fixtures/forwarded-united.eml` (sign in once as `Dev you@example.com` first so the address is known).

## Data sources and licences

- Airports: [mwgg/Airports](https://github.com/mwgg/Airports), MIT licence, © mwgg and contributors.
- Airlines: [OpenFlights](https://openflights.org/data.html) `airlines.dat`, Open Database License (ODbL) 1.0. The
  derived table in `data/airlines.json` is available under the ODbL too. A few airlines OpenFlights lacks are added in
  `tools/build-data.mjs`.
- Routes without a key: [adsbdb](https://www.adsbdb.com/) (free API). Live positions: [adsb.lol](https://adsb.lol/)
  (free API, ODbL data).
- Optional live status: [AeroDataBox](https://aerodatabox.com/) through RapidAPI.

Refresh the tables with `npm run data` (from the repo root) and commit `server/data/*.json`.

## Deploy

```sh
npm install                                               # repo root: installs wrangler
cd server
npx wrangler d1 execute flightview --remote --file schema.sql   # once, and after schema changes
npx wrangler deploy
cd .. && npm run deploy:web                               # build the web app and upload it to KV
```

The D1 database (`flightview`) and KV namespace ids are in `wrangler.toml`. The `tripbook` Worker must be deployed in
the same account for the service binding.

Optional flight-data key (gates, delays, aircraft, live times; without it lookups use adsbdb routes and status comes
from the clock):

```sh
cd server && npx wrangler secret put AERODATABOX_KEY      # paste the RapidAPI key for aerodatabox.p.rapidapi.com
```

## Local development

```sh
cd server
npx wrangler d1 execute flightview --local --file schema.sql
npx wrangler dev --port 8787 --var ALLOW_DEV_AUTH:true    # or put ALLOW_DEV_AUTH="true" in server/.dev.vars
node ../tools/deploy-web.mjs --local                      # serve a built dist/ from the local KV
curl -H 'Authorization: Dev rohan' 'http://localhost:8787/api/lookup?number=BA283&date=2026-12-03'
```

`Authorization: Dev <name>` signs in as a stable fake user (negative id) without calling TripBook. Use an email
(`Dev maya@example.com`, or `?dev=maya@example.com` in the web app) to test friends and the email inbox. Never set
`ALLOW_DEV_AUTH` in `wrangler.toml` or on the deployed Worker.

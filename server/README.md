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
| `lookup.js` | AeroDataBox, adsbdb and adsb.lol, with timeouts and short caches. AeroDataBox answers are kept in D1 (`fv_adb_cache`) and shared by everyone asking about the same number (or aircraft) and date. |
| `status.js` | The AeroDataBox quota rules, refreshing a flight, the inbound aircraft ("where's my plane"), connections, Open-Meteo weather. |
| `alerts.js` | Push tokens, alert preferences and the every-5-minutes cron that refreshes flights and pushes alerts through Expo. |
| `test/` | `node server/test/status.test.mjs` (from the repo root): mapping against real, anonymised AeroDataBox responses, quota, connection and alert rules. |
| `data.js`, `data/` | Airports, airlines and aircraft type names, in memory (`tools/build-data.mjs` writes the JSON). |

## Endpoints

Public: `GET /api/config` → `{liveStatus}`, `GET /api/airports?q=` → `[Airport]` (up to 12),
`GET /api/airlines?q=` → `[{iata, icao, name, callsign}]` (up to 12), `GET /api/shared/:token` → `{flight, by}`.

Signed in: `GET|POST /api/flights`, `PATCH|DELETE /api/flights/:id`, `POST /api/flights/import`,
`POST /api/flights/:id/refresh`, `POST|DELETE /api/flights/:id/share`, `GET /api/lookup?number=&date=`,
`GET /api/live/:id`, `GET /api/tripbook-flights`, `DELETE /api/me`. Shapes are in `../SPEC.md`; extras:
`from`/`to` may be sent as IATA codes (`"LHR"`), `/api/live` also returns `position.on_ground` and `aircraft.name`,
and TripBook drafts can have `from`/`to` null when neither the trip nor the lookup names the airports.

Live status and alerts:
- `GET /api/flights/:id/inbound` → `{state}`: `known` (with `inbound` leg, `turn_min`, `min_turn` 45/75, `short`,
  `airborne`, `position`), `unknown` (no aircraft yet, or its day isn't known), `first` (the plane's first flight of the
  day), `later` (more than 24 h out), `gone`, `nokey`.
- `GET /api/weather?lat=&lon=&at=` → `{weather: {at, temp_c, code (WMO), precip_prob, wind_kmh, is_day} | null}` from
  Open-Meteo (free, no key), one day per place cached 30 min.
- `POST|DELETE /api/push-tokens {token}` (Expo push token of the iPhone app); `GET|PUT /api/alerts` → `{prefs, devices}`,
  prefs `{gate, delay, cancel, depart, land, boarding, connection, clock}`.

**AeroDataBox quota.** Lookups reuse an answer up to 2 min old. Refreshes (on request or from the cron) reuse one up to
5 min old from 3 h before departure until landing, 30 min within 24 h, 6 h up to 3 days out, and never fetch for flights
further out or already landed. Failures are remembered for 10 min. The cron fetches at most 40 numbers per run and only
for people with a registered phone.

**Cron** (`[triggers]` in `wrangler.toml`, every 5 min): refreshes flights within 24 h of departure or in the air and
pushes gate/terminal, delay (15+ min, or the estimate moving 15+ min), cancellation, diversion, takeoff, landing (with
belt), boarding and tight-connection alerts. `fv_notify_log` keeps what was sent so nothing goes twice. Test locally with
`npx wrangler dev --test-scheduled` and `curl 'http://localhost:8787/__scheduled?cron=*/5+*+*+*+*'`.

## Data sources and licences

- Airports: [mwgg/Airports](https://github.com/mwgg/Airports), MIT licence, © mwgg and contributors.
- Airlines: [OpenFlights](https://openflights.org/data.html) `airlines.dat`, Open Database License (ODbL) 1.0. The
  derived table in `data/airlines.json` is available under the ODbL too. A few airlines OpenFlights lacks are added in
  `tools/build-data.mjs`.
- Routes without a key: [adsbdb](https://www.adsbdb.com/) (free API). Live positions: [adsb.lol](https://adsb.lol/)
  (free API, ODbL data).
- Optional live status: [AeroDataBox](https://aerodatabox.com/) through RapidAPI.
- Weather: [Open-Meteo](https://open-meteo.com/) (free API, CC BY 4.0). Push alerts: the Expo push service.

Refresh the tables with `npm run data` (from the repo root) and commit `server/data/*.json`.

## Deploy

```sh
npm install                                               # repo root: installs wrangler
cd server
npx wrangler d1 execute flightview --remote --file schema.sql   # once, and after schema changes (adds the alert tables)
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

For tests against fixtures, `.dev.vars` may also set `AERODATABOX_BASE`, `OPEN_METEO_BASE` and `EXPO_PUSH_URL` to local
servers (`wrangler dev` does not use an HTTPS proxy). Never set them on the deployed Worker.

`Authorization: Dev <name>` signs in as a stable fake user (negative id) without calling TripBook. Never set
`ALLOW_DEV_AUTH` in `wrangler.toml` or on the deployed Worker.

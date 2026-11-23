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

## Endpoints

Public: `GET /api/config` → `{liveStatus}`, `GET /api/airports?q=` → `[Airport]` (up to 12),
`GET /api/airlines?q=` → `[{iata, icao, name, callsign}]` (up to 12), `GET /api/shared/:token` → `{flight, by}`.

Signed in: `GET|POST /api/flights`, `PATCH|DELETE /api/flights/:id`, `POST /api/flights/import`,
`POST /api/flights/:id/refresh`, `POST|DELETE /api/flights/:id/share`, `GET /api/lookup?number=&date=`,
`GET /api/live/:id`, `GET /api/tripbook-flights`, `DELETE /api/me`. Shapes are in `../SPEC.md`; extras:
`from`/`to` may be sent as IATA codes (`"LHR"`), `/api/live` also returns `position.on_ground` and `aircraft.name`,
and TripBook drafts can have `from`/`to` null when neither the trip nor the lookup names the airports.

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

`Authorization: Dev <name>` signs in as a stable fake user (negative id) without calling TripBook. Never set
`ALLOW_DEV_AUTH` in `wrangler.toml` or on the deployed Worker.

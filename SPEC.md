# FlightView: build spec

FlightView tracks all of a person's past and future flights on a map, the way Flighty Pro does, and builds a
**passport** from them. It is TripBook's sister app (rdighe/TripBook, checked out at `/home/user/TripBook`). It uses the
same architecture, the same accounts and a related design language. The functional reference is Flighty Pro: keep its
features and its map-first UI, but **do not copy Flighty's look**. Its look comes from TripBook and the logo canvas
described below.

## Architecture (mirror TripBook)

| Folder | What it is |
|---|---|
| `web/` | The whole UI: `index.html`, `styles.css`, `shell.js` (session, API, theme, sign-in), `app.js` (screens), `sw.js`, `manifest.webmanifest`, icons. |
| `server/` | One Cloudflare Worker, `flightview`: the flights API (D1), flight lookup and live position, the website (Workers KV `SITE`), and public share links. |
| `app/` | The Expo iOS app: a native shell around the bundled web app (copy and adapt `TripBook/app`). Bundle ID `com.rohanatstanford.flightview`, scheme `flightview`, Expo owner `foodscape`, slug `flightview`. |
| `tools/build.mjs` | Like TripBook's: inline MapLibre GL, fonts, CSS and JS into `dist/index.html` and `app/web/bundle.js`. |
| `tools/deploy-web.mjs` | Upload `dist/` to the `SITE` KV namespace. |
| `tools/export-web.mjs` | Copy `dist/` into `../foodscape.blog/public/travel/flightview` (no auth page; sign-in there is the `/travel/` interstitial). |
| `tools/build-data.mjs` | Download airports and airlines and write the compact data files the server uses. |

URLs:
- FlightView Worker: `https://flightview.rohandighe1.workers.dev` (web app and API on one origin).
- TripBook Worker (sign-in only): `https://tripbook.rohandighe1.workers.dev`.
- On foodscape.blog the web app lives at `https://foodscape.blog/travel/flightview/`, TripBook at `/travel/tripbook/`, and
  `/travel/` is a sign-in page that then lets you pick TripBook or FlightView.

## Accounts: one TripBook account for both apps

FlightView has **no sign-in of its own**. The TripBook server signs people in, and FlightView trusts its sessions:

- The session is TripBook's. In the browser it is stored in `localStorage['tb:session']` as `{token, email, name}`, the
  same key TripBook uses, so signing in on foodscape.blog/travel/ signs you in to both apps (same origin).
- Every FlightView API call sends `Authorization: Bearer <token>`. The FlightView Worker checks it by calling TripBook's
  `GET /api/me` through a **service binding** (`[[services]] binding = "TRIPBOOK", service = "tripbook"`), which returns
  `{user: {id, email, name}}` or 401. Cache valid results in memory for 5 minutes per token (key on a SHA-256 of the
  token). FlightView data is keyed by that TripBook `user.id`.
- Web sign-in when FlightView is opened on its own origin: same as TripBook's `showSignIn` (Google button) but the button
  goes to `https://tripbook.rohandighe1.workers.dev/api/auth/google/start?redirect=<this page>`; the page then picks up
  `#token=…&email=…&name=…` (or `#error=`) exactly like TripBook's shell. On foodscape.blog, when there is no session,
  do not show a sign-in screen: `location.replace('/travel/?next=flightview')`.
- iOS app: Google opens `…tripbook…/api/auth/google/start?redirect=flightview://auth` in `WebBrowser.openAuthSessionAsync`;
  Apple signs in natively and POSTs `{identityToken, givenName}` to `https://tripbook.rohandighe1.workers.dev/api/auth/apple`.
  (TripBook's server is being updated to accept the `flightview` scheme, the FlightView bundle ID and the FlightView
  origin.) Then inject the session into the WebView the way TripBook's `App.js` does.

## Server API (`/api/*`, JSON; CORS for `https://foodscape.blog` and `https://www.foodscape.blog`)

All need the bearer token except `GET /api/config` and `GET /api/shared/:token`.

| Method and path | Result |
|---|---|
| `GET /api/config` | `{liveStatus: bool}`: true when an `AERODATABOX_KEY` secret is set. |
| `GET /api/flights` | `{flights: [Flight]}` for this user, by departure time. |
| `POST /api/flights` | body: Flight fields (no id). Server fills `id`, `distance_km`, `created`, `updated`, and `airline` from the number when missing. Returns `{flight}`. |
| `PATCH /api/flights/:id` | Partial update. Returns `{flight}`. |
| `DELETE /api/flights/:id` | `{ok: true}` |
| `POST /api/flights/import` | body `{flights: [Flight]}` (max 2000). Skips duplicates (same number and date, or same from/to and date for flights without a number). Returns `{added, skipped}`. |
| `GET /api/lookup?number=BA283&date=2026-12-03` | `{candidates: [Flight draft], source}`. With `AERODATABOX_KEY`: AeroDataBox `/flights/number/{number}/{date}` (RapidAPI host `aerodatabox.p.rapidapi.com`), with times, terminals, gates and aircraft. Without it: turn the IATA flight number into the ICAO callsign via the airlines table (BA283 → BAW283) and ask `https://api.adsbdb.com/v0/callsign/{callsign}` for the route; return from/to airports, the airline and `distance_km`, and set `sched_dep`/`sched_arr` to null so the client asks for the departure time (and estimates arrival as distance / 800 km/h + 30 min, which the user can edit). 404 with `{error}` when nothing is found. |
| `POST /api/flights/:id/refresh` | Live status for one flight. With the key: fetch AeroDataBox for that number and date, update times, status, terminals, gates, baggage belt, aircraft, and save. Without: only derive `status` from the clock (scheduled / departed / landed by scheduled or estimated times). Returns `{flight}`. |
| `GET /api/live/:id` | Live position: `https://api.adsb.lol/v2/callsign/{icao callsign}` (cache 20 s). Returns `{position: {lat, lon, alt_ft, gs_kt, track, at}, aircraft: {code, reg}}` or `{position: null}`. Only look up flights whose departure is within the last 20 hours and not yet past arrival + 1 h. |
| `GET /api/airports?q=sfo` | Up to 12 matches by IATA, ICAO, city or name: `[Airport]`. |
| `GET /api/airlines?q=brit` | Up to 12 matches: `[{iata, icao, name, callsign}]`. |
| `POST /api/flights/:id/share` | Creates (or returns) a public read-only link: `{url}` = `https://flightview.rohandighe1.workers.dev/?share=<token>`. |
| `DELETE /api/flights/:id/share` | Revokes it. |
| `GET /api/shared/:token` | No auth. `{flight, by: <first name>}` (without `seat`, `confirmation`, `notes`). |
| `GET /api/tripbook-flights` | Flights found in the user's TripBook trips, as drafts, for "Import from TripBook". Call TripBook through the service binding with the same token: `GET /api/trips` then `GET /api/trips/:id` for each (read `server/api.js` in TripBook for the shapes). Look at itinerary stops of type `flight` and reservations that are flights; pull flight numbers with a regex like `/\b([A-Z0-9]{2})\s?(\d{1,4})\b/` plus the stop's date, and look each up as in `/api/lookup`. Return `{drafts: [Flight draft with trip title in notes]}`. |
| `DELETE /api/me` | Deletes all of this user's FlightView data. |

Static files: everything else is served from the `SITE` KV namespace like TripBook's `serveStatic` (unknown paths without a
dot fall back to `index.html`).

### Flight object

```js
{
  id, number,                     // "BA283" (no space); '' for a flight entered without one
  airline: { iata, icao, name },  // may be null
  date,                           // local departure date "YYYY-MM-DD"
  from: Airport, to: Airport,     // Airport = { iata, icao, name, city, country /* ISO 3166-1 alpha-2 */, lat, lon, tz /* IANA */ }
  sched_dep, sched_arr,           // UTC ISO strings ("2026-12-03T19:40:00Z") or null
  est_dep, est_arr, act_dep, act_arr,
  dep_terminal, dep_gate, arr_terminal, arr_gate, baggage,
  status,                         // scheduled | delayed | departed | en-route | landed | arrived | cancelled | diverted | unknown
  aircraft: { name, code, reg },  // "Boeing 777-300ER", "B77W", "G-STBA"; may be null
  distance_km, duration_min,      // great circle, scheduled block time
  seat, cabin,                    // cabin: economy | premium | business | first | ''
  reason,                         // leisure | business | other | ''
  confirmation, notes,
  source,                         // manual | adsbdb | aerodatabox | import | tripbook
  share_token,                    // null unless shared
  created, updated                // ms since epoch
}
```

Times are stored in UTC; the client always shows them in the airport's own time zone (`Intl.DateTimeFormat` with
`timeZone: airport.tz`) and labels the zone when it differs from the device's.

### D1 (`flightview` database, `server/schema.sql`)

```sql
CREATE TABLE IF NOT EXISTS fv_flights (
  flight_id TEXT PRIMARY KEY, user_id INTEGER NOT NULL, dep_utc TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS fv_flights_user ON fv_flights (user_id, dep_utc);
CREATE TABLE IF NOT EXISTS fv_shares (
  token TEXT PRIMARY KEY, flight_id TEXT NOT NULL, user_id INTEGER NOT NULL, created INTEGER NOT NULL);
```

### Data files (`tools/build-data.mjs` → `server/data/`)

- Airports: `https://raw.githubusercontent.com/mwgg/Airports/master/airports.json` (MIT), keep only entries with an IATA
  code; fields `iata, icao, name, city, country, lat, lon, tz` (round coordinates to 4 decimals). Commit the output.
- Airlines: OpenFlights `airlines.dat` (`https://raw.githubusercontent.com/jpatokal/openflights/master/data/airlines.dat`,
  ODbL; credit it in the README): active airlines with an IATA and ICAO code; fields `iata, icao, name, callsign`.
- Aircraft type names: a small hand-written table of common ICAO type codes → names (A20N → Airbus A320neo, B77W → Boeing
  777-300ER, …, about 80 types) for when AeroDataBox is not there.

## Web app: screens and features (Flighty Pro parity)

Map-first. The map is always the background; content sits on a card over it. The tabs live in a liquid-glass bar: a
floating pill at the bottom on phones, a vertical rail on the left on wide screens with the card beside it.

1. **Home map**: full-screen MapLibre GL satellite globe (see README, Map). Every flight is a great-circle arc (compute intermediate points; split at the
   antimeridian). Upcoming flights in the accent colour, past flights thin ink at low opacity, a flight in the air with
   a plane marker at its live (or estimated, by elapsed time) position, rotated to its heading. Airport dots sized by
   visit count. Basemap: CARTO `light_nolabels` / `dark_nolabels` (`https://{s}.basemaps.cartocdn.com/…/{z}/{x}/{y}{r}.png`)
   with the CARTO and OpenStreetMap credit, shown in a slightly desaturated wash so arcs stand out. Fit to the flights in view.
2. **Card** over the glass tab bar **Upcoming · Past · Analytics**. It opens compact and shows a "pull up" hint; pulling
   up (or the hint, the grabber, scrolling with a mouse, or tapping the open tab again) opens it to full height to scroll
   through everything, and pulling down from the top puts it back. Upcoming: the compact card is the next flight as a
   large boarding-pass card (see Design) with a live
   countdown ("Departs in 3 h 20 min", "Boarding at 14:05", "In the air · lands in 2 h 11 min", "Landed 12 min early"),
   then later flights grouped by month as smaller pass stubs. Past: the three latest flights, then the rest grouped by
   year, with the year's flight count and
   distance in the group header. Tapping a card focuses its arc on the map and opens Flight detail.
3. **Flight detail** (sheet over the map, map zooms to the route): big `SFO → LHR` in mono, airline and number, date;
   status pill (text plus colour, never colour alone); progress bar along the route with the plane; departure and
   arrival blocks: scheduled vs estimated vs actual times in local time with the delay in minutes, terminal, gate,
   baggage belt; duration, distance, aircraft (type and registration), seat and cabin; "time zone change +8 h" and "you'll
   arrive at 07:15 local, 23:15 at home"; a day/night note (red-eye). Actions: refresh status, share link, add to
   calendar (.ics), edit, delete. When `liveStatus` is false, show a quiet line: "Gates and delays need a flight-data key"
   (no nagging).
4. **Add flight** (the round "+" button): flight number + date → `GET /api/lookup` → pick the candidate → optional seat,
   cabin, reason, confirmation, notes → save. "No flight number?" switches to manual entry: from/to airport search
   (`/api/airports`), date, departure and arrival local times. Also: **Import** (CSV file: columns like Flighty's export
   (Date, Airline, Flight, From, To, Dep Terminal, Dep Gate, Arr Terminal, Arr Gate, Canceled, Diverted To, Gate Departure
   (Scheduled/Actual), Landing, Gate Arrival, Aircraft Type Name, Tail Number, PNR, Seat, Seat Type, Cabin Class, Flight
   Reason, Notes) and a simple Date,Flight,From,To CSV; parse leniently, show a preview with counts, then
   `POST /api/flights/import`) and **Import from TripBook** (`/api/tripbook-flights`, checklist of drafts).
5. **Passport** (the third tab, and full-screen on tap): this is the showpiece.
   - Year filter: All time, then each year that has flights.
   - Identity page: the person's name, "FlightView passport", member since (first flight year), home airport (most
     visited), and a machine-readable-zone style strip in mono built from their stats
     (`P<FLV<<ROHAN<<<<<<<<<<<128FLT<<412000KM<<<…`).
   - Big numbers: flights, distance (km and miles, with "3.2× around the Earth" and "% of the way to the Moon"),
     time in the air (days/hours), airports, airlines, countries, aircraft types.
   - The all-time route map (its own small Leaflet map or an SVG world projection) with every arc.
   - **Stamps**: one passport stamp per country visited (circular or rectangular, rotated a little, the country name and
     first arrival date and the airport code, in the accent or ink colour, varying shapes deterministically by country
     code), laid out like a passport page. Model them on the passport-stamp mark in the logo canvas.
   - Records: longest and shortest flight, most-flown route, most-flown airline, most-flown aircraft, busiest month,
     first flight, red-eyes, total delay minutes (when known).
   - Top lists with small bars: airports, airlines, aircraft, routes, countries.
   - "Share passport": render a portrait PNG card (canvas) of the year's stats and map arcs, and share/download it.
6. **Shared flight page** (`?share=<token>`, no sign-in): a read-only flight detail with the map, for friends and family.
7. **Settings** (avatar button): name/email, appearance (light / dark / system, kept in `localStorage['fv:theme']`),
   units (km/mi), clock (24 h / 12 h), export all flights as CSV, delete FlightView data, sign out (removes
   `tb:session`; on foodscape.blog go to `/travel/`), and a link "Open TripBook".
8. **Offline**: cache the flight list in `localStorage['fv:c:flights']` and render from it first; the service worker
   keeps the app shell. Refresh in the background.
9. **Auto refresh**: while a flight is within 24 h of departure or in the air, poll `refresh` every 2 min and `live`
   every 30 s while the page is visible.

## Design language

Ties to TripBook and the "TripBook × Foodscape logo concepts" canvas, whose fourth concept is FlightView's mark:

- Ticket stock: ground `#F6F1E7` (cream), ink `#1B1A17`, secondary ink `#4A463F`, accent `#D9472F` (TripBook's icon
  coral), deep accent `#8A3524`. White cards `#FFFFFF`. Dark theme: ground `#121110`, cards `#1E1C1A`, ink `#F3EEE4`,
  accent `#FF6B55`; map tiles dark.
- Type: **Space Mono 700** for airport codes, flight numbers, times, gates, seats and small all-caps labels with
  0.2em letter-spacing (the canvas's eyebrow style); **Bricolage Grotesque** for display headings and **Figtree** for
  text, as in TripBook (vendor all three as woff2 under `tools/vendor/fonts` with their OFL texts and inline them at
  build, like TripBook; Space Mono is OFL too).
- The signature component is the **boarding pass**: a dark ink (`#1B1A17`) card with rounded corners, two half-circle
  notches cut out where the stub begins, a dashed perforation line between them, the route in big mono, and the stub
  holding seat / gate / boarding time. Smaller list items are pass stubs on white with the same notch-and-perforation
  detail. Dark-theme passes invert to cream.
- Route lines on the map: the accent, with a dotted "footsteps" dash for upcoming flights (as in the canvas's route
  concept: round caps, short dash, long gap) and solid thin ink for past ones.
- Floating round controls like TripBook's (black "+" button, white round map controls), 44 px minimum targets, status
  never by colour alone, iOS text sizes, Dynamic Type friendly. No emoji, no gradient washes, no left-border cards.
- Icons: one outline set on a 24 px grid, 1.6–1.75 stroke, round joins (reuse TripBook's symbols where they fit, add a
  plane, takeoff, landing, seat, gate, passport, globe).

### App icon (the boarding pass from the canvas)

Draw it on a 1024×1024 square, full bleed (iOS rounds the corners): the whole square is ink `#1B1A17`; the pass's two
notches become cream `#F6F1E7` half-circles at the top and bottom edges at x≈753 (the canvas has them at x=250 of a 340
wide pass), a cream dashed perforation `stroke-dasharray` 12 18 between them, the word `FLIGHTVIEW` in Space Mono Bold
in the accent `#D9472F` centred in the main part (convert the text to paths or embed the font so the PNG renders
correctly), and on the stub the accent arrow mark: in the canvas's 340×200 coordinates it is
`M276 100 l44 0 M312 90 l10 10 l-10 10 M286 88 l14 12 l-14 12`, stroke 5, round caps and joins; scale it with the rest.
The source SVG from the canvas, for reference:

```svg
<svg width="340" height="200" viewBox="0 0 340 200">
<rect x="4" y="4" width="332" height="192" rx="16" fill="#1B1A17"/>
<circle cx="250" cy="4" r="12" fill="#FFFFFF"/><circle cx="250" cy="196" r="12" fill="#FFFFFF"/>
<path d="M250 24 V176" stroke="#F6F1E7" stroke-width="2" stroke-dasharray="4 6"/>
<text x="127" y="100" text-anchor="middle" dominant-baseline="middle" font-family="Space Mono, monospace" font-weight="700" font-size="28" letter-spacing="3" fill="#D9472F">FLIGHTVIEW</text>
<path d="M276 100 l44 0 M312 90 l10 10 l-10 10 M286 88 l14 12 l-14 12" fill="none" stroke="#D9472F" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
</svg>
```

Also make: `web/icon.svg` (the pass on a transparent square, for the favicon), PNGs 180/192/512/1024, and
`app/assets/icon.png` (1024), `app/assets/splash-icon.png` (the pass itself on transparent), `app/assets/favicon.png`.
Render PNGs with the pre-installed Playwright Chromium.

## iOS app

Copy TripBook's `app/` and adapt: name FlightView, bundle ID `com.rohanatstanford.flightview`, scheme `flightview`,
`BASE_URL` the FlightView Worker, sign-in through TripBook's server as above, Face ID lock optional (off by default),
local notifications: 24 h before departure, 3 h before, at scheduled boarding (departure − 40 min), and when a refresh
shows a gate change or a delay of 15 min or more (schedule from the web app via a `{type:'reminders', flights}` bridge
message). Keep the same Expo SDK and package versions as TripBook's `app/package.json`. Remove TripBook's EAS
`projectId` and `updates.url` (a new project is created with `npx eas-cli init`) and say so in the README.

## Quality bar

- No invented data in the UI: no sample flights, no fake friends or stats. Empty states explain what to do.
- Everything works at 390 px wide and on desktop; keyboard and screen reader friendly.
- `npm run build` must succeed; test the web app in Playwright against the deployed Worker or a local `wrangler dev`
  using `ALLOW_DEV_AUTH` (see TripBook's `authenticate`) and screenshot the main screens.

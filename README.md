# FlightView

A Flighty-Pro-style flight tracker for friends and family: every flight you've taken and every one coming up on one
map, the next one as a boarding pass with a live countdown, live status and position, and an analytics dashboard that reveals
your travel patterns, compares routes and airlines, and keeps your passport stamps. It is TripBook's sister app: the
same TripBook account signs you in to both. It runs as an iPhone app and as a website.

- Website and API: https://flightview.rohandighe1.workers.dev
- On foodscape.blog: https://foodscape.blog/travel/flightview/ (sign-in is the shared page at `/travel/`)
- Expo project: `@foodscape/flightview`. iOS bundle ID: `com.rohanatstanford.flightview`, URL scheme `flightview`.

## How it fits together

| Folder | What it is |
|---|---|
| `web/` | The app UI: `index.html`, `styles.css`, `shell.js` (session, API, appearance, sheets, sign-in), `app.js` (map, flight panel, detail, add/import, passport, settings, shared flights), a service worker, manifest and icons. |
| `server/` | One Cloudflare Worker: the flights API (D1), lookup and live position, the website (Workers KV) and share links. See `server/README.md`. |
| `app/` | The Expo iOS app: a native shell around the bundled web app. It adds Google and Apple sign-in (through TripBook's server), an optional Face ID lock, flight notifications (local reminders, and push alerts from the server once `eas init` has set the EAS project id) and the share sheet. |
| `tools/build.mjs` | Inlines MapLibre GL, the fonts, the CSS and JS into `dist/index.html` (website) and `app/web/bundle.js` (iOS app). |
| `tools/deploy-web.mjs` | Uploads `dist/` to the Worker's `SITE` KV namespace (`--local` for `wrangler dev`). |
| `tools/export-web.mjs` | Copies `dist/` into another site's folder (foodscape.blog). |
| `tools/build-data.mjs` | Downloads airports and airlines into `server/data/`. |
| `tools/vendor/` | MapLibre GL JS 5.24 (BSD-3, `maplibre-gl.LICENSE.txt`) and the fonts: Bricolage Grotesque, Figtree and Space Mono (SIL Open Font License, texts in `tools/vendor/fonts/OFL-*.txt`). |

**foodscape.blog stays in sync automatically.** The foodscape.blog repo has a workflow (`.github/workflows/sync-flightview.yml`) that, every 15 minutes, downloads the files live on the Worker, commits them to `public/travel/flightview/` and deploys Firebase Hosting. So `npm run deploy:web` is the only step; foodscape.blog follows within about 15 minutes (run the workflow by hand for an immediate update). It needs a `FIREBASE_SERVICE_ACCOUNT` repository secret.

**Where the web app lives.** It works out its folder from the page address (`<base>` is `/travel/flightview/` on
foodscape.blog, `/` elsewhere) and its server from the origin: on the FlightView Worker and in the iOS app the API is
the same origin; on foodscape.blog it calls the FlightView Worker directly (CORS allows foodscape.blog).

**Accounts.** FlightView has no accounts of its own. The session is TripBook's, kept in `localStorage['tb:session']`
(`{token, email, name}`), so signing in at foodscape.blog/travel/ opens both apps. Every API call sends
`Authorization: Bearer <token>`, and the Worker checks it with TripBook. Sign-in:
- On flightview.rohandighe1.workers.dev: "Continue with Google" goes to TripBook's
  `/api/auth/google/start?redirect=<this page>`, which returns with `#token=…`.
- On foodscape.blog: no sign-in screen; without a session the app goes to `/travel/?next=flightview`.
- In the iOS app: Google opens TripBook's flow in the system browser and returns to `flightview://auth`; Apple signs
  in natively and posts the token to TripBook's `/api/auth/apple`.

TripBook's server must list the FlightView pieces (already set in TripBook's `server/wrangler.toml`):
`APP_SCHEMES` includes `flightview`, `ALLOWED_ORIGINS` includes `https://flightview.rohandighe1.workers.dev`, and
`APPLE_BUNDLE_IDS` includes `com.rohanatstanford.flightview`.

**Preferences on this device:** `fv:theme` (light, dark or system), `fv:units` (km or mi), `fv:clock` (24 or 12), the
last tab, and the flight list cache `fv:c:flights` (the app shows it first and refreshes in the background).

**Apple Maps.** Settings (FlightView) or Menu > Map (TripBook) chooses Apple Maps, the default, or the app's own map. Apple Maps
is MapKit JS, authorised by a token from this app's Worker (`GET /api/mapkit-token`, signed-in users only; `server/mapkit.js`,
the same file in both apps). Until the Worker has a MapKit key, or if Apple rejects it, the app quietly uses its own map and the
setting says why. To turn it on, in the Apple Developer account create a Maps ID and a key with MapKit JS enabled, then on each
Worker (`cd server`):
```sh
wrangler secret put MAPKIT_TEAM_ID       # 10-character Team ID
wrangler secret put MAPKIT_KEY_ID        # the key's ID
wrangler secret put MAPKIT_PRIVATE_KEY   # paste the whole .p8 file
```
(or `MAPKIT_TOKEN` with a token made under Maps tokens in the developer account). No redeploy is needed after adding secrets.

**Map.** A satellite globe in MapLibre GL (globe projection with an atmosphere), all free and keyless: imagery is
EOX's [Sentinel-2 cloudless 2024](https://s2maps.eu) mosaic (CC BY-NC-SA 4.0, so non-commercial use only; to 10 m
detail, which suits the map's zoom range), with faint country borders and names (cities from zoom 5) from
[OpenFreeMap](https://openfreemap.org)'s OpenStreetMap vector tiles. Flights are GeoJSON line layers (solid, dotted for
upcoming, dashed for friends), airports a circle layer, planes and airport codes HTML markers. Everything the map
fetches goes through a `fvc://` protocol into Cache Storage (`fv-tiles`), so places already seen draw offline; nothing
is bulk-downloaded. To swap the imagery (say, for Esri World Imagery or MapTiler Satellite with a key), change
`IMAGERY` and `TILE_CREDIT` in `web/app.js`.

**Getting flights in.** Besides a number and date, the Add sheet takes a pasted confirmation (or a boarding-pass barcode's
text), an Apple Wallet boarding pass (`.pkpass`, unzipped in the browser), a CSV, or TripBook trips; and confirmations
forwarded to `flights@foodscape.blog` from your sign-in address are added on their own (setup in `server/README.md`).

**Layout.** The map fills the screen. The tabs (Upcoming, Past, Analytics) sit in a liquid-glass bar: a floating pill
at the bottom on phones, a vertical rail on the left on desktop. Above it (or beside it) is one card that opens compact
(the next flight, the three latest flights, or the analytics headline) with a "pull up" hint, and opens to full
height to scroll through everything (pull up, tap the hint, scroll with a mouse, or tap the open tab again).
Tapping the map outside the cards puts them away and leaves just the globe; a tab brings its card back.

**Analytics.** The third tab is a dashboard of completed personal flights (on phones it scrolls inside the card under
the "You've flown x routes across y countries" headline; on desktop it opens straight away as a large card beside the rail, with no close button: Escape or a click on the
map goes to the globe), filterable by departure year. Switch
charts between flights, distance and flight time; compare airlines, departure airports, destination countries,
aircraft, cabins and reasons. Explore monthly activity, local departure weekdays, domestic/international mix,
distance bands, repeat-route share and recorded arrival reliability. Search routes by airport or city, compare both
directions (counts, actual durations and on-time samples), compare airlines on a route, and open individual flights
from its log. Passport identity and country stamps remain in the expandable passport section; Share exports an
analytics card. Unknown data stays visible, and punctuality uses actual arrivals only. The shared implementation
is bundled into `app/web/bundle.js` for iOS by `npm run build`. Run `npm test` for analytics and server regressions.

**Friends.** Share your upcoming flights by a friend's TripBook email or an invite link (`/?join=<code>`); people who
accept see them in Upcoming and on the map (dashed, with your initials), read-only and without seat, confirmation or
notes, and can turn on alerts per friend. TripBook tripmates are suggested. Either side can stop at any time.

## Common tasks

**Publish website changes** (needs `wrangler` and a Cloudflare API token)
```sh
npm run deploy:web            # build + upload dist/ to the FlightView Worker
npm run deploy:foodscape      # update foodscape.blog now instead of waiting for its 15-minute sync: build, copy into
                              # ~/Documents/GitHub/foodscape.blog (or FOODSCAPE_DIR), commit, push and deploy Firebase Hosting
```

**Test locally** against `wrangler dev` with dev sign-in:
```sh
cd server && npx wrangler dev --port 8787        # ALLOW_DEV_AUTH="true" in server/.dev.vars
cd .. && npm run build && node tools/deploy-web.mjs --local
open 'http://localhost:8787/?dev=rohan'          # signs in as the dev user "rohan" (localhost only)
```
To serve the page from somewhere else on localhost, set `localStorage['fv:dev-api'] = 'http://localhost:8787'`.

**Publish to the iPhone app**
```sh
npm run build                 # refresh app/web/bundle.js
cd app && npx eas-cli@latest update --channel production --platform ios --environment production -m "what changed"
npx eas-cli@latest build -p ios --auto-submit                                # new binary to TestFlight
```

## iOS release configuration

The existing Expo project is `@foodscape/flightview`, project ID `8c510902-1d21-40b1-a846-b5747ac50c63`.
`app/app.json` links that project and its update URL; production builds and updates use the `production` channel,
with runtime version derived from the app version. Keep these values in source control so a fresh checkout can publish.

The original iOS build (1.0, build 1) had native updates disabled. It needs a replacement binary to receive Analytics
and enable subsequent over-the-air updates. Build and submit from `app/`:

```sh
npm ci
npx eas-cli@latest build --platform ios --profile production --auto-submit
```

For later JavaScript and bundled web changes compatible with the installed native runtime:

```sh
npm run build
cd app
npx eas-cli@latest update --channel production --platform ios --environment production -m "what changed"
```

New native dependencies or configuration changes require another iOS build. TestFlight/App Store delivery remains
subject to Apple's processing and release workflow.

## Data and credits

- Satellite imagery: Sentinel-2 cloudless 2024 by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2024), CC BY-NC-SA 4.0.
- Map data © OpenStreetMap contributors (ODbL); vector tiles by OpenFreeMap, schema by OpenMapTiles. Map renderer: MapLibre GL JS (BSD-3).
- Airports: [mwgg/Airports](https://github.com/mwgg/Airports) (MIT). Airlines: [OpenFlights](https://openflights.org/data.html) (ODbL 1.0).
- Routes: [adsbdb](https://www.adsbdb.com/). Live positions: [adsb.lol](https://adsb.lol/) (ODbL). Optional live status: AeroDataBox.
- Weather: [Open-Meteo](https://open-meteo.com/) (CC BY 4.0).
- Fonts: Bricolage Grotesque, Figtree, Space Mono (SIL Open Font License 1.1).

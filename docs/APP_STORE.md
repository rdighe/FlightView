# FlightView: App Store submission pack


> **Status (Nov 25, 2026).** The code changes from the publishing chat are now on branch `app-store-readiness`, brought up
> to date with `main`: Delete account in Settings, privacy policy link, App Review sign-in (through TripBook), privacy
> manifest, the "not for operational or safety use" note, and iPhone only (`supportsTablet: false`, so iPhone
> screenshots only). Still to do (also in TripBook's `docs/APP_STORE.md` checklist): set TripBook's REVIEW_EMAIL and
> REVIEW_PASSWORD secrets, merge and deploy (FlightView server and site), add some flights to the demo account,
> **screenshots** (none made yet: 6.9" iPhone, 1320×2868; take them on your iPhone signed in as the demo account),
> a new build (app-level changes), and the unlisted request. Decide on the FlightStats fallback before review (see risks).

Bundle ID `com.rohanatstanford.flightview` · Team `38WJJ8J662` · ASC app id `6838477906` · Expo project `@foodscape/flightview` · Distribution: **Unlisted**.
FlightView has no accounts of its own: it signs in with TripBook accounts. Read `TripBook/docs/APP_STORE.md` first; the demo login there works here too.

## 1. Before you submit (things only you can do)

- [ ] **TripBook Worker has `REVIEW_EMAIL` / `REVIEW_PASSWORD` secrets and is deployed** (see TripBook pack). FlightView's "App Review sign-in" calls TripBook's `/api/auth/review`. Without it, reviewers hit TripBook's waitlist.
- [ ] **Deploy order:** TripBook Worker → FlightView Worker (`npm run deploy:server`) → FlightView site (`npm run deploy:web`) → new iOS build (`npm run build && cd app && npx eas-cli build -p ios --auto-submit`).
- [ ] **Seed the demo account** with 3–4 flights (one upcoming, a few past) so the map, boarding pass and analytics are populated. Past flights can be added by number and date or by CSV import.
- [ ] **Decide on FlightStats scraping.** `server/flightstats.js` reads FlightStats pages. Apple 5.2.2 requires you to have the right to use third-party content, and scraped pages are the likeliest thing in this app to be questioned. Safer for review: configure the licensed AeroDataBox key (`wrangler secret put AERODATABOX_KEY`) and disable the FlightStats fallback in the review build.
- [ ] **Push alerts:** confirm `eas init` has set the EAS project id (it is in `app.json`) and that an APNs key is attached to the project (`eas credentials`), so the alerts described below actually arrive.
- [ ] **Support URL with a contact method**, screenshots (6.9" iPhone + 13" iPad, or set `supportsTablet:false`), and the unlisted request (below).

## 2. Unlisted distribution request

> **App:** FlightView (com.rohanatstanford.flightview), a private flight tracker; the companion to TripBook.
> **Audience:** The developer's family and friends. Sign-in uses a TripBook account, and new accounts must be approved by the developer before they can use either app. Flights are private to each person; they choose which to share with specific friends.
> **Why unlisted:** Not for the general public, and it relies on a closed account system. Direct link only.
> **Distribution:** Free, no in-app purchases, no ads.
> **Contact:** *(your name / email)*

Fallbacks: TestFlight public link, or a regular listing.

## 3. App Review information

- Tap **App Review sign-in** at the bottom of the first screen. Email `<REVIEW_EMAIL>` / Password `<REVIEW_PASSWORD>`.

> FlightView is a flight tracker for a small circle of friends and family. It uses the same account system as TripBook; new Google/Apple sign-ups wait for the owner's approval, so please use the **App Review sign-in** link with the demo account above (already approved and populated with sample flights).
>
> Native iOS features beyond the web content (guideline 4.2): Sign in with Apple, optional Face ID lock (Settings → Lock with Face ID), **local flight reminders and server push alerts** (24 h, 3 h, boarding, gate changes, delays; permission requested on first use), share sheet and calendar/CSV/PNG file export, offline cached flight list, Apple Wallet boarding-pass import, and deep links.
>
> **Account deletion:** Settings → Delete account (removes flights, share links, friend links and the TripBook account). "Delete FlightView data" removes only flights.
>
> **Privacy policy:** https://foodscape.blog/travel/privacy.html (linked on the sign-in screen and in Settings).
>
> Flight information (times, gates, positions) is for personal planning and is labelled as not for operational or safety use. Data sources: AeroDataBox, adsbdb, adsb.lol, Open-Meteo, OpenStreetMap (attributed in Settings). No purchases, ads or tracking.
>
> Friends feature: a person shares upcoming flights with chosen people by email or private link; recipients must accept, can stop at any time, and never see seat, confirmation code or notes.

## 4. App Store Connect metadata

| Field | Value |
|---|---|
| Name | FlightView |
| Subtitle (≤30) | Every flight on one map |
| Category | Travel (secondary: Utilities) |
| Promotional text | Your next flight as a boarding pass, live status and delays, and a passport that adds up every trip you've flown. |
| Keywords (≤100) | flight,tracker,airline,airport,boarding pass,gate,delay,passport,travel log,status,flights |
| Support / Marketing URL | https://foodscape.blog/travel/flightview/ *(must show a way to contact you)* |
| Privacy Policy URL | https://foodscape.blog/travel/privacy.html |
| Price | Free |
| Export compliance | `ITSAppUsesNonExemptEncryption = false` is set |

**Description**

> FlightView keeps every flight you've taken, and every one coming up, on a single map.
>
> • **Next flight, front and centre** – a boarding pass with a live countdown, terminal, gate and aircraft.
> • **Live status and alerts** – delays, gate changes, boarding and landing, where your inbound plane is, and connection risk.
> • **Add flights your way** – flight number and date, a pasted confirmation, an Apple Wallet pass, a CSV, or forward a confirmation email.
> • **Analytics and passport** – distance, time in the air, airlines, airports, countries, routes and on-time history, with a shareable card.
> • **Friends** – share upcoming flights with people you choose, read-only; stop any time.
> • **Private** – optional Face ID lock, no ads, no tracking.
>
> FlightView signs in with your TripBook account and is invite-only. Flight data is for personal planning, not for operational or safety use.

## 5. Age rating and privacy answers

- **Age rating:** expect 4+ (no objectionable content; friends can only see flights you share).
- **App Privacy:** no tracking. Linked to you, App Functionality: Contact Info (Name, Email Address); Identifiers (User ID, Device ID = push token); User Content (flights and what you add to them). No location is collected.
- Manifest: `ios.privacyManifests` in `app/app.json` (same entries).

## 6. Guideline checklist (state after this pass)

| Guideline | Status |
|---|---|
| 2.1 Reviewer can reach every feature | **Fixed in code** (App Review sign-in via TripBook) — needs secrets + deploys |
| 4.2 WebView shell | Mitigated: push alerts, local notifications, Face ID, Wallet import, share/file export; explained in notes |
| 4.8 Login services | Sign in with Apple offered ✔ |
| 5.1.1(i) Privacy policy | **Fixed**: linked in Settings and on sign-in; policy now covers FlightView |
| 5.1.1(v) Account deletion | **Fixed**: Settings → Delete account (server: `DELETE /api/me?account=1`) |
| 5.2.2 Third-party content | Open item: FlightStats scraping (above). Attribution for OSM/adsb.lol/Open-Meteo present in Settings |
| Safety disclaimer | **Added** to Settings |
| Privacy manifest / iPad full-screen | **Fixed** in `app/app.json` |
| 1.2 User-generated content | Friends are request/accept, read-only, revocable; no public content. If a reviewer raises harassment-by-request, add a "block" in Friends (small server change in `server/friends.js`) |

# Product

<!-- impeccable:product-schema 1 -->

## Platform

ios

The iOS app (Expo, `app/`) is a native shell around a single-file web app (`web/index.html`) rendered in a WebView. The same file runs as a website at flightview.rohandighe1.workers.dev and at foodscape.blog/travel/flightview/, adapted from the phone design (a left panel over the map on wide screens).

## Users

Rohan, his partner and their friends and family: people who fly a few to a few dozen times a year and want every flight they have ever taken, and every one coming up, in one place. They check it at home when booking, at the airport (one hand, a bag in the other, glancing between gates and departure boards), in the air when there is Wi-Fi, and at arrival. Friends and family see a single flight through a share link, without an account.

## Product Purpose

A personal flight tracker in the Flighty Pro mould, free and private: every past and upcoming flight drawn on a map, the next one as a boarding pass with a live countdown, live status (times, delays, terminals, gates, belt, aircraft) when a flight-data key is configured, and a passport that adds up the flying: distance, time in the air, airports, airlines, countries, stamps and records. Success is that nobody digs through an airline app or email for a gate, a time or a seat, and that the passport is something people want to look at and share.

## Positioning

Flighty Pro's features (map-first, live status, passport-style stats) without its look and without a subscription. It is TripBook's sister app: same accounts (one TripBook sign-in opens both), same build, same family of type and colour, with its own boarding-pass design language.

## Operating Context

- Sign-in is TripBook's: Google on the web (through the TripBook server) and Google or Apple in the iOS app. The session lives in `localStorage['tb:session']`, shared with TripBook on the same origin.
- Flight lookup by number and date. Without a paid flight-data key the route comes from adsbdb and the user enters the departure time; with an AeroDataBox key the server fills times, terminals, gates, belt and aircraft and refreshes them.
- Live position from adsb.lol for flights in the air.
- The map is a satellite globe (MapLibre GL): Sentinel-2 cloudless imagery from EOX (non-commercial licence) with OpenStreetMap borders and names from OpenFreeMap, all free and keyless, credited.
- On the phone: optional Face ID lock (off by default), local notifications (24 h, 3 h, boarding, gate changes and delays), the share sheet and calendar files.

## Capabilities and Constraints

- Home map with every flight as a great-circle arc; upcoming dotted in the accent, past thin ink; the plane at its live or estimated position.
- Bottom sheet (left panel on desktop): Upcoming (next flight as a boarding pass, then stubs by month), Past (by year with counts and distance), Passport.
- Flight detail: status, progress, departure and arrival blocks with scheduled/estimated/actual times in airport-local time, terminals, gates, belt, aircraft, seat, time-zone change, red-eye note; refresh, share link, calendar, edit, delete.
- Add flight by number and date, or manually; import a Flighty-style CSV or flights found in TripBook trips.
- Passport: year filter, identity page with a machine-readable-zone strip, big numbers, route map, a stamp per country, records, top lists, a shareable PNG card.
- Settings: appearance, units (km/mi), clock (24 h/12 h), CSV export, delete FlightView data, sign out, open TripBook.
- Works offline from the cached flight list; the service worker keeps the app shell.

## Brand Commitments

- Name: **FlightView**. Icon: the boarding pass from the owner's "TripBook × Foodscape logo concepts" canvas (ink pass, cream notches and perforation, FLIGHTVIEW in Space Mono in coral, the arrow mark on the stub).
- Ticket stock palette: cream `#F6F1E7`, ink `#1B1A17`, secondary ink `#4A463F`, coral `#D9472F`, deep coral `#8A3524`, white cards; dark: `#121110` ground, `#1E1C1A` cards, `#F3EEE4` ink, `#FF6B55` coral.
- Type: Space Mono 700 for codes, flight numbers, times, gates, seats and small all-caps field labels; Bricolage Grotesque for display; Figtree for text.
- The boarding pass is the signature component: a dark ink card with two half-circle notches and a dashed perforation where the stub starts. List items are white stubs with the same detail. Dark theme inverts passes to cream.
- The owner rejected an earlier TripBook design as "too basic and AI-designed". Flighty is the functional reference only; do not copy its look.

## Evidence on Hand

- No sample data. The UI shows only the signed-in person's own flights; empty states explain what to do.
- Airports (mwgg/Airports, MIT) and airlines (OpenFlights, ODbL) on the server; aircraft type names from a small hand-written table.

## Product Principles

1. The next flight first: where, when, which gate, how long until boarding, at a glance.
2. Map-first: every flight is a line on the world; the list sits over the map, never instead of it.
3. Honest data: say where a time came from (scheduled, estimated, actual) and when live data is not available.
4. Private by default: share links are per flight, read-only and revocable.
5. The passport is a keepsake: considered, beautiful, worth sharing.

## Accessibility & Inclusion

44 pt targets, iOS text sizes, Dynamic Type friendly, strong contrast for in-sunlight use, keyboard and screen reader friendly. Status is never shown by colour alone: every status pill has its words.

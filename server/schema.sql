-- FlightView (D1 database "flightview"). Apply with:
--   wrangler d1 execute flightview --remote --file schema.sql

-- One row per flight; `data` is the Flight object (see SPEC.md). dep_utc (scheduled departure, or the date) orders the list.
CREATE TABLE IF NOT EXISTS fv_flights (
  flight_id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,               -- TripBook user id (negative for local dev-auth users)
  dep_utc TEXT NOT NULL DEFAULT '',
  data TEXT NOT NULL,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS fv_flights_user ON fv_flights (user_id, dep_utc);

-- Public read-only links to one flight. by_name is the sharer's name at the time, shown as "shared by <first name>"
-- (FlightView keeps no user table of its own).
CREATE TABLE IF NOT EXISTS fv_shares (
  token TEXT PRIMARY KEY,
  flight_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  by_name TEXT NOT NULL DEFAULT '',
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS fv_shares_flight ON fv_shares (flight_id);

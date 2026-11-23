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

-- Who has used FlightView: TripBook id, sign-in email (lower case) and name, refreshed when they use the app. It lets a
-- friend request by email find its person, and an email forwarded to the inbox find its account.
CREATE TABLE IF NOT EXISTS fv_users (
  user_id INTEGER PRIMARY KEY,
  email TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  updated INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS fv_users_email ON fv_users (email);

-- Confirmation emails forwarded to the inbox address (flights@foodscape.blog): one row per email, for the import log.
-- flights is a JSON list of {number, from, to, date} that were added.
CREATE TABLE IF NOT EXISTS fv_inbox (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  sender TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  added INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  flights TEXT NOT NULL DEFAULT '[]',
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS fv_inbox_user ON fv_inbox (user_id, created);

-- Friends: sharer_id's upcoming and in-air flights are visible to the viewer (without seat, confirmation or notes).
-- A request by email waits (status 'pending', viewer_id NULL) until the person with that sign-in email accepts it;
-- an invite link makes an 'active' row at once. alerts: the viewer wants notifications about the sharer's flights.
CREATE TABLE IF NOT EXISTS fv_friends (
  id TEXT PRIMARY KEY,
  sharer_id INTEGER NOT NULL,
  viewer_email TEXT NOT NULL DEFAULT '',
  viewer_id INTEGER,
  status TEXT NOT NULL DEFAULT 'pending',
  alerts INTEGER NOT NULL DEFAULT 0,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS fv_friends_sharer ON fv_friends (sharer_id);
CREATE INDEX IF NOT EXISTS fv_friends_viewer ON fv_friends (viewer_id);
CREATE INDEX IF NOT EXISTS fv_friends_email ON fv_friends (viewer_email);

-- Invite links (/?join=<code>): whoever opens one and accepts starts following the inviter's flights.
CREATE TABLE IF NOT EXISTS fv_friend_invites (
  code TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  created INTEGER NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS fv_friend_invites_user ON fv_friend_invites (user_id);

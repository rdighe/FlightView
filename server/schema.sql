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

-- AeroDataBox answers, shared by everyone asking about the same flight number and date (or aircraft and date), so a
-- flight is fetched at most once per refresh window whoever asks (lookup.js adbGet). body is {v} or {err}.
CREATE TABLE IF NOT EXISTS fv_adb_cache (
  key TEXT PRIMARY KEY,                   -- "adb:/flights/number/BA283/2026-12-03?..."
  body TEXT NOT NULL,
  fetched INTEGER NOT NULL                -- ms since epoch
);

-- Expo push tokens of the iPhone apps a person is signed in to (alerts.js). A token belongs to whoever registered it last.
CREATE TABLE IF NOT EXISTS fv_push_tokens (
  token TEXT PRIMARY KEY,                 -- "ExponentPushToken[...]"
  user_id INTEGER NOT NULL,
  platform TEXT NOT NULL DEFAULT 'ios',
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS fv_push_tokens_user ON fv_push_tokens (user_id);

-- Which alerts a person wants: data is {gate, delay, cancel, depart, land, boarding, connection: bool, clock: "24"|"12"}.
CREATE TABLE IF NOT EXISTS fv_alert_prefs (
  user_id INTEGER PRIMARY KEY,
  data TEXT NOT NULL,
  updated INTEGER NOT NULL
);

-- What has already been pushed for each flight, so nothing is sent twice: kind is gate | delay | cancel | divert |
-- depart | land | belt | boarding | connection, value what it was about (the gate, the estimate, the next flight).
CREATE TABLE IF NOT EXISTS fv_notify_log (
  flight_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  value TEXT NOT NULL DEFAULT '',
  sent INTEGER NOT NULL,
  PRIMARY KEY (flight_id, kind, value)
);
CREATE INDEX IF NOT EXISTS fv_notify_log_sent ON fv_notify_log (sent);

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

-- Live Activities on the iPhone (Lock Screen and Dynamic Island): each activity's push token ('update', per flight;
-- tokens rotate) and the device's push-to-start token ('start', iOS 17.2+). last_state is the JSON last pushed, so an
-- unchanged flight sends nothing.
CREATE TABLE IF NOT EXISTS fv_activity_tokens (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  flight_id TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL,                     -- 'update' | 'start'
  last_state TEXT,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS fv_activity_tokens_user ON fv_activity_tokens (user_id);
CREATE INDEX IF NOT EXISTS fv_activity_tokens_flight ON fv_activity_tokens (flight_id);

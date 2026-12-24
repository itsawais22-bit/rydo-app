-- RYDO database schema (SQLite)
-- Clean, normalized, and intentionally scoped for a university-level project.

PRAGMA foreign_keys = ON;

-- ---------------------------------------------------------------------------
-- Users: every account is a rider by default. Driver capability is additive
-- (is_driver_enabled flips to 1 once an application is approved), which is
-- what lets one person operate as both Rider and Driver without a second
-- account. active_mode is just which side of the app they are currently using.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT NOT NULL,
  email           TEXT NOT NULL UNIQUE,
  phone           TEXT NOT NULL UNIQUE,
  password_hash   TEXT NOT NULL,
  is_admin        INTEGER NOT NULL DEFAULT 0,
  is_driver_enabled INTEGER NOT NULL DEFAULT 0,
  active_mode     TEXT NOT NULL DEFAULT 'rider' CHECK (active_mode IN ('rider','driver')),
  avatar_path     TEXT,
  rating_avg      REAL NOT NULL DEFAULT 5,
  rating_count    INTEGER NOT NULL DEFAULT 0,
  wallet_balance  REAL NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  phone_verified  INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT NOT NULL DEFAULT (datetime('now'))
);

-- One-time codes for signup verification, login step-up, and password reset.
CREATE TABLE IF NOT EXISTS otp_codes (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code        TEXT NOT NULL,
  purpose     TEXT NOT NULL CHECK (purpose IN ('signup','reset')),
  expires_at  TEXT NOT NULL,
  consumed    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_otp_user ON otp_codes(user_id, purpose);

-- Driver upgrade applications: documents + vehicle info awaiting admin review.
CREATE TABLE IF NOT EXISTS driver_applications (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cnic_number       TEXT,
  cnic_doc_path     TEXT NOT NULL,
  license_number    TEXT,
  license_doc_path  TEXT NOT NULL,
  vehicle_type      TEXT NOT NULL CHECK (vehicle_type IN ('bike','rickshaw','car')),
  vehicle_make      TEXT NOT NULL,
  vehicle_model     TEXT NOT NULL,
  vehicle_plate     TEXT NOT NULL,
  vehicle_doc_path  TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  rejection_reason  TEXT,
  reviewed_by       INTEGER REFERENCES users(id),
  reviewed_at       TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_driver_app_user ON driver_applications(user_id);
CREATE INDEX IF NOT EXISTS idx_driver_app_status ON driver_applications(status);

-- Live-ish state for approved drivers: online toggle + last known position.
CREATE TABLE IF NOT EXISTS driver_status (
  user_id     INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  is_online   INTEGER NOT NULL DEFAULT 0,
  vehicle_type TEXT,
  lat         REAL,
  lng         REAL,
  heading     REAL NOT NULL DEFAULT 0,
  updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Per-vehicle-type fare settings, editable from the admin dashboard.
CREATE TABLE IF NOT EXISTS fare_config (
  vehicle_type  TEXT PRIMARY KEY CHECK (vehicle_type IN ('bike','rickshaw','car')),
  base_fare     REAL NOT NULL,
  per_km        REAL NOT NULL,
  per_min_wait  REAL NOT NULL,
  min_fare      REAL NOT NULL,
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Traffic-condition multipliers used for dynamic delay compensation.
CREATE TABLE IF NOT EXISTS traffic_levels (
  level         TEXT PRIMARY KEY CHECK (level IN ('low','medium','high','severe')),
  multiplier    REAL NOT NULL,
  extra_per_min REAL NOT NULL
);

-- ---------------------------------------------------------------------------
-- Rides
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS rides (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  rider_id            INTEGER NOT NULL REFERENCES users(id),
  driver_id           INTEGER REFERENCES users(id),
  vehicle_type        TEXT NOT NULL CHECK (vehicle_type IN ('bike','rickshaw','car')),
  pickup_label        TEXT NOT NULL,
  pickup_lat          REAL NOT NULL,
  pickup_lng          REAL NOT NULL,
  drop_label          TEXT NOT NULL,
  drop_lat            REAL NOT NULL,
  drop_lng            REAL NOT NULL,
  distance_km         REAL NOT NULL,
  est_duration_min    REAL NOT NULL,
  traffic_level       TEXT NOT NULL DEFAULT 'medium' CHECK (traffic_level IN ('low','medium','high','severe')),
  fare_estimate       REAL NOT NULL,
  rider_proposed_fare REAL,
  final_fare          REAL,
  payment_method      TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash','wallet')),
  payment_status      TEXT NOT NULL DEFAULT 'pending' CHECK (payment_status IN ('pending','paid','refunded')),
  status              TEXT NOT NULL DEFAULT 'requested' CHECK (
                        status IN ('requested','negotiating','accepted','driver_arrived',
                                   'in_progress','completed','cancelled')
                      ),
  start_otp           TEXT,
  carpool_enabled     INTEGER NOT NULL DEFAULT 0,
  carpool_group_id    INTEGER REFERENCES carpool_groups(id),
  pickup_sequence     INTEGER,
  cancelled_by        INTEGER REFERENCES users(id),
  cancel_reason       TEXT,
  requested_at        TEXT NOT NULL DEFAULT (datetime('now')),
  accepted_at         TEXT,
  started_at          TEXT,
  completed_at        TEXT,
  cancelled_at        TEXT
);
CREATE INDEX IF NOT EXISTS idx_rides_rider ON rides(rider_id);
CREATE INDEX IF NOT EXISTS idx_rides_driver ON rides(driver_id);
CREATE INDEX IF NOT EXISTS idx_rides_status ON rides(status);

-- Fare negotiation thread: a rider's opening ask + every driver response /
-- counter-offer. The rider compares these and picks a driver to finalize.
CREATE TABLE IF NOT EXISTS ride_offers (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  ride_id         INTEGER NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
  driver_id       INTEGER NOT NULL REFERENCES users(id),
  amount          REAL NOT NULL,
  proposed_by     TEXT NOT NULL CHECK (proposed_by IN ('rider','driver')),
  eta_min         REAL,
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','rejected','withdrawn')),
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_offers_ride ON ride_offers(ride_id);
CREATE INDEX IF NOT EXISTS idx_offers_driver ON ride_offers(driver_id);

-- Status changes + location breadcrumbs, used to render live tracking history.
CREATE TABLE IF NOT EXISTS ride_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ride_id     INTEGER NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
  event_type  TEXT NOT NULL,
  lat         REAL,
  lng         REAL,
  meta        TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_events_ride ON ride_events(ride_id);

CREATE TABLE IF NOT EXISTS ratings (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ride_id     INTEGER NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
  rater_id    INTEGER NOT NULL REFERENCES users(id),
  ratee_id    INTEGER NOT NULL REFERENCES users(id),
  stars       INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
  review      TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (ride_id, rater_id)
);

-- ---------------------------------------------------------------------------
-- Carpooling: a group shares one driver and one ride cost; each participant
-- still has their own row in `rides` (own pickup/drop, own OTP, own status)
-- linked by carpool_group_id, with pickup_sequence deciding stop order.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS carpool_groups (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  vehicle_type  TEXT NOT NULL,
  driver_id     INTEGER REFERENCES users(id),
  status        TEXT NOT NULL DEFAULT 'forming' CHECK (status IN ('forming','matched','in_progress','completed','cancelled')),
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS wallet_transactions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id),
  type          TEXT NOT NULL CHECK (type IN ('topup','ride_payment','ride_earning','refund','commission')),
  amount        REAL NOT NULL,
  ride_id       INTEGER REFERENCES rides(id),
  balance_after REAL NOT NULL,
  note          TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_wallet_user ON wallet_transactions(user_id);

CREATE TABLE IF NOT EXISTS complaints (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  ride_id         INTEGER REFERENCES rides(id),
  complainant_id  INTEGER NOT NULL REFERENCES users(id),
  against_user_id INTEGER REFERENCES users(id),
  category        TEXT NOT NULL,
  description     TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','investigating','resolved','dismissed')),
  admin_notes     TEXT,
  resolved_by     INTEGER REFERENCES users(id),
  resolved_at     TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_complaints_status ON complaints(status);

CREATE TABLE IF NOT EXISTS notifications (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type        TEXT NOT NULL,
  title       TEXT NOT NULL,
  body        TEXT NOT NULL,
  data        TEXT,
  is_read     INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, is_read);

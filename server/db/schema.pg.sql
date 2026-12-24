-- RYDO database schema (PostgreSQL / Neon)

CREATE TABLE IF NOT EXISTS users (
  id                SERIAL PRIMARY KEY,
  name              TEXT NOT NULL,
  email             TEXT NOT NULL UNIQUE,
  phone             TEXT NOT NULL UNIQUE,
  password_hash     TEXT NOT NULL,
  is_admin          INTEGER NOT NULL DEFAULT 0,
  is_driver_enabled INTEGER NOT NULL DEFAULT 0,
  active_mode       TEXT NOT NULL DEFAULT 'rider' CHECK (active_mode IN ('rider','driver')),
  avatar_path       TEXT,
  rating_avg        DOUBLE PRECISION NOT NULL DEFAULT 5,
  rating_count      INTEGER NOT NULL DEFAULT 0,
  wallet_balance    DOUBLE PRECISION NOT NULL DEFAULT 0,
  status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  phone_verified    INTEGER NOT NULL DEFAULT 0,
  created_at        TEXT NOT NULL DEFAULT (NOW()::text),
  updated_at        TEXT NOT NULL DEFAULT (NOW()::text)
);

CREATE TABLE IF NOT EXISTS otp_codes (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code        TEXT NOT NULL,
  purpose     TEXT NOT NULL CHECK (purpose IN ('signup','reset')),
  expires_at  TEXT NOT NULL,
  consumed    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (NOW()::text)
);
CREATE INDEX IF NOT EXISTS idx_otp_user ON otp_codes(user_id, purpose);

CREATE TABLE IF NOT EXISTS driver_applications (
  id                SERIAL PRIMARY KEY,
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
  created_at        TEXT NOT NULL DEFAULT (NOW()::text)
);
CREATE INDEX IF NOT EXISTS idx_driver_app_user ON driver_applications(user_id);
CREATE INDEX IF NOT EXISTS idx_driver_app_status ON driver_applications(status);

CREATE TABLE IF NOT EXISTS driver_status (
  user_id      INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  is_online    INTEGER NOT NULL DEFAULT 0,
  vehicle_type TEXT,
  lat          DOUBLE PRECISION,
  lng          DOUBLE PRECISION,
  heading      DOUBLE PRECISION NOT NULL DEFAULT 0,
  updated_at   TEXT NOT NULL DEFAULT (NOW()::text)
);

CREATE TABLE IF NOT EXISTS fare_config (
  vehicle_type  TEXT PRIMARY KEY CHECK (vehicle_type IN ('bike','rickshaw','car')),
  base_fare     DOUBLE PRECISION NOT NULL,
  per_km        DOUBLE PRECISION NOT NULL,
  per_min_wait  DOUBLE PRECISION NOT NULL,
  min_fare      DOUBLE PRECISION NOT NULL,
  updated_at    TEXT NOT NULL DEFAULT (NOW()::text)
);

CREATE TABLE IF NOT EXISTS traffic_levels (
  level         TEXT PRIMARY KEY CHECK (level IN ('low','medium','high','severe')),
  multiplier    DOUBLE PRECISION NOT NULL,
  extra_per_min DOUBLE PRECISION NOT NULL
);

CREATE TABLE IF NOT EXISTS carpool_groups (
  id            SERIAL PRIMARY KEY,
  vehicle_type  TEXT NOT NULL,
  driver_id     INTEGER REFERENCES users(id),
  status        TEXT NOT NULL DEFAULT 'forming' CHECK (status IN ('forming','matched','in_progress','completed','cancelled')),
  created_at    TEXT NOT NULL DEFAULT (NOW()::text)
);

CREATE TABLE IF NOT EXISTS rides (
  id                  SERIAL PRIMARY KEY,
  rider_id            INTEGER NOT NULL REFERENCES users(id),
  driver_id           INTEGER REFERENCES users(id),
  vehicle_type        TEXT NOT NULL CHECK (vehicle_type IN ('bike','rickshaw','car')),
  pickup_label        TEXT NOT NULL,
  pickup_lat          DOUBLE PRECISION NOT NULL,
  pickup_lng          DOUBLE PRECISION NOT NULL,
  drop_label          TEXT NOT NULL,
  drop_lat            DOUBLE PRECISION NOT NULL,
  drop_lng            DOUBLE PRECISION NOT NULL,
  distance_km         DOUBLE PRECISION NOT NULL,
  est_duration_min    DOUBLE PRECISION NOT NULL,
  traffic_level       TEXT NOT NULL DEFAULT 'medium' CHECK (traffic_level IN ('low','medium','high','severe')),
  fare_estimate       DOUBLE PRECISION NOT NULL,
  rider_proposed_fare DOUBLE PRECISION,
  final_fare          DOUBLE PRECISION,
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
  requested_at        TEXT NOT NULL DEFAULT (NOW()::text),
  accepted_at         TEXT,
  started_at          TEXT,
  completed_at        TEXT,
  cancelled_at        TEXT
);
CREATE INDEX IF NOT EXISTS idx_rides_rider ON rides(rider_id);
CREATE INDEX IF NOT EXISTS idx_rides_driver ON rides(driver_id);
CREATE INDEX IF NOT EXISTS idx_rides_status ON rides(status);

CREATE TABLE IF NOT EXISTS ride_offers (
  id              SERIAL PRIMARY KEY,
  ride_id         INTEGER NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
  driver_id       INTEGER NOT NULL REFERENCES users(id),
  amount          DOUBLE PRECISION NOT NULL,
  proposed_by     TEXT NOT NULL CHECK (proposed_by IN ('rider','driver')),
  eta_min         DOUBLE PRECISION,
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','rejected','withdrawn')),
  created_at      TEXT NOT NULL DEFAULT (NOW()::text)
);
CREATE INDEX IF NOT EXISTS idx_offers_ride ON ride_offers(ride_id);
CREATE INDEX IF NOT EXISTS idx_offers_driver ON ride_offers(driver_id);

CREATE TABLE IF NOT EXISTS ride_events (
  id          SERIAL PRIMARY KEY,
  ride_id     INTEGER NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
  event_type  TEXT NOT NULL,
  lat         DOUBLE PRECISION,
  lng         DOUBLE PRECISION,
  meta        TEXT,
  created_at  TEXT NOT NULL DEFAULT (NOW()::text)
);
CREATE INDEX IF NOT EXISTS idx_events_ride ON ride_events(ride_id);

CREATE TABLE IF NOT EXISTS ratings (
  id          SERIAL PRIMARY KEY,
  ride_id     INTEGER NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
  rater_id    INTEGER NOT NULL REFERENCES users(id),
  ratee_id    INTEGER NOT NULL REFERENCES users(id),
  stars       INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
  review      TEXT,
  created_at  TEXT NOT NULL DEFAULT (NOW()::text),
  UNIQUE (ride_id, rater_id)
);

CREATE TABLE IF NOT EXISTS wallet_transactions (
  id            SERIAL PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id),
  type          TEXT NOT NULL CHECK (type IN ('topup','ride_payment','ride_earning','refund','commission')),
  amount        DOUBLE PRECISION NOT NULL,
  ride_id       INTEGER REFERENCES rides(id),
  balance_after DOUBLE PRECISION NOT NULL,
  note          TEXT,
  created_at    TEXT NOT NULL DEFAULT (NOW()::text)
);
CREATE INDEX IF NOT EXISTS idx_wallet_user ON wallet_transactions(user_id);

CREATE TABLE IF NOT EXISTS complaints (
  id              SERIAL PRIMARY KEY,
  ride_id         INTEGER REFERENCES rides(id),
  complainant_id  INTEGER NOT NULL REFERENCES users(id),
  against_user_id INTEGER REFERENCES users(id),
  category        TEXT NOT NULL,
  description     TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','investigating','resolved','dismissed')),
  admin_notes     TEXT,
  resolved_by     INTEGER REFERENCES users(id),
  resolved_at     TEXT,
  created_at      TEXT NOT NULL DEFAULT (NOW()::text)
);
CREATE INDEX IF NOT EXISTS idx_complaints_status ON complaints(status);

CREATE TABLE IF NOT EXISTS notifications (
  id          SERIAL PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type        TEXT NOT NULL,
  title       TEXT NOT NULL,
  body        TEXT NOT NULL,
  data        TEXT,
  is_read     INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (NOW()::text)
);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, is_read);

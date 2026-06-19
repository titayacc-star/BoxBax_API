-- Phase 1 Login module — SQLite schema
-- SQLite has no native ENUM/BOOLEAN; enums are enforced with CHECK constraints
-- and booleans are stored as INTEGER 0/1. Timestamps are ISO-8601 TEXT (UTC).

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  user_id        INTEGER PRIMARY KEY AUTOINCREMENT,
  ad_username    TEXT NOT NULL UNIQUE,
  ad_object_guid TEXT UNIQUE,
  display_name   TEXT NOT NULL,
  email          TEXT,
  employee_code  TEXT UNIQUE,
  password_hash  TEXT NOT NULL,                       -- Phase 1 mock for AD bind
  status         TEXT NOT NULL DEFAULT 'active'
                   CHECK (status IN ('active','disabled')),
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS roles (
  role_id     INTEGER PRIMARY KEY AUTOINCREMENT,
  role_code   TEXT NOT NULL UNIQUE
                CHECK (role_code IN ('picker','packer','supervisor','admin')),
  role_name   TEXT NOT NULL,
  description  TEXT,
  is_active   INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1))
);

CREATE TABLE IF NOT EXISTS user_roles (
  user_role_id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  role_id      INTEGER NOT NULL REFERENCES roles(role_id) ON DELETE CASCADE,
  assigned_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  assigned_by  INTEGER REFERENCES users(user_id),
  UNIQUE (user_id, role_id)
);

CREATE TABLE IF NOT EXISTS stations (
  station_id   INTEGER PRIMARY KEY AUTOINCREMENT,
  station_code TEXT NOT NULL UNIQUE,
  zone_id      INTEGER,
  printer_id   TEXT,
  scale_id     TEXT,
  is_online    INTEGER NOT NULL DEFAULT 1 CHECK (is_online IN (0,1))
);

CREATE TABLE IF NOT EXISTS devices (
  device_id     INTEGER PRIMARY KEY AUTOINCREMENT,
  device_code   TEXT NOT NULL UNIQUE,
  device_type   TEXT NOT NULL
                  CHECK (device_type IN ('handheld','mobile','pack_station','web')),
  station_id    INTEGER REFERENCES stations(station_id),
  is_registered INTEGER NOT NULL DEFAULT 1 CHECK (is_registered IN (0,1)),
  status        TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','retired')),
  last_seen_at  TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  session_id     TEXT PRIMARY KEY,                    -- UUID token
  user_id        INTEGER NOT NULL REFERENCES users(user_id),
  device_id      INTEGER REFERENCES devices(device_id),
  active_role    TEXT CHECK (active_role IN ('picker','packer','supervisor','admin')),
  vpn_verified   INTEGER NOT NULL DEFAULT 0 CHECK (vpn_verified IN (0,1)),
  issued_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  expires_at     TEXT,
  invalidated_at TEXT,
  status         TEXT NOT NULL DEFAULT 'active'
                   CHECK (status IN ('active','expired','invalidated'))
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS audit_log (
  audit_id       INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_user_id  INTEGER NOT NULL REFERENCES users(user_id),
  actor_role     TEXT CHECK (actor_role IN ('picker','packer','supervisor','admin')),
  event_type     TEXT NOT NULL,
  entity_type    TEXT,
  entity_id      TEXT,
  payload_before TEXT,                                -- JSON as TEXT
  payload_after  TEXT,
  device_id      INTEGER REFERENCES devices(device_id),
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_audit_event ON audit_log(event_type);

-- ── Admin — Manual Order Entry module (data-dictionary-admin.md) ─────────────

CREATE TABLE IF NOT EXISTS carriers (
  carrier_id   INTEGER PRIMARY KEY AUTOINCREMENT,
  carrier_code TEXT NOT NULL UNIQUE,
  carrier_name TEXT NOT NULL,
  cutoff_time  TEXT,
  is_active    INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1))
);

CREATE TABLE IF NOT EXISTS books (
  isbn13          TEXT PRIMARY KEY CHECK (length(isbn13) = 13),
  title           TEXT NOT NULL,
  author          TEXT,
  publisher       TEXT,
  unit_price      REAL NOT NULL,
  weight_g        INTEGER NOT NULL,
  cover_image_url TEXT,
  is_active       INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1))
);

CREATE TABLE IF NOT EXISTS customers (
  customer_id   INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_name TEXT NOT NULL,
  phone         TEXT NOT NULL,
  email         TEXT,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE TABLE IF NOT EXISTS orders (
  order_id         INTEGER PRIMARY KEY AUTOINCREMENT,
  order_number     TEXT UNIQUE,
  customer_id      INTEGER NOT NULL REFERENCES customers(customer_id),
  sales_channel    TEXT NOT NULL DEFAULT 'manual'
                     CHECK (sales_channel IN ('website','shopee','lazada','manual')),
  carrier_id       INTEGER NOT NULL REFERENCES carriers(carrier_id),
  payment_method   TEXT NOT NULL
                     CHECK (payment_method IN ('credit_card','bank_transfer','cod')),
  payment_status   TEXT NOT NULL CHECK (payment_status IN ('paid','cod')),
  status           TEXT NOT NULL DEFAULT 'released'
                     CHECK (status IN ('released','picking','packed','shipped','repack_pending')),
  line_count       INTEGER NOT NULL DEFAULT 0,
  order_total      REAL NOT NULL DEFAULT 0,
  shipping_address TEXT NOT NULL,
  released_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  created_by       INTEGER NOT NULL REFERENCES users(user_id),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_orders_released ON orders(released_at DESC);

CREATE TABLE IF NOT EXISTS order_lines (
  order_line_id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id      INTEGER NOT NULL REFERENCES orders(order_id) ON DELETE CASCADE,
  line_number   INTEGER NOT NULL,
  isbn13        TEXT NOT NULL REFERENCES books(isbn13),
  title         TEXT NOT NULL,
  unit_price    REAL NOT NULL,
  qty           INTEGER NOT NULL CHECK (qty >= 1),
  line_subtotal REAL NOT NULL,
  status        TEXT NOT NULL DEFAULT 'open'
                  CHECK (status IN ('open','picked','short_picked','substituted','cancelled'))
);

CREATE INDEX IF NOT EXISTS idx_order_lines_order ON order_lines(order_id);

-- ── Supervisor module (data-dictionary-supervisor.md, api-spec-supervisor.md) ─

-- Warehouse + zone master data (read-only in Phase 1; precondition 4).
CREATE TABLE IF NOT EXISTS warehouses (
  warehouse_id   INTEGER PRIMARY KEY AUTOINCREMENT,
  warehouse_code TEXT NOT NULL UNIQUE,
  name           TEXT NOT NULL,
  is_active      INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1))
);

CREATE TABLE IF NOT EXISTS zones (
  zone_id      INTEGER PRIMARY KEY AUTOINCREMENT,
  zone_code    TEXT NOT NULL UNIQUE,
  warehouse_id INTEGER NOT NULL REFERENCES warehouses(warehouse_id),
  zone_type    TEXT NOT NULL CHECK (zone_type IN ('pick','pack','dispatch')),
  is_active    INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1))
);

-- Shelf locations + the book→shelf map used to route pick tours (Picker dictionary).
CREATE TABLE IF NOT EXISTS shelf_locations (
  shelf_location_id INTEGER PRIMARY KEY AUTOINCREMENT,
  location_code     TEXT NOT NULL UNIQUE,            -- e.g. A-01-03
  zone_id           INTEGER REFERENCES zones(zone_id),
  aisle             TEXT,
  bay               TEXT,
  level             TEXT,
  is_active         INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1))
);

CREATE TABLE IF NOT EXISTS book_shelf (
  isbn13            TEXT PRIMARY KEY REFERENCES books(isbn13),
  shelf_location_id INTEGER NOT NULL REFERENCES shelf_locations(shelf_location_id)
);

CREATE TABLE IF NOT EXISTS cartons (
  carton_id     INTEGER PRIMARY KEY AUTOINCREMENT,
  carton_code   TEXT NOT NULL UNIQUE,
  inner_l_mm    INTEGER NOT NULL,
  inner_w_mm    INTEGER NOT NULL,
  inner_h_mm    INTEGER NOT NULL,
  max_weight_g  INTEGER NOT NULL,
  is_active     INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1))
);

CREATE TABLE IF NOT EXISTS totes (
  tote_id         INTEGER PRIMARY KEY AUTOINCREMENT,
  tote_code       TEXT NOT NULL UNIQUE,
  status          TEXT NOT NULL DEFAULT 'available'
                    CHECK (status IN ('available','in_use','retired')),
  current_zone_id INTEGER REFERENCES zones(zone_id)
);

-- Daily wave-build windows per carrier. Read-only in Phase 1 (AC 10).
CREATE TABLE IF NOT EXISTS wave_windows (
  wave_window_id INTEGER PRIMARY KEY AUTOINCREMENT,
  carrier_id     INTEGER NOT NULL REFERENCES carriers(carrier_id),
  window_start   TEXT NOT NULL,                       -- HH:mm
  window_end     TEXT NOT NULL,                       -- HH:mm
  days_of_week   TEXT NOT NULL,                        -- e.g. Mon-Fri
  is_active      INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0,1))
);

-- Active routing algorithm + parameters. Saved strategy applies to next wave (AC 11).
CREATE TABLE IF NOT EXISTS routing_strategies (
  routing_strategy_id        INTEGER PRIMARY KEY AUTOINCREMENT,
  strategy_type              TEXT NOT NULL CHECK (strategy_type IN ('s_shape','aco','tsp')),
  is_active                  INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0,1)),
  sshape_traversal_direction TEXT CHECK (sshape_traversal_direction IN ('left_right','right_left')),
  aco_ants                   INTEGER,
  aco_iterations             INTEGER,
  aco_evaporation            REAL,
  tsp_time_budget_ms         INTEGER,
  updated_by                 INTEGER REFERENCES users(user_id),
  updated_at                 TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

-- A batch of released orders grouped by carrier cut-off, approved by a supervisor.
CREATE TABLE IF NOT EXISTS waves (
  wave_id                INTEGER PRIMARY KEY AUTOINCREMENT,
  wave_number            TEXT NOT NULL UNIQUE,
  carrier_id             INTEGER REFERENCES carriers(carrier_id),
  carrier_cutoff_at      TEXT,
  wave_window_id         INTEGER REFERENCES wave_windows(wave_window_id),
  routing_strategy_id    INTEGER REFERENCES routing_strategies(routing_strategy_id),
  status                 TEXT NOT NULL DEFAULT 'building'
                           CHECK (status IN ('building','picking','packing','complete','rejected')),
  order_count            INTEGER NOT NULL DEFAULT 0,
  line_count             INTEGER NOT NULL DEFAULT 0,
  tour_count             INTEGER NOT NULL DEFAULT 0,
  projected_pick_minutes INTEGER,
  projected_walk_meters  INTEGER,
  progress_pct           REAL NOT NULL DEFAULT 0,
  approved_by            INTEGER REFERENCES users(user_id),
  approved_at            TEXT,
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_waves_status ON waves(status);

CREATE TABLE IF NOT EXISTS wave_orders (
  wave_order_id    INTEGER PRIMARY KEY AUTOINCREMENT,
  wave_id          INTEGER NOT NULL REFERENCES waves(wave_id) ON DELETE CASCADE,
  order_id         INTEGER NOT NULL REFERENCES orders(order_id),
  assigned_tour_id INTEGER REFERENCES tours(tour_id),
  added_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now')),
  UNIQUE (wave_id, order_id)
);

-- Pick tours + ordered stops generated on Approve Wave (Picker dictionary).
CREATE TABLE IF NOT EXISTS tours (
  tour_id        INTEGER PRIMARY KEY AUTOINCREMENT,
  wave_id        INTEGER NOT NULL REFERENCES waves(wave_id) ON DELETE CASCADE,
  picker_user_id INTEGER REFERENCES users(user_id),
  seq            INTEGER NOT NULL DEFAULT 1,
  status         TEXT NOT NULL DEFAULT 'in_progress'
                   CHECK (status IN ('pending','in_progress','complete')),
  created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ','now'))
);

CREATE INDEX IF NOT EXISTS idx_tours_wave ON tours(wave_id);
CREATE INDEX IF NOT EXISTS idx_tours_status ON tours(status);

CREATE TABLE IF NOT EXISTS tour_stops (
  tour_stop_id      INTEGER PRIMARY KEY AUTOINCREMENT,
  tour_id           INTEGER NOT NULL REFERENCES tours(tour_id) ON DELETE CASCADE,
  seq               INTEGER NOT NULL,
  shelf_location_id INTEGER REFERENCES shelf_locations(shelf_location_id),
  location_code     TEXT NOT NULL,
  isbn13            TEXT NOT NULL,
  qty               INTEGER NOT NULL,
  order_id          INTEGER REFERENCES orders(order_id)
);

CREATE INDEX IF NOT EXISTS idx_tour_stops_tour ON tour_stops(tour_id);

-- Packed shipments (Packer dictionary) aggregated into daily carrier manifests.
CREATE TABLE IF NOT EXISTS manifests (
  manifest_id         INTEGER PRIMARY KEY AUTOINCREMENT,
  manifest_number     TEXT NOT NULL UNIQUE,
  carrier_id          INTEGER NOT NULL REFERENCES carriers(carrier_id),
  manifest_date       TEXT NOT NULL,                  -- YYYY-MM-DD
  shipment_count      INTEGER NOT NULL DEFAULT 0,
  manifest_pdf_url    TEXT,
  electronic_feed_ref TEXT,
  status              TEXT NOT NULL DEFAULT 'building'
                        CHECK (status IN ('building','signed')),
  built_by            INTEGER REFERENCES users(user_id),
  built_at            TEXT,
  signed_by           INTEGER REFERENCES users(user_id),
  signed_at           TEXT
);

CREATE TABLE IF NOT EXISTS shipments (
  shipment_id           INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id              INTEGER NOT NULL REFERENCES orders(order_id),
  carrier_id            INTEGER NOT NULL REFERENCES carriers(carrier_id),
  carton_count          INTEGER NOT NULL DEFAULT 1,
  carrier_handoff_state TEXT NOT NULL DEFAULT 'packed'
                          CHECK (carrier_handoff_state IN ('packed','staged','handed_off')),
  packed_at             TEXT,
  manifest_id           INTEGER REFERENCES manifests(manifest_id)
);

CREATE INDEX IF NOT EXISTS idx_shipments_carrier ON shipments(carrier_id);
CREATE INDEX IF NOT EXISTS idx_shipments_handoff ON shipments(carrier_handoff_state);

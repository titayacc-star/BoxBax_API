# Data Dictionary — Packer Module

**Project:** Bookstore Warehouse — Phase 1
**Module:** Packer — Pack a Picked Tote (Phase 4 happy path + damage/repack exception)
**Source:** Phase 1 — Warehouse Execution (Method 2, AC 16–32, 37–42)
**Last updated:** 2026-06-08

## Scope

Tote intake at the pack bench, per-order packing for multi-order totes, ISBN verification, carton recommendation, weigh-and-label via TMS, mark-packed and tote release, plus the damage / repack exception flow that closes the loop with the Supervisor Pack Exception Queue.

> Shared catalogue tables (`books`, `orders`, `order_lines`, `users`, `devices`, `stations`, `audit_log`) are defined in the Admin / Login dictionaries and referenced by foreign key.

---

## Entity: `totes`

A physical tote carrying picked books from the pick floor to the pack bench.

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| tote_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| tote_barcode | VARCHAR(64) | UQ | Yes | — | Scannable tote barcode. |
| status | ENUM('available','paired','picked','at_pack_queue','packing','packed') | — | Yes | 'available' | Lifecycle; packer can only scan when `at_pack_queue` (AC 18). Freed to `available` after pack (AC 27). |
| current_tour_id | BIGINT | FK → tours.tour_id | No | — | Tour the tote is paired with. |
| pack_station_id | BIGINT | FK → stations.station_id | No | — | Station that scanned the tote. |
| drop_zone_id | BIGINT | FK → zones.zone_id | No | — | Pack zone the tote was dropped to. |
| updated_at | TIMESTAMP | — | Yes | now() | Last status change. |

---

## Entity: `pack_sessions`

One packing session for a single order at a station (a multi-order tote yields several sessions).

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| pack_session_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| tote_id | BIGINT | FK → totes.tote_id | Yes | — | Tote being packed. |
| order_id | BIGINT | FK → orders.order_id | Yes | — | Order packed in this session. |
| packer_id | BIGINT | FK → users.user_id | Yes | — | Packer running the session. |
| station_id | BIGINT | FK → stations.station_id | Yes | — | Pack bench used. |
| carton_id | BIGINT | FK → cartons.carton_id | No | — | Recommended/accepted carton. |
| recommended_carton_id | BIGINT | FK → cartons.carton_id | No | — | Carton suggested by cartonization (Phase 1 accepts only). |
| fill_rate_pct | DECIMAL(5,2) | — | No | — | Fill rate % shown on the recommendation card. |
| expected_weight_g | INT | — | No | — | Sum of book weights + carton tare (AC 23). |
| actual_weight_g | INT | — | No | — | Scale reading at weigh step. |
| weight_variance_pct | DECIMAL(5,2) | — | No | — | Variance vs expected; must be within ±5% to print (AC 24). |
| weight_status | ENUM('ok','recheck') | — | No | — | Status pill state. |
| status | ENUM('open','verifying','weighing','labelled','packed','repack_pending') | — | Yes | 'open' | Session lifecycle. |
| started_at | TIMESTAMP | — | Yes | now() | When the tote/order was scanned. |
| packed_at | TIMESTAMP | — | No | — | When Swipe-to-Seal / Mark Packed confirmed. |

---

## Entity: `pack_lines`

Expected vs scanned ISBN lines for a pack session (the Expected Contents list).

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| pack_line_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| pack_session_id | BIGINT | FK → pack_sessions.pack_session_id | Yes | — | Parent session. |
| order_line_id | BIGINT | FK → order_lines.order_line_id | Yes | — | Order line being verified. |
| isbn13 | CHAR(13) | FK → books.isbn13 | Yes | — | Expected ISBN-13. |
| expected_qty | INT | — | Yes | — | Quantity expected for the line. |
| scanned_qty | INT | — | Yes | 0 | Quantity scanned so far; line ticks when scanned == expected (AC 20). |
| is_verified | BOOLEAN | — | Yes | false | True when scanned_qty == expected_qty. |
| verified_at | TIMESTAMP | — | No | — | When the line was fully verified. |

---

## Entity: `pack_scan_events`

Audit row per ISBN scan at the pack bench, including blocked/unexpected scans (AC 21, 28).

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| pack_scan_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| pack_session_id | BIGINT | FK → pack_sessions.pack_session_id | Yes | — | Parent session. |
| pack_line_id | BIGINT | FK → pack_lines.pack_line_id | No | — | Matched line, if any. |
| scanned_isbn13 | CHAR(13) | — | No | — | ISBN-13 scanned. |
| is_blocked | BOOLEAN | — | Yes | false | True for unexpected ISBN / checksum failure. |
| block_reason | VARCHAR(120) | — | No | — | e.g. "Unexpected ISBN — remove from tote". |
| packer_id | BIGINT | FK → users.user_id | Yes | — | Packer who scanned. |
| device_id | BIGINT | FK → devices.device_id | Yes | — | Pack device used. |
| created_at | TIMESTAMP | — | Yes | now() | Scan timestamp. |

---

## Entity: `cartons`

Carton catalogue used for cartonization recommendation and tare weight. Read-only master data in Phase 1.

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| carton_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| carton_code | VARCHAR(40) | UQ | Yes | — | Carton SKU / name shown on the recommendation card. |
| inner_length_mm | INT | — | Yes | — | Inner length. |
| inner_width_mm | INT | — | Yes | — | Inner width. |
| inner_height_mm | INT | — | Yes | — | Inner height. |
| max_weight_g | INT | — | No | — | Maximum payload weight. |
| tare_weight_g | INT | — | Yes | — | Empty carton weight, added to expected weight (AC 23). |
| is_active | BOOLEAN | — | Yes | true | Whether selectable by cartonization. |

---

## Entity: `shipments`

Carrier shipment created when a label is issued from TMS (AC 25, 27).

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| shipment_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| order_id | BIGINT | FK → orders.order_id | Yes | — | Order being shipped. |
| pack_session_id | BIGINT | FK → pack_sessions.pack_session_id | Yes | — | Pack session that produced the shipment. |
| carrier_id | BIGINT | FK → carriers.carrier_id | Yes | — | Carrier from the order. |
| carton_id | BIGINT | FK → cartons.carton_id | No | — | Carton used. |
| tracking_number | VARCHAR(64) | UQ | No | — | Tracking number returned by carrier. |
| label_url | VARCHAR(255) | — | No | — | Stored label PDF location. |
| zpl_payload | TEXT | — | No | — | ZPL sent to the printer. |
| actual_weight_g | INT | — | No | — | Weight recorded at pack. |
| label_status | ENUM('pending','printed','failed') | — | Yes | 'pending' | Label generation outcome. |
| label_retry_count | INT | — | Yes | 0 | TMS retry attempts (up to 3 over 60s, AC 26). |
| manifest_id | BIGINT | FK → manifests.manifest_id | No | — | Manifest the shipment was rolled into (Supervisor module). |
| carrier_handoff_state | ENUM('staged','manifested','handed_off') | — | Yes | 'staged' | Dispatch state. |
| created_at | TIMESTAMP | — | Yes | now() | When the label was issued. |

---

## Entity: `pack_exceptions`

Damage / repack exception raised from the Expected Contents screen; pushed to the Supervisor Pack Exception Queue when escalation is on (AC 30–32, 41).

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| pack_exception_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| pack_session_id | BIGINT | FK → pack_sessions.pack_session_id | Yes | — | Session the exception was raised in. |
| order_id | BIGINT | FK → orders.order_id | Yes | — | Affected order. |
| order_line_id | BIGINT | FK → order_lines.order_line_id | No | — | Affected line. |
| isbn13 | CHAR(13) | FK → books.isbn13 | No | — | ISBN of the damaged/mis-picked book. |
| station_id | BIGINT | FK → stations.station_id | Yes | — | Station that raised it. |
| reason_code | ENUM('damaged_on_shelf','damaged_in_transit','mis_pick','customer_note') | — | Yes | — | Reason-code dropdown selection. |
| photo_url | VARCHAR(255) | — | No | — | Optional captured photo. |
| damage_note | VARCHAR(255) | — | No | — | Optional free-text note. |
| escalate_to_supervisor | BOOLEAN | — | Yes | true | Toggle (default on); if false, resolved locally (AC 41). |
| locked_stock_unit_id | BIGINT | FK → stock_units.stock_unit_id | No | — | Inventory unit locked to `damaged_locked` (AC 31). |
| status | ENUM('open','escalated','resolved') | — | Yes | 'open' | Lifecycle. |
| resolution | ENUM('substitute','cancel_line','reassign') | — | No | — | Supervisor resolution. |
| raised_by | BIGINT | FK → users.user_id | Yes | — | Packer who raised it. |
| raised_at | TIMESTAMP | — | Yes | now() | When raised. |
| resolved_by | BIGINT | FK → users.user_id | No | — | Supervisor who resolved it. |
| resolved_at | TIMESTAMP | — | No | — | Resolution timestamp. |

---

## Enumerations

| Enum | Allowed Values |
|------|----------------|
| tote.status | available, paired, picked, at_pack_queue, packing, packed |
| pack_session.status | open, verifying, weighing, labelled, packed, repack_pending |
| weight_status | ok, recheck |
| label_status | pending, printed, failed |
| carrier_handoff_state | staged, manifested, handed_off |
| pack_exception.reason_code | damaged_on_shelf, damaged_in_transit, mis_pick, customer_note |
| pack_exception.status | open, escalated, resolved |
| resolution | substitute, cancel_line, reassign |

## Relationships

- `totes` 1—N `pack_sessions` (multi-order tote → one session per order).
- `pack_sessions` 1—N `pack_lines` 1—N `pack_scan_events`.
- `pack_sessions` 1—1 `shipments` on successful label + mark-packed; tote freed to `available`.
- `pack_sessions` N—1 `cartons` (recommended/accepted carton).
- `pack_exceptions` lock a `stock_units` row and move the order to `repack_pending`; resolved by the Supervisor Console.
- `shipments` N—1 `manifests` (Supervisor module) at carrier cut-off.

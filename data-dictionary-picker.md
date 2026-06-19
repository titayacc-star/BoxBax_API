# Data Dictionary — Picker Module

**Project:** Bookstore Warehouse — Phase 1
**Module:** Picker — Execute a Pick Tour (Phase 3 happy path + short-pick recovery)
**Source:** Phase 1 — Warehouse Execution (Method 1, AC 1–15, 33–36, 40)
**Last updated:** 2026-06-08

## Scope

Pick tours assigned by the WMS, stop-by-stop scanning (shelf + ISBN-13), quantity confirmation, the `pick_event` scan-by-scan audit trail, short-pick exceptions (missing / damaged / call supervisor / substitute) that close the loop with the Supervisor Short-pick Queue, replenishment triggers, and tote drop-off to the pack queue.

> Shared catalogue tables (`books`, `users`, `devices`, `audit_log`) are defined in the Admin / Login dictionaries and referenced here by foreign key.

---

## Entity: `tours`

A routed pick tour assigned to one picker, generated when a supervisor approves a wave.

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| tour_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| tour_number | VARCHAR(40) | UQ | Yes | — | Human-readable tour code shown on the tour card. |
| wave_id | BIGINT | FK → waves.wave_id | Yes | — | Wave the tour was generated from. |
| picker_id | BIGINT | FK → users.user_id | No | — | Picker assigned to the tour. |
| tote_id | BIGINT | FK → totes.tote_id | No | — | Empty tote paired at tour start (Page 2). |
| routing_strategy | ENUM('s_shape','aco','tsp') | — | No | — | Algorithm used to order the stops. |
| stop_count | INT | — | Yes | 0 | Total number of stops (shown on tour card). |
| line_count | INT | — | Yes | 0 | Total order lines across the tour. |
| zone_id | BIGINT | FK → zones.zone_id | No | — | Drop-off pack zone for the completed tote. |
| carrier_cutoff_at | TIMESTAMP | — | No | — | Carrier cut-off time shown on the tour card (AC 34). |
| status | ENUM('pending','in_progress','completed') | — | Yes | 'pending' | Tour lifecycle state. |
| short_pick_count | INT | — | Yes | 0 | Number of short-picks raised during the tour (footnote on Tour Complete). |
| started_at | TIMESTAMP | — | No | — | When the picker tapped Start Next Tour. |
| completed_at | TIMESTAMP | — | No | — | When all stops were completed. |

---

## Entity: `tour_stops`

One ordered stop within a tour: a shelf location + expected ISBN + expected qty.

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| stop_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| tour_id | BIGINT | FK → tours.tour_id | Yes | — | Parent tour. |
| stop_sequence | INT | — | Yes | — | Position in the routed walk order (Stop N of M). |
| shelf_location_id | BIGINT | FK → shelf_locations.shelf_location_id | Yes | — | Shelf to pick from. |
| order_line_id | BIGINT | FK → order_lines.order_line_id | Yes | — | Order line this stop fulfils. |
| isbn13 | CHAR(13) | FK → books.isbn13 | Yes | — | Expected ISBN-13 for the stop. |
| expected_qty | INT | — | Yes | — | Quantity to pick at this stop (qty ≥ 1). |
| picked_qty | INT | — | Yes | 0 | Quantity actually confirmed into the tote. |
| zone_id | BIGINT | FK → zones.zone_id | No | — | Zone of the shelf (drives zone-completion celebration). |
| status | ENUM('pending','picked','short_picked','skipped') | — | Yes | 'pending' | Stop outcome. |
| short_pick_reason | ENUM('missing','damaged','call_supervisor','substituted') | — | No | — | Reason when status = short_picked. |
| completed_at | TIMESTAMP | — | No | — | When the stop was resolved. |

---

## Entity: `pick_events`

Immutable scan-by-scan audit row written at each scan / confirmation / exception (AC 6, 11–14, 28).

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| pick_event_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| tour_id | BIGINT | FK → tours.tour_id | Yes | — | Tour the event belongs to. |
| stop_id | BIGINT | FK → tour_stops.stop_id | No | — | Stop the event belongs to. |
| event_type | ENUM('scan_shelf','scan_isbn','qty_confirmed','short_pick','substitute','drop_tote') | — | Yes | — | Type of scan/action recorded. |
| scanned_value | VARCHAR(64) | — | No | — | Raw barcode / ISBN scanned. |
| isbn13 | CHAR(13) | — | No | — | ISBN-13 captured (scan_isbn / substitute). |
| qty_confirmed | INT | — | No | — | Quantity confirmed (qty_confirmed events). |
| short_pick_reason | ENUM('missing','damaged','call_supervisor','substituted') | — | No | — | Reason code for short_pick / substitute. |
| damage_note | VARCHAR(255) | — | No | — | Optional free-text note on damaged/missing exceptions. |
| substitute_isbn13 | CHAR(13) | — | No | — | Alternate ISBN-13 scanned for a substitution. |
| is_blocked | BOOLEAN | — | Yes | false | True if the scan was rejected (shelf mismatch / ISBN mismatch / checksum fail). |
| picker_id | BIGINT | FK → users.user_id | Yes | — | Picker who triggered the event. |
| device_id | BIGINT | FK → devices.device_id | Yes | — | Handheld used. |
| created_at | TIMESTAMP | — | Yes | now() | Event timestamp. |

---

## Entity: `short_pick_exceptions`

Exception raised from the Short Pick action sheet; pushed to the Supervisor Short-pick Queue (AC 11–14).

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| short_pick_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| stop_id | BIGINT | FK → tour_stops.stop_id | Yes | — | Stop that could not be fulfilled. |
| tour_id | BIGINT | FK → tours.tour_id | Yes | — | Parent tour. |
| order_line_id | BIGINT | FK → order_lines.order_line_id | Yes | — | Affected order line. |
| reason | ENUM('missing','damaged','call_supervisor','substituted') | — | Yes | — | Short-pick reason code. |
| damage_note | VARCHAR(255) | — | No | — | Optional free-text note. |
| substitute_isbn13 | CHAR(13) | FK → books.isbn13 | No | — | Approved substitute ISBN-13 when reason = substituted. |
| replenishment_task_id | BIGINT | FK → replenishment_tasks.task_id | No | — | Replenishment task triggered for `missing`. |
| status | ENUM('open','awaiting_supervisor','resolved') | — | Yes | 'open' | Lifecycle; `awaiting_supervisor` for Call Supervisor. |
| resolution | ENUM('substitute','cancel_line','reassign') | — | No | — | How the supervisor resolved it. |
| raised_by | BIGINT | FK → users.user_id | Yes | — | Picker who raised it. |
| raised_at | TIMESTAMP | — | Yes | now() | When raised. |
| resolved_by | BIGINT | FK → users.user_id | No | — | Supervisor who resolved it. |
| resolved_at | TIMESTAMP | — | No | — | Resolution timestamp. |

---

## Entity: `shelf_locations`

Mini-load shelf bin holding stock of a title. Read-only in the Picker app but decremented on pick.

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| shelf_location_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| shelf_address | VARCHAR(32) | UQ | Yes | — | Four-part address, e.g. `A12-B05-S03-P07` (aisle-bay-shelf-position). |
| zone_id | BIGINT | FK → zones.zone_id | Yes | — | Zone the shelf belongs to. |
| isbn13 | CHAR(13) | FK → books.isbn13 | No | — | Title currently slotted in this location. |
| current_qty | INT | — | Yes | 0 | On-hand quantity; decremented on each confirmed pick (AC 6). |
| reserved_qty | INT | — | Yes | 0 | Quantity reserved for active tours. |
| status | ENUM('available','replenishing','locked') | — | Yes | 'available' | Location availability. |

---

## Entity: `stock_units`

Individual stock unit; a damaged unit is locked when an Item Damaged short-pick is raised (AC 12).

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| stock_unit_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| isbn13 | CHAR(13) | FK → books.isbn13 | Yes | — | Title of the unit. |
| shelf_location_id | BIGINT | FK → shelf_locations.shelf_location_id | No | — | Current location. |
| unit_status | ENUM('available','reserved','damaged_locked','consumed') | — | Yes | 'available' | Unit lifecycle; `damaged_locked` when flagged damaged. |
| locked_reason | VARCHAR(120) | — | No | — | Why the unit was locked. |
| updated_at | TIMESTAMP | — | Yes | now() | Last status change. |

---

## Entity: `replenishment_tasks`

Replenishment task created when a location is short on an Item Missing event (AC 11). Resolution workflow is Phase 2; the trigger row exists in Phase 1.

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| task_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| shelf_location_id | BIGINT | FK → shelf_locations.shelf_location_id | Yes | — | Location needing replenishment. |
| isbn13 | CHAR(13) | FK → books.isbn13 | Yes | — | Title to replenish. |
| triggered_by_short_pick_id | BIGINT | FK → short_pick_exceptions.short_pick_id | No | — | Short-pick that triggered the task. |
| status | ENUM('open','in_progress','done') | — | Yes | 'open' | Task state. |
| created_at | TIMESTAMP | — | Yes | now() | Creation timestamp. |

---

## Enumerations

| Enum | Allowed Values |
|------|----------------|
| tour.status | pending, in_progress, completed |
| tour_stop.status | pending, picked, short_picked, skipped |
| short_pick_reason | missing, damaged, call_supervisor, substituted |
| pick_event.event_type | scan_shelf, scan_isbn, qty_confirmed, short_pick, substitute, drop_tote |
| short_pick.status | open, awaiting_supervisor, resolved |
| short_pick.resolution | substitute, cancel_line, reassign |
| unit_status | available, reserved, damaged_locked, consumed |

## Relationships

- `tours` 1—N `tour_stops` 1—N `pick_events`.
- `tour_stops` 1—N `short_pick_exceptions`; resolved by the Supervisor Console.
- `tour_stops` N—1 `shelf_locations`; a confirmed pick decrements `current_qty`.
- `short_pick_exceptions` (missing) 1—1 `replenishment_tasks`; (damaged) locks a `stock_units` row.
- On drop-off the paired `totes` row transitions `picked` → `at_pack_queue` (see Packer dictionary).

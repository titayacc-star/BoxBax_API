# Data Dictionary — Supervisor Module

**Project:** Bookstore Warehouse — Phase 1
**Module:** Supervisor Console — Drive a Wave from Release to Dispatch
**Source:** Phase 1 — Supervisor Console (Method 1, AC 1–18, 24–25)
**Last updated:** 2026-06-08

## Scope

Wave building and approval, tour generation, the real-time Wave Board, read-only Wave Windows, Routing Strategy selection/tuning, and the Daily Manifest build/sign-off at carrier cut-off. Also covers the Dashboard KPI tiles (read models).

> `orders`, `order_lines`, `shipments`, `tours`, `tour_stops`, `users`, `audit_log` are defined in the Admin / Packer / Picker dictionaries and referenced by foreign key. Short-pick and pack-exception resolution data live in the Picker / Packer dictionaries (the Supervisor reads and resolves those queues).

---

## Entity: `waves`

A batch of released orders grouped by carrier cut-off, approved by a supervisor.

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| wave_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| wave_number | VARCHAR(40) | UQ | Yes | — | Human-readable wave code on the board/detail. |
| carrier_id | BIGINT | FK → carriers.carrier_id | No | — | Carrier the wave is grouped under. |
| carrier_cutoff_at | TIMESTAMP | — | No | — | Carrier cut-off driving the grouping. |
| wave_window_id | BIGINT | FK → wave_windows.wave_window_id | No | — | Window the wave was built in. |
| routing_strategy_id | BIGINT | FK → routing_strategies.routing_strategy_id | No | — | Strategy used to generate tours. |
| status | ENUM('building','picking','packing','complete') | — | Yes | 'building' | Kanban column / lifecycle (AC 9). |
| order_count | INT | — | Yes | 0 | Orders in the wave. |
| line_count | INT | — | Yes | 0 | Total lines. |
| tour_count | INT | — | Yes | 0 | Tours generated. |
| projected_pick_minutes | INT | — | No | — | Projected pick time shown before approval. |
| projected_walk_meters | INT | — | No | — | Projected walk distance. |
| progress_pct | DECIMAL(5,2) | — | No | 0 | Real-time progress bar value. |
| approved_by | BIGINT | FK → users.user_id | No | — | Supervisor who approved. |
| approved_at | TIMESTAMP | — | No | — | Approval timestamp. |
| created_at | TIMESTAMP | — | Yes | now() | When the candidate wave was built. |

---

## Entity: `wave_orders`

Association of orders to a wave (a candidate/approved membership row).

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| wave_order_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| wave_id | BIGINT | FK → waves.wave_id | Yes | — | Parent wave. |
| order_id | BIGINT | FK → orders.order_id | Yes | — | Order included in the wave. |
| assigned_tour_id | BIGINT | FK → tours.tour_id | No | — | Tour the order's lines were routed into. |
| added_at | TIMESTAMP | — | Yes | now() | When added to the wave. |

> Unique constraint on (`wave_id`, `order_id`). On Reject Wave the rows are discarded and orders return to `released` (AC 7).

---

## Entity: `wave_windows`

Daily wave-build windows per carrier. Read-only in Phase 1, seeded by the implementation team (AC 10).

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| wave_window_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| carrier_id | BIGINT | FK → carriers.carrier_id | Yes | — | Carrier the window applies to. |
| window_start | TIME | — | Yes | — | Window start time. |
| window_end | TIME | — | Yes | — | Window end time. |
| days_of_week | VARCHAR(20) | — | Yes | — | Active days (e.g. Mon–Fri / bitmask). |
| is_active | BOOLEAN | — | Yes | true | Active toggle (read-only display). |

---

## Entity: `routing_strategies`

Active routing algorithm and its parameters. Saved strategy applies to the next wave only (AC 11).

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| routing_strategy_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| strategy_type | ENUM('s_shape','aco','tsp') | — | Yes | — | Selected algorithm (radio). |
| is_active | BOOLEAN | — | Yes | false | Whether this is the active strategy for the next wave. |
| sshape_traversal_direction | ENUM('left_right','right_left') | — | No | — | S-shape: aisle traversal direction. |
| aco_ants | INT | — | No | — | ACO: number of ants. |
| aco_iterations | INT | — | No | — | ACO: iterations. |
| aco_evaporation | DECIMAL(4,3) | — | No | — | ACO: pheromone evaporation rate. |
| tsp_time_budget_ms | INT | — | No | — | TSP: solver time budget. |
| updated_by | BIGINT | FK → users.user_id | No | — | Supervisor who last saved. |
| updated_at | TIMESTAMP | — | Yes | now() | Last save timestamp. |

---

## Entity: `manifests`

Daily carrier manifest aggregating packed shipments; built and signed at cut-off (AC 12–13).

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| manifest_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| manifest_number | VARCHAR(40) | UQ | Yes | — | Human-readable manifest code. |
| carrier_id | BIGINT | FK → carriers.carrier_id | Yes | — | Carrier the manifest is for. |
| manifest_date | DATE | — | Yes | — | Operating day. |
| shipment_count | INT | — | Yes | 0 | Shipments aggregated. |
| manifest_pdf_url | VARCHAR(255) | — | No | — | Generated manifest PDF. |
| electronic_feed_ref | VARCHAR(120) | — | No | — | Reference to the electronic carrier feed. |
| status | ENUM('building','signed') | — | Yes | 'building' | Locked once signed (AC 13). |
| built_by | BIGINT | FK → users.user_id | No | — | Supervisor who built it. |
| built_at | TIMESTAMP | — | No | — | Build timestamp. |
| signed_by | BIGINT | FK → users.user_id | No | — | Supervisor who signed it. |
| signed_at | TIMESTAMP | — | No | — | Sign-off timestamp. |

---

## Entity: `zones`

Warehouse zone master data (referenced by stops, stations, drop-offs). Read-only in Phase 1.

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| zone_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| zone_code | VARCHAR(40) | UQ | Yes | — | Zone identifier / drop-zone barcode. |
| warehouse_id | BIGINT | FK → warehouses.warehouse_id | Yes | — | Parent warehouse. |
| zone_type | ENUM('pick','pack','dispatch') | — | Yes | — | Function of the zone. |
| is_active | BOOLEAN | — | Yes | true | Whether in use. |

---

## Entity: `warehouses`

Warehouse master data. At least one seeded before go-live (precondition 4).

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| warehouse_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| warehouse_code | VARCHAR(40) | UQ | Yes | — | Warehouse identifier. |
| name | VARCHAR(120) | — | Yes | — | Warehouse name. |
| is_active | BOOLEAN | — | Yes | true | Whether operational. |

---

## Read Model: Dashboard KPI tiles

Daily Operations dashboard tiles are derived (not stored) aggregates over the entities above (AC 1, Page 1).

| Tile | Source / Definition |
|------|---------------------|
| Orders Today | Count of `orders` where `released_at` = today. |
| Waves In Flight | Count of `waves` where status IN (building, picking, packing). |
| Tours In Progress | Count of `tours` where status = in_progress. |
| Packed Cartons | Count of `pack_sessions`/`shipments` packed today. |
| Ready to Dispatch | Count of `shipments` where carrier_handoff_state = staged. |

---

## Enumerations

| Enum | Allowed Values |
|------|----------------|
| wave.status | building, picking, packing, complete |
| routing_strategy.strategy_type | s_shape, aco, tsp |
| manifest.status | building, signed |
| zone_type | pick, pack, dispatch |

## Relationships

- `waves` 1—N `wave_orders` N—1 `orders`; approval generates `tours` (Picker dictionary).
- `waves` N—1 `routing_strategies`; N—1 `wave_windows`; N—1 `carriers`.
- `manifests` 1—N `shipments` (Packer dictionary), grouped by `carriers`.
- `zones` N—1 `warehouses`; referenced by `tour_stops`, `stations`, and tote drop-off.
- All state-changing supervisor actions write to `audit_log` (AC 18).

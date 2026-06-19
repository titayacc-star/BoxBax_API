# API Specification — Supervisor Console (Phase 1)

**Project:** Bookstore Warehouse — Phase 1
**Module:** Supervisor Console — Drive a Wave from Release to Dispatch
**Source:** `phase-1-supervisor.md` (Method 1, Screens 1–8, User Steps 1–13, AC 1–19) and `data-dictionary-supervisor.md`
**Style:** REST / JSON
**Last updated:** 2026-06-10
**Status:** Draft for review

---

## 1. Introduction

This document specifies the REST API backing the Phase 1 Supervisor Console. It is derived directly from the user story (eight screens and thirteen user steps) and the Supervisor data dictionary. Every endpoint traces back to one or more acceptance criteria (AC) listed in the user story; the traceability matrix in §11 confirms full coverage.

Scope is limited to Phase 1: dashboard KPI tiles, Orders Inbox + read-only Order Detail, Wave Builder / Approve / Reject, Wave Detail, the real-time Wave Board, read-only Wave Windows, Routing Strategy selection and tuning, the Daily Manifest build/sign-off, read-only Master Data, and authentication/session. Phase 2 surfaces (Reports, Inventory, Returns/RMA, Tracking lookup, the wider Admin branch, and any create/update/delete on Master Data, Orders, or Wave Windows) are explicitly out of scope and must return `404` or `403` if probed.

---

## 2. Conventions

### 2.1 Base URL & versioning

```
https://{host}/api/v1
```

All paths below are relative to this base. The version prefix (`v1`) is mandatory.

### 2.2 Request & response format

- All request and response bodies are `application/json; charset=utf-8`.
- Timestamps are ISO-8601 in UTC (e.g. `2026-06-10T08:30:00Z`); fields typed `DATE` use `YYYY-MM-DD`; fields typed `TIME` use `HH:mm`.
- Money/decimal values are JSON numbers; identifiers are JSON numbers (BIGINT) unless noted.
- Field naming is `snake_case`, matching the data dictionary.

### 2.3 Pagination

List endpoints accept `page` (1-based, default `1`) and `page_size` (default `25`, max `100`), and return an envelope:

```json
{
  "data": [ /* items */ ],
  "page": 1,
  "page_size": 25,
  "total": 134
}
```

### 2.4 Sorting & filtering

List endpoints document their supported `sort` and filter query parameters individually. Default sorts are stated per endpoint (e.g. Orders Inbox defaults to `released_at` descending per AC 3).

### 2.5 Idempotency

State-changing POST actions that must not double-execute (Approve Wave, Build Manifest, Sign Manifest) accept an `Idempotency-Key` request header. Replaying the same key within 24h returns the original result rather than repeating the action.

---

## 3. Authentication & Session

Authentication is via **Active Directory (AD)** behind a corporate VPN (Preconditions 1–2). The supervisor must hold the **Supervisor** role (Precondition 3); all endpoints below require it.

### 3.1 Security model

- The API expects a **Bearer token** (JWT) in `Authorization: Bearer <token>`, issued after AD authentication.
- The token carries `user_id`, `roles`, and `warehouse_id`. Every request is authorized against the `Supervisor` role.
- Sessions are invalidated on sign-out (AC 18).

### 3.2 `POST /auth/login`

Authenticate with an AD account and enter the Supervisor surface (User Steps 2, AC default landing).

Request:

```json
{ "username": "ad\\jsmith", "password": "••••••••" }
```

Response `200`:

```json
{
  "access_token": "eyJhbGci...",
  "token_type": "Bearer",
  "expires_in": 3600,
  "user": { "user_id": 42, "display_name": "J. Smith", "roles": ["Supervisor"] },
  "landing_page": "/dashboard/daily-operations"
}
```

Errors: `401` invalid credentials; `403` authenticated but not a Supervisor.

### 3.3 `POST /auth/logout`

Invalidate the current session and signal redirect to login (AC 18, User Step 13).

Response `204` (no content). Subsequent calls with the same token return `401`.

### 3.4 `GET /auth/me`

Return the current session/profile and Phase 1 navigation entitlements (drives AC 2 / AC 14 / AC 15 menu rendering — the server returns only Phase 1 entries).

Response `200`:

```json
{
  "user_id": 42,
  "display_name": "J. Smith",
  "roles": ["Supervisor"],
  "navigation": [
    { "key": "dashboard", "label": "Dashboard", "order": 1 },
    { "key": "orders", "label": "Orders", "order": 2, "children": [
      { "key": "orders-inbox", "label": "Inbox", "order": 1 },
      { "key": "orders-detail", "label": "Order Detail", "order": 2 } ] },
    { "key": "waves", "label": "Waves", "order": 3, "children": [
      { "key": "waves-builder", "label": "Wave Builder", "order": 1 },
      { "key": "waves-board", "label": "Wave Board", "order": 2 },
      { "key": "waves-detail", "label": "Wave Detail", "order": 3 },
      { "key": "waves-windows", "label": "Wave Windows", "order": 4 },
      { "key": "waves-routing", "label": "Routing Strategy", "order": 5 } ] },
    { "key": "shipping", "label": "Shipping", "order": 4, "children": [
      { "key": "shipping-manifest", "label": "Daily Manifest", "order": 1 } ] },
    { "key": "master-data", "label": "Master Data", "order": 5, "read_only": true, "children": [
      { "key": "md-books", "label": "Books", "order": 1 },
      { "key": "md-shelves", "label": "Shelf Locations", "order": 2 },
      { "key": "md-cartons", "label": "Cartons", "order": 3 },
      { "key": "md-totes", "label": "Totes", "order": 4 } ] }
  ]
}
```

The `navigation` array is returned in the fixed top-to-bottom order required by AC 14 and AC 15; Phase 2 entries are never included (AC 2).

---

## 4. Dashboard — Daily Operations (Page 1, AC 1)

### 4.1 `GET /dashboard/kpis`

Return the five Phase 1 KPI tiles as derived read-model aggregates (data dictionary "Read Model").

Response `200`:

```json
{
  "as_of": "2026-06-10T08:30:00Z",
  "tiles": {
    "orders_today": 312,
    "waves_in_flight": 7,
    "tours_in_progress": 19,
    "packed_cartons": 540,
    "ready_to_dispatch": 88
  }
}
```

| Tile | Definition |
|------|------------|
| `orders_today` | `orders` where `released_at` = today |
| `waves_in_flight` | `waves` where status IN (building, picking, packing) |
| `tours_in_progress` | `tours` where status = in_progress |
| `packed_cartons` | `shipments`/`pack_sessions` packed today |
| `ready_to_dispatch` | `shipments` where `carrier_handoff_state` = staged |

No exception cards or SLA widgets in Phase 1.

---

## 5. Orders (Pages 2 & Order Detail panel, AC 3–4)

### 5.1 `GET /orders`

Orders Inbox grid (AC 3). Lists orders in `released`, `picking`, `packed`, `shipped` states, sorted by `released_at` descending by default.

Query parameters:

| Param | Type | Default | Notes |
|-------|------|---------|-------|
| `status` | enum (`released`,`picking`,`packed`,`shipped`) | all four | Filter rail — status |
| `date_from` | date | — | Filter rail — date range (on `released_at`) |
| `date_to` | date | — | Filter rail — date range |
| `sort` | string | `-released_at` | `-` prefix = descending |
| `page`, `page_size` | int | 1, 25 | Pagination |

Response `200`:

```json
{
  "data": [
    {
      "order_id": 90112,
      "order_number": "SO-2026-090112",
      "customer_name": "A. Nguyen",
      "line_count": 3,
      "status": "released",
      "released_at": "2026-06-10T07:50:00Z",
      "wave_number": null
    }
  ],
  "page": 1, "page_size": 25, "total": 312
}
```

Columns map to the Orders Inbox grid: Order #, Customer, Lines, Status, Released At, Wave.

### 5.2 `GET /orders/{order_id}`

Read-only Order Detail panel (AC 4). Post-creation edit and cancel are Phase 2 — no PATCH/DELETE is exposed.

Response `200`:

```json
{
  "order_id": 90112,
  "order_number": "SO-2026-090112",
  "status": "released",
  "released_at": "2026-06-10T07:50:00Z",
  "customer": { "name": "A. Nguyen", "email": "a.nguyen@example.com" },
  "payment_status": "paid",
  "shipping_address": {
    "line1": "12 Market St", "line2": "", "city": "Springfield",
    "state": "CA", "postal_code": "90001", "country": "US"
  },
  "lines": [
    { "line_id": 1, "isbn": "9780132350884", "title": "Clean Code",
      "qty": 1, "unit_price": 39.99 }
  ],
  "wave": { "wave_id": 5001, "wave_number": "W-2026-0610-DHL-01" }
}
```

Errors: `404` if not found or not in a Phase-1-visible status.

---

## 6. Waves

### 6.1 `GET /waves/candidates` — Wave Builder (Page 3, AC 5)

List candidate `released` orders grouped by carrier cut-off, with projected metrics shown before approval.

Query parameters: `carrier_id` (optional), `wave_window_id` (optional).

Response `200`:

```json
{
  "groups": [
    {
      "carrier_id": 3,
      "carrier_name": "DHL",
      "carrier_cutoff_at": "2026-06-10T16:00:00Z",
      "wave_window_id": 11,
      "projected_pick_minutes": 84,
      "projected_walk_meters": 1320,
      "projected_tour_count": 4,
      "order_count": 26,
      "line_count": 71,
      "candidate_orders": [
        { "order_id": 90112, "order_number": "SO-2026-090112",
          "line_count": 3, "released_at": "2026-06-10T07:50:00Z" }
      ]
    }
  ]
}
```

The projected metrics are computed using the currently active routing strategy (§7) but no tours are generated until approval.

### 6.2 `POST /waves` — build a candidate wave

Materialize a candidate wave from a carrier group so it can be approved or rejected. Creates a `waves` row in status `building` and associated `wave_orders`.

Request:

```json
{
  "carrier_id": 3,
  "carrier_cutoff_at": "2026-06-10T16:00:00Z",
  "wave_window_id": 11,
  "order_ids": [90112, 90115, 90120]
}
```

Response `201`:

```json
{
  "wave_id": 5001,
  "wave_number": "W-2026-0610-DHL-01",
  "status": "building",
  "carrier_id": 3,
  "order_count": 3,
  "line_count": 8,
  "tour_count": 0,
  "projected_pick_minutes": 22,
  "projected_walk_meters": 410,
  "routing_strategy_id": 7,
  "created_at": "2026-06-10T08:31:00Z"
}
```

Errors: `409` if any order is no longer `released` (already waved).

### 6.3 `POST /waves/{wave_id}/approve` — Approve Wave (User Step 8, AC 6)

Lock the wave, transition member orders `released → picking`, generate pick tours using the **currently active** routing strategy, and push tours to assigned pickers. Accepts `Idempotency-Key`.

Request: empty body (or `{}`).

Response `200`:

```json
{
  "wave_id": 5001,
  "wave_number": "W-2026-0610-DHL-01",
  "status": "picking",
  "tour_count": 4,
  "routing_strategy_id": 7,
  "approved_by": 42,
  "approved_at": "2026-06-10T08:32:10Z",
  "orders_transitioned": 3
}
```

Side effects: orders → `picking`; `tours` and `tour_stops` generated (Picker dictionary); `wave_orders.assigned_tour_id` populated; audit log written (AC 19).
Errors: `409` if wave is not in `building`.

### 6.4 `POST /waves/{wave_id}/reject` — Reject Wave (AC 7)

Return member orders to the `released` queue and discard proposed tours and `wave_orders` rows.

Response `200`:

```json
{ "wave_id": 5001, "status": "rejected", "orders_returned": 3 }
```

Errors: `409` if the wave is already approved (`picking`/`packing`/`complete`).

### 6.5 `GET /waves/{wave_id}` — Wave Detail (Page 4, AC 8)

Return the wave header, orders and lines, the ordered stop list per tour, the picker per tour, and the routing algorithm used.

Response `200`:

```json
{
  "wave_id": 5001,
  "wave_number": "W-2026-0610-DHL-01",
  "status": "picking",
  "carrier": { "carrier_id": 3, "name": "DHL" },
  "carrier_cutoff_at": "2026-06-10T16:00:00Z",
  "projected_pick_minutes": 22,
  "projected_walk_meters": 410,
  "order_count": 3,
  "line_count": 8,
  "tour_count": 4,
  "routing_strategy": { "routing_strategy_id": 7, "strategy_type": "aco" },
  "orders": [
    { "order_id": 90112, "order_number": "SO-2026-090112",
      "assigned_tour_id": 8801,
      "lines": [ { "isbn": "9780132350884", "title": "Clean Code", "qty": 1 } ] }
  ],
  "tours": [
    {
      "tour_id": 8801,
      "picker": { "user_id": 77, "display_name": "M. Lopez" },
      "stops": [
        { "seq": 1, "shelf_location": "A-01-03", "isbn": "9780132350884", "qty": 1 },
        { "seq": 2, "shelf_location": "A-02-11", "isbn": "9780201616224", "qty": 2 }
      ]
    }
  ]
}
```

### 6.6 `GET /waves/board` — Wave Board Kanban (Page 5, AC 9, AC 16)

Return waves grouped into the four Kanban columns with a real-time progress value per wave. Supports the search bar and column-level filters.

Query parameters:

| Param | Type | Notes |
|-------|------|-------|
| `q` | string | Search bar — matches wave number, status, or assigned picker (AC 16) |
| `status` | enum | Column filter: `building`,`picking`,`packing`,`complete` |
| `picker_id` | int | Column filter by assigned picker |

Response `200`:

```json
{
  "as_of": "2026-06-10T08:33:00Z",
  "columns": {
    "building": [
      { "wave_id": 5002, "wave_number": "W-2026-0610-UPS-01",
        "order_count": 12, "line_count": 30, "est_minutes": 40,
        "progress_pct": 0, "pickers": [] }
    ],
    "picking": [
      { "wave_id": 5001, "wave_number": "W-2026-0610-DHL-01",
        "order_count": 3, "line_count": 8, "est_minutes": 22,
        "progress_pct": 35.0, "pickers": [ { "user_id": 77, "display_name": "M. Lopez" } ] }
    ],
    "packing": [],
    "complete": []
  }
}
```

**Real-time refresh (AC 9):** the board must reflect column transitions within 5 seconds. The recommended transport is **Server-Sent Events** at `GET /waves/board/stream` (text/event-stream), emitting `wave.moved` events `{ wave_id, from, to, progress_pct }`. Clients without SSE may poll `GET /waves/board` at ≤5s intervals.

### 6.7 `GET /wave-windows` — Wave Windows (Page 6, AC 10)

Read-only list of daily wave-build windows per carrier. No create/edit/delete endpoints exist in Phase 1 (seeded by the implementation team).

Query parameters: `carrier_id` (optional), `is_active` (optional).

Response `200`:

```json
{
  "data": [
    {
      "wave_window_id": 11,
      "carrier": { "carrier_id": 3, "name": "DHL" },
      "window_start": "06:00",
      "window_end": "10:00",
      "days_of_week": "Mon-Fri",
      "is_active": true
    }
  ],
  "page": 1, "page_size": 25, "total": 6
}
```

Any `POST`/`PUT`/`PATCH`/`DELETE` on `/wave-windows` returns `405 Method Not Allowed`.

---

## 7. Routing Strategy (Page 7, AC 11)

### 7.1 `GET /routing-strategy/active`

Return the currently active strategy and its parameters.

Response `200`:

```json
{
  "routing_strategy_id": 7,
  "strategy_type": "aco",
  "is_active": true,
  "parameters": {
    "sshape_traversal_direction": null,
    "aco_ants": 30,
    "aco_iterations": 200,
    "aco_evaporation": 0.350,
    "tsp_time_budget_ms": null
  },
  "updated_by": 42,
  "updated_at": "2026-06-09T15:00:00Z"
}
```

### 7.2 `GET /routing-strategy/options`

Return the three selectable algorithms and the parameter schema for each (drives the radio + per-strategy parameter card).

Response `200`:

```json
{
  "options": [
    { "strategy_type": "s_shape", "label": "S-shape",
      "parameters": [ { "key": "sshape_traversal_direction", "type": "enum",
        "values": ["left_right","right_left"], "required": true } ] },
    { "strategy_type": "aco", "label": "ACO",
      "parameters": [
        { "key": "aco_ants", "type": "int", "required": true },
        { "key": "aco_iterations", "type": "int", "required": true },
        { "key": "aco_evaporation", "type": "decimal", "min": 0, "max": 1, "required": true } ] },
    { "strategy_type": "tsp", "label": "TSP",
      "parameters": [ { "key": "tsp_time_budget_ms", "type": "int", "required": true } ] }
  ]
}
```

### 7.3 `PUT /routing-strategy/active` — Save (User Step 6, AC 11)

Select and tune the active strategy. **Applies to the next wave only**; in-flight waves keep their original strategy. Writes audit log (AC 19).

Request (ACO example):

```json
{
  "strategy_type": "aco",
  "aco_ants": 40,
  "aco_iterations": 250,
  "aco_evaporation": 0.300
}
```

Request (S-shape example):

```json
{ "strategy_type": "s_shape", "sshape_traversal_direction": "left_right" }
```

Request (TSP example):

```json
{ "strategy_type": "tsp", "tsp_time_budget_ms": 1500 }
```

Response `200`:

```json
{
  "routing_strategy_id": 8,
  "strategy_type": "aco",
  "is_active": true,
  "applies_to": "next_wave",
  "updated_by": 42,
  "updated_at": "2026-06-10T08:20:00Z"
}
```

Validation (`422`): required parameters for the chosen `strategy_type` must be present and within range (e.g. `aco_evaporation` ∈ [0,1]); parameters for other strategies are ignored/nulled.

---

## 8. Shipping — Daily Manifest (Page 8, AC 12–13)

### 8.1 `GET /manifests` — manifest screen

List `packed` shipments grouped by carrier, plus any manifests already built today.

Query parameters: `manifest_date` (default today), `carrier_id` (optional).

Response `200`:

```json
{
  "manifest_date": "2026-06-10",
  "carriers": [
    {
      "carrier_id": 3,
      "carrier_name": "DHL",
      "packed_shipment_count": 88,
      "manifest": { "manifest_id": null, "status": null },
      "shipments": [
        { "shipment_id": 70001, "order_number": "SO-2026-090112",
          "carton_count": 1, "carrier_handoff_state": "packed" }
      ]
    }
  ]
}
```

### 8.2 `POST /manifests` — Build Manifest (User Step 11, AC 12)

Aggregate all `packed` shipments for a carrier into a manifest and generate the manifest **PDF + electronic feed**. Accepts `Idempotency-Key`.

Request:

```json
{ "carrier_id": 3, "manifest_date": "2026-06-10" }
```

Response `201`:

```json
{
  "manifest_id": 9001,
  "manifest_number": "MF-2026-0610-DHL",
  "carrier_id": 3,
  "manifest_date": "2026-06-10",
  "shipment_count": 88,
  "status": "building",
  "manifest_pdf_url": "https://.../manifests/MF-2026-0610-DHL.pdf",
  "electronic_feed_ref": "DHL-FEED-7741",
  "built_by": 42,
  "built_at": "2026-06-10T16:01:00Z"
}
```

Errors: `409` if a manifest for that carrier+date already exists in `signed` status; `422` if no packed shipments to aggregate.

### 8.3 `POST /manifests/{manifest_id}/sign` — Sign Manifest (User Step 12, AC 13)

Lock the manifest from further edits and transition the member shipments' carrier-hand-off state. Accepts `Idempotency-Key`. Writes audit log (AC 19).

Response `200`:

```json
{
  "manifest_id": 9001,
  "status": "signed",
  "signed_by": 42,
  "signed_at": "2026-06-10T16:05:00Z",
  "shipments_handed_off": 88
}
```

Errors: `409` if already `signed`; `409` if status is not `building`.

### 8.4 `GET /manifests/{manifest_id}`

Retrieve a single manifest (header + shipment list + PDF/feed references). Read-only.

---

## 9. Master Data (read-only, AC 17)

All four endpoints are list/read only. No create/update/delete is exposed in Phase 1; write verbs return `405`.

| Endpoint | Screen | Returns |
|----------|--------|---------|
| `GET /master-data/books` | Books (read-only) | ISBN, title, author, dimensions, weight |
| `GET /master-data/shelf-locations` | Shelf Locations (read-only) | location code, zone, aisle/bay/level |
| `GET /master-data/cartons` | Cartons (read-only) | carton code, inner dimensions, max weight |
| `GET /master-data/totes` | Totes (read-only) | tote code, status, current zone |

Each supports `page`, `page_size`, and a `q` free-text filter. Example response (books):

```json
{
  "data": [
    { "isbn": "9780132350884", "title": "Clean Code",
      "author": "Robert C. Martin", "weight_g": 720,
      "dimensions_mm": { "l": 235, "w": 175, "h": 30 } }
  ],
  "page": 1, "page_size": 25, "total": 14210
}
```

Reference master data (`GET /carriers`, `GET /zones`, `GET /warehouses`) is available read-only to populate filters and headers, mirroring the `carriers`, `zones`, and `warehouses` entities.

---

## 10. Cross-cutting concerns

### 10.1 Standard error model

All errors share one envelope:

```json
{
  "error": {
    "code": "WAVE_NOT_BUILDING",
    "message": "Wave 5001 cannot be approved because its status is 'picking'.",
    "details": [ { "field": "wave_id", "issue": "invalid_state" } ],
    "request_id": "req_01HZX..."
  }
}
```

| HTTP | When |
|------|------|
| `400` | Malformed request / bad query params |
| `401` | Missing/invalid/expired token (also after logout) |
| `403` | Authenticated but lacks Supervisor role, or Phase 2 surface |
| `404` | Resource not found or not Phase-1-visible |
| `405` | Write verb on a read-only Phase 1 resource (Wave Windows, Master Data, Orders) |
| `409` | State conflict (wave not in `building`, manifest already signed, order already waved) |
| `422` | Validation failure (routing parameters, empty manifest) |
| `429` | Rate limited |
| `500` | Unexpected server error |

### 10.2 Audit logging (AC 19)

Every state-changing action — Approve Wave, Reject Wave, Save Routing Strategy, Build Manifest, Sign Manifest — writes an `audit_log` entry capturing `user_id`, `timestamp`, `entity` (+ id), `action`, and a `before`/`after` payload. Audit writes are part of the same transaction as the action; if the audit write fails, the action is rolled back.

### 10.3 Phase 2 exclusions

The following must not be served in Phase 1 (return `403`/`404`): Reports, Inventory (replenishment, cycle count, slot optimizer, receiving), Returns/RMA, Tracking lookup, Admin (Users & Roles, Zones & Devices, Carriers CRUD, Cartonization Rules, Notification Templates, Integration Health, Audit Trail UI), Order create/edit/cancel, Wave Window CRUD, and Master Data CRUD.

### 10.4 Concurrency & locking

Approve/Reject/Build/Sign use optimistic concurrency on the entity `status`. The server rejects an action whose precondition status no longer holds with `409`, so two supervisors cannot double-approve or double-sign.

---

## 11. Acceptance-criteria traceability

| AC | Requirement (abridged) | Endpoint(s) |
|----|------------------------|-------------|
| 1 | Default landing = Daily Operations | `POST /auth/login` (`landing_page`), `GET /dashboard/kpis` |
| 2 | Hide all Phase 2 menu entries | `GET /auth/me` (navigation excludes Phase 2); §10.3 |
| 3 | Orders Inbox shows 4 statuses, sorted `released_at` desc | `GET /orders` |
| 4 | Read-only Order Detail | `GET /orders/{id}` (no PATCH/DELETE) |
| 5 | Wave Builder candidates grouped by cut-off + projections | `GET /waves/candidates` |
| 6 | Approve Wave: `released→picking`, lock, generate tours, push | `POST /waves/{id}/approve` |
| 7 | Reject Wave: return to `released`, discard tours | `POST /waves/{id}/reject` |
| 8 | Wave Detail: header, orders/lines, stops, picker, algorithm | `GET /waves/{id}` |
| 9 | Board refresh within 5s on column moves | `GET /waves/board` + `/waves/board/stream` (SSE) |
| 10 | Wave Windows read-only, no add/edit/delete | `GET /wave-windows` (writes → `405`) |
| 11 | Save Routing Strategy applies to next wave only | `PUT /routing-strategy/active` |
| 12 | Build Manifest aggregates packed by carrier → PDF + feed | `POST /manifests` |
| 13 | Sign Manifest locks + transitions handoff state | `POST /manifests/{id}/sign` |
| 14 | Left-nav fixed order Dashboard→Orders→Waves→Shipping→Master Data | `GET /auth/me` (navigation order) |
| 15 | Waves branch fixed order | `GET /auth/me` (waves children order) |
| 16 | Board search bar + column filters | `GET /waves/board` (`q`, `status`, `picker_id`) |
| 17 | Master Data read-only | `GET /master-data/*` (writes → `405`) |
| 18 | Sign Out invalidates session, redirects to login | `POST /auth/logout` |
| 19 | Audit every state-changing action | §10.2 (all POST/PUT actions) |

---

## 12. Endpoint index

| Method | Path | Purpose | AC |
|--------|------|---------|----|
| POST | `/auth/login` | AD login, enter Supervisor surface | 1 |
| POST | `/auth/logout` | Invalidate session | 18 |
| GET | `/auth/me` | Profile + Phase 1 navigation | 2,14,15 |
| GET | `/dashboard/kpis` | Five KPI tiles | 1 |
| GET | `/orders` | Orders Inbox | 3 |
| GET | `/orders/{order_id}` | Read-only Order Detail | 4 |
| GET | `/waves/candidates` | Wave Builder candidates + projections | 5 |
| POST | `/waves` | Materialize candidate wave | 5 |
| POST | `/waves/{wave_id}/approve` | Approve Wave | 6 |
| POST | `/waves/{wave_id}/reject` | Reject Wave | 7 |
| GET | `/waves/{wave_id}` | Wave Detail | 8 |
| GET | `/waves/board` | Wave Board Kanban | 9,16 |
| GET | `/waves/board/stream` | Real-time board SSE | 9 |
| GET | `/wave-windows` | Wave Windows (read-only) | 10 |
| GET | `/routing-strategy/active` | Active strategy | 11 |
| GET | `/routing-strategy/options` | Selectable strategies + params | 11 |
| PUT | `/routing-strategy/active` | Save strategy (next wave) | 11 |
| GET | `/manifests` | Manifest screen (packed by carrier) | 12 |
| POST | `/manifests` | Build Manifest (PDF + feed) | 12 |
| GET | `/manifests/{manifest_id}` | Manifest detail | 12 |
| POST | `/manifests/{manifest_id}/sign` | Sign Manifest | 13 |
| GET | `/master-data/books` | Books (read-only) | 17 |
| GET | `/master-data/shelf-locations` | Shelf Locations (read-only) | 17 |
| GET | `/master-data/cartons` | Cartons (read-only) | 17 |
| GET | `/master-data/totes` | Totes (read-only) | 17 |
| GET | `/carriers`,`/zones`,`/warehouses` | Reference master data (read-only) | 17 |

---

*End of specification.*

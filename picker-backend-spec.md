# Picker — Execute a Pick Tour — Back-End API Specification

*NestJS 10 • TypeScript 5 (strict) • PostgreSQL 16 • Prisma • Redis (BullMQ) • JWT bearer (AD-federated)*

**Project:** Bookstore Warehouse — Phase 1
**Module:** Picker — Execute a Pick Tour (happy path + short-pick recovery)
**Source story:** `phase-1-picker.md` (Method 1, AC 1–21)
**Data model:** `data-dictionary-picker.md`
**Last updated:** 2026-06-10

---

## 1. Overview

This back-end powers the **Picker** handheld surface: the screens a warehouse picker uses to execute a routed pick tour from mini-load shelf storage. The front-end scans an empty tote, walks routed stops, scans shelf + ISBN-13, confirms quantity, raises short-picks when a stop cannot be fulfilled, and drops the tote at an assigned pack zone.

The back-end's job is to: serve assigned tours and their ordered stops, validate every scan (shelf match, ISBN match, ISBN-13 checksum), persist an immutable scan-by-scan `pick_events` audit trail, decrement on-hand stock on confirmed picks, raise and route short-pick exceptions to the Supervisor Short-pick Queue (triggering replenishment and stock locks), transition the paired tote to the pack queue on drop-off, and emit a complete audit trail of every blocking event.

Phase 1 is **online-only** — there is no offline caching of pick events (Phase 2). Short-pick branching (Item Missing / Item Damaged / Call Supervisor / Substitute) is in scope and closes the loop with the supervisor.

## 2. Wireframe summary

Five handheld screens drive the API:

1. **Picker Home / My Tours** — tabs *My Tours* (assigned tours with stop count, line count, carrier cut-off time, stop-dots progress) and *History* (completed tours, search + wave filter). "Back to Roles" and "Sign Out" links.
2. **Tote Pairing** — full-screen scan of an empty tote to begin; loading-cart animation.
3. **Active Tour** — per-stop screen: turn-by-turn direction, shelf address (48pt), expected ISBN-13 + cover, expected qty, *Scan Shelf* / *Scan ISBN* primary buttons, *Short Pick* secondary button, qty confirm, *Next Stop*.
4. **Short Pick** — exception sheet: *Item Missing* / *Item Damaged* / *Call Supervisor*, optional *Substitute*, optional damage note, *Skip & Continue*, *Cancel*.
5. **Tour Complete + Drop Tote** — drop-zone code, *Scan Drop Zone*, short-pick footnote, zone-completion confetti.

## 3. Stack & assumptions

- **Runtime:** Node.js 20 LTS.
- **Framework:** NestJS 10 (controllers thin, business rules in services).
- **Language:** TypeScript 5, strict mode.
- **Database:** PostgreSQL 16. The schema is owned by `data-dictionary-picker.md`; this spec references those entities and does not redefine them. Shared catalogue tables (`books`, `users`, `devices`, `audit_log`, `waves`, `zones`, `totes`, `order_lines`) live in the Admin/Login dictionaries and are referenced by FK.
- **Data access:** Prisma. Multi-row writes (qty confirm, short-pick, drop-off) run in explicit transactions.
- **Auth:** JWT bearer. The picker authenticates with their **AD account** on a registered handheld; the AD token is exchanged for a short-lived service JWT carrying `user_id`, `role=picker`, and the bound `device_id`. Every Picker endpoint requires a valid JWT **and** that the calling `device_id` matches a seeded `devices` row.
- **Background jobs:** BullMQ on Redis for fan-out notifications (Supervisor Short-pick Queue push, Pack Station notify) via a transactional outbox.
- **Validation:** class-validator + class-transformer DTOs.
- **Real-time:** Supervisor Console and Pack Station App are notified via published domain events (`shortpick.raised`, `tote.at_pack_queue`); the Picker app itself is request/response only in Phase 1.
- **Test:** Jest + Supertest.

Non-default call-outs: integer surrogate PKs (`BIGINT`) are kept to match the existing data dictionary rather than switching to UUIDs. AD-federated JWT (not a plain login) because authentication is delegated to Active Directory.

## 4. Domain model

The authoritative schema is `data-dictionary-picker.md`. Entities this module reads or writes:

| Entity | Role in this module | Access |
|---|---|---|
| `tours` | The assigned routed tour; lifecycle `pending → in_progress → completed`. | Read + write (pair tote, start, complete) |
| `tour_stops` | Ordered stop = shelf + expected ISBN + expected qty; outcome `pending/picked/short_picked/skipped`. | Read + write |
| `pick_events` | Immutable scan-by-scan audit row (incl. blocked scans). | Append-only |
| `short_pick_exceptions` | Exception pushed to the Supervisor Short-pick Queue. | Create + read |
| `shelf_locations` | Mini-load bin; `current_qty` decremented on confirmed pick. | Read + decrement |
| `stock_units` | Individual unit; locked `damaged_locked` on Item Damaged. | Update |
| `replenishment_tasks` | Trigger row created on Item Missing. | Create |
| `totes` | Paired at start; `picked → at_pack_queue` on drop. | Read + write |
| `waves`, `zones`, `order_lines`, `books`, `users`, `devices`, `audit_log` | Referenced by FK / read-only context. | Read |

**Key relationships:** `tours` 1—N `tour_stops` 1—N `pick_events`; `tour_stops` 1—N `short_pick_exceptions`; `tour_stops` N—1 `shelf_locations`; `short_pick_exceptions(missing)` 1—1 `replenishment_tasks`; `short_pick_exceptions(damaged)` locks a `stock_units` row; on drop the `totes` row transitions `picked → at_pack_queue`.

```mermaid
erDiagram
    tours ||--o{ tour_stops : has
    tour_stops ||--o{ pick_events : logs
    tours ||--o{ pick_events : logs
    tour_stops ||--o{ short_pick_exceptions : raises
    tour_stops }o--|| shelf_locations : picks_from
    short_pick_exceptions ||--o| replenishment_tasks : triggers
    short_pick_exceptions }o--o| stock_units : locks
    tours }o--|| totes : paired_with
    tours }o--|| waves : from
    tours }o--|| zones : drops_at
```

## 5. Conventions

- **Base path:** `/api/v1`. All paths below omit it for brevity.
- **Auth header:** `Authorization: Bearer <jwt>`. The JWT's `device_id` claim must match a registered handheld; mismatches return `403 DEVICE_NOT_REGISTERED`.
- **Actor binding:** `picker_id` and `device_id` for every write are taken from the JWT, never from the request body, so the audit trail cannot be spoofed.
- **Idempotency:** Every scan/confirm/short-pick/drop endpoint accepts an `Idempotency-Key` header. Replays return the original result without writing a second `pick_event`. This matters because handheld scanners double-fire and the network is flaky.
- **Error envelope:**
  ```json
  { "code": "ISBN_MISMATCH", "message": "Scanned ISBN does not match this stop.", "details": {} }
  ```
- **Blocked scans are not HTTP errors of the request** — a wrong shelf or bad ISBN is a *valid request with a business rejection*. These return `200` with `{ "blocked": true, "reason": "...", "options": [...] }` **and** still write an `is_blocked = true` `pick_event` (AC 20). Malformed requests (missing field, bad token) return `4xx`.
- **Pagination:** list endpoints are offset-based, default `limit=20`, hard `max_limit=100`.

## 6. API endpoints

### 6.1 Session

| Method | Path | Purpose | Auth | Request | Response |
|---|---|---|---|---|---|
| POST | `/auth/ad-exchange` | Exchange an AD token for a service JWT bound to the handheld. | AD token + device | `{ adToken, deviceCode }` | `201 { accessToken, expiresIn, picker }` |
| POST | `/auth/signout` | Invalidate the session, return device to login (AC 21). | Picker | — | `204` |

**`POST /auth/ad-exchange`** — Validates the AD token, resolves the `users` row by AD account, verifies `deviceCode` maps to a seeded, active `devices` row, and issues a short-lived JWT (`user_id`, `role=picker`, `device_id`). Errors: `401 AD_AUTH_FAILED`; `403 DEVICE_NOT_REGISTERED`; `403 NOT_A_PICKER`. Writes an `audit_log` login event.

**`POST /auth/signout`** — Invalidates the session/refresh token. Idempotent. Writes an `audit_log` signout event. (AC 21)

### 6.2 Tours — Home, My Tours, History

| Method | Path | Purpose | Auth | Request | Response |
|---|---|---|---|---|---|
| GET | `/tours` | My Tours list (default landing). | Picker | `?status=pending,in_progress&page&limit` | `200 { data: TourCard[], page }` |
| GET | `/tours/history` | History tab: completed tours with search + wave filter. | Picker | `?q&waveId&page&limit` | `200 { data: TourCard[], page }` |
| GET | `/tours/{tourId}` | Full tour detail incl. ordered stops. | Owner picker | — | `200 TourDetail` |
| GET | `/tours/{tourId}/stops` | Ordered stops for the Active Tour screen. | Owner picker | `?status` | `200 { data: Stop[] }` |

**`GET /tours`** (AC 1, 16, 17) — Returns tours where `picker_id = caller` and `status in (pending, in_progress)`, ordered by `carrier_cutoff_at ASC` so urgent tours surface first. Each `TourCard` carries: `tourId`, `tourNumber`, `stopCount`, `lineCount`, `carrierCutoffAt`, `status`, `shortPickCount`, and a `progress` object `{ total, completed }` to render the stop-dots indicator. This is the system default landing payload for the Picker surface.

**`GET /tours/history`** (AC 15) — Returns `status = completed` tours for the caller. `q` matches `tour_number` (and, optionally, contained ISBN/order ref); `waveId` filters by wave. Read-only audit view.

**`GET /tours/{tourId}`** — `404 TOUR_NOT_FOUND` if the tour does not exist **or** is not owned by the caller (no info leak). Returns tour header plus `stops[]` each with `stopSequence`, `shelfAddress`, expected `isbn13` + cover URL, `expectedQty`, `pickedQty`, `status`, `zoneId`, and `direction` hint.

### 6.3 Tour execution

| Method | Path | Purpose | Auth | Request | Response |
|---|---|---|---|---|---|
| POST | `/tours/{tourId}/start` | Begin next tour; prompt tote scan. | Owner picker | — | `200 Tour` |
| POST | `/tours/{tourId}/pair-tote` | Scan & pair the empty tote (Page 2). | Owner picker | `{ toteBarcode }` | `200 { tour, tote }` |
| POST | `/tours/{tourId}/stops/{stopId}/scan-shelf` | Validate shelf barcode for the stop. | Owner picker | `{ shelfBarcode }` | `200 ScanResult` |
| POST | `/tours/{tourId}/stops/{stopId}/scan-isbn` | Validate ISBN-13 + checksum. | Owner picker | `{ isbn13 }` | `200 ScanResult` |
| POST | `/tours/{tourId}/stops/{stopId}/confirm-qty` | Confirm qty into tote; decrement stock. | Owner picker | `{ qty }` | `200 Stop` |
| POST | `/tours/{tourId}/stops/{stopId}/short-pick` | Raise a short-pick exception. | Owner picker | `ShortPickDto` | `200 { stop, shortPick, options }` |
| POST | `/tours/{tourId}/complete` | Finalize tour; return drop zone + footnote. | Owner picker | — | `200 TourComplete` |
| POST | `/tours/{tourId}/drop-tote` | Scan drop-zone; hand tote to pack queue. | Owner picker | `{ dropZoneBarcode }` | `200 { tote, zone }` |

#### `POST /tours/{tourId}/start` (AC 2)
Transitions `tours.status` `pending → in_progress`, sets `started_at`. Response signals the front-end to show the **Tote Pairing** screen. Cannot start a tour already `completed` → `409 TOUR_NOT_STARTABLE`. Idempotent: a second call on an `in_progress` tour returns the current state.

#### `POST /tours/{tourId}/pair-tote` (AC 2)
Validates `toteBarcode` resolves to an available `totes` row, writes `tours.tote_id`, sets tote status to the in-tour state. Returns the first `pending` stop. Errors: `409 TOTE_ALREADY_PAIRED`, `422 TOTE_NOT_AVAILABLE`. Side effect: `pick_event` is **not** written here (pairing is not a pick); a `audit_log` entry records the pairing.

#### `POST /tours/{tourId}/stops/{stopId}/scan-shelf` (AC 3)
Validates the scanned shelf address equals the stop's `shelf_locations.shelf_address`.

*Request:* `{ "shelfBarcode": "A12-B05-S03-P07" }`
*On match:* `200 { "blocked": false, "next": "scan_isbn" }`; writes `pick_event(event_type='scan_shelf', scanned_value, is_blocked=false)`.
*On mismatch:* `200 { "blocked": true, "reason": "SHELF_MISMATCH", "options": ["rescan","short_pick"] }`; writes `pick_event(event_type='scan_shelf', is_blocked=true)`; front-end plays error tone + red banner and blocks the pick (AC 3, 20). The stop stays `pending`.
*Sequencing:* the stop must not already be resolved → `409 STOP_ALREADY_RESOLVED`.

#### `POST /tours/{tourId}/stops/{stopId}/scan-isbn` (AC 4)
Two validations: **(a)** scanned ISBN equals the stop's expected `isbn13`, **and (b)** the ISBN-13 checksum (mod-10) is valid. Requires a prior successful `scan_shelf` for the stop, else `409 SHELF_NOT_SCANNED`.

*On pass:* `200 { "blocked": false, "next": "confirm_qty" }`; writes `pick_event(event_type='scan_isbn', isbn13, is_blocked=false)`.
*On either failure:* `200 { "blocked": true, "reason": "ISBN_MISMATCH", "options": ["try_again","item_missing","item_damaged","substitute?"] }` (substitute offered only when rules allow); writes `pick_event(is_blocked=true)`.

#### `POST /tours/{tourId}/stops/{stopId}/confirm-qty` (AC 5, 9)
Requires successful shelf + ISBN scans for the stop (enforces the locked sequence — the only release from a stuck stop is short-pick). Runs in one transaction:

1. Write `pick_event(event_type='qty_confirmed', qty_confirmed=qty, picker_id, device_id)`.
2. `UPDATE shelf_locations SET current_qty = current_qty - qty` for the stop's location (guard `current_qty >= qty`, else the discrepancy is surfaced as a recommended short-pick rather than going negative).
3. `UPDATE tour_stops SET picked_qty = qty, status='picked', completed_at = now()`.

*Validation:* `qty` integer `1 ≤ qty ≤ expected_qty`. Returns the updated stop and the next pending stop (or signals completion). Idempotent by `Idempotency-Key`. Errors: `409 SCAN_SEQUENCE_INCOMPLETE`, `422 QTY_OUT_OF_RANGE`.

#### `POST /tours/{tourId}/stops/{stopId}/short-pick` (AC 10–13)
The branching exception endpoint. `ShortPickDto`:

```json
{ "reason": "missing|damaged|call_supervisor|substituted",
  "damageNote": "optional, max 255",
  "substituteIsbn13": "required when reason=substituted",
  "stockUnitId": "optional, for damaged unit lock" }
```

All branches, in one transaction, write a `pick_event(event_type='short_pick'|'substitute', short_pick_reason, damage_note, is_blocked=false)`, set `tour_stops.status='short_picked'` + `short_pick_reason`, create a `short_pick_exceptions` row, increment `tours.short_pick_count`, and enqueue a `shortpick.raised` event to the Supervisor Short-pick Queue via the outbox. Branch specifics:

- **`missing`** (AC 10): create `replenishment_tasks(status='open')` for the location; link `short_pick_exceptions.replenishment_task_id`; `status='open'`. Response `options: ["skip_continue","call_supervisor","substitute?"]`.
- **`damaged`** (AC 11): `UPDATE stock_units SET unit_status='damaged_locked', locked_reason` for `stockUnitId`; `status='open'`. Same options.
- **`call_supervisor`** (AC 12): `short_pick_exceptions.status='awaiting_supervisor'`; the tour **pauses** at this stop. Response `options: ["wait","skip_continue"]`. The stop is not advanced until the picker chooses; choosing *Skip & continue* sets the stop `status='skipped'`.
- **`substituted`** (AC 13): rendered/accepted only when substitution rules allow for the title. Validate `substituteIsbn13` checksum **and** substitution-rules match; write `pick_event(event_type='substitute', substitute_isbn13)`; decrement stock for the **substitute** SKU's location; `status='open'` with `resolution='substitute'`; advance the tour.

*Errors:* `422 SUBSTITUTION_NOT_ALLOWED`, `422 INVALID_SUBSTITUTE_ISBN`, `422 STOCK_UNIT_REQUIRED` (damaged without `stockUnitId`). A short-picked or skipped stop still counts toward tour completion (AC 6).

#### `POST /tours/{tourId}/complete` (AC 6)
Allowed only when every stop is resolved (`picked`, `short_picked`, or `skipped`); else `409 STOPS_OUTSTANDING` with the count remaining. Sets `tours.status='completed'`, `completed_at`. Returns `TourComplete`: assigned `dropZone` (`zones` of the tour), and `shortPickCount` for the "(N short-picks raised — supervisor notified)" footnote.

#### `POST /tours/{tourId}/drop-tote` (AC 7)
Validates `dropZoneBarcode` matches the tour's assigned `zone`. In one transaction: write `pick_event(event_type='drop_tote', scanned_value)`; transition the paired `totes` row `picked → at_pack_queue`; enqueue `tote.at_pack_queue` to **notify the Pack Station App**. Errors: `409 WRONG_DROP_ZONE`, `409 TOUR_NOT_COMPLETE`. Idempotent.

### 6.4 Reference / lookups

| Method | Path | Purpose | Auth | Response |
|---|---|---|---|---|
| GET | `/stops/{stopId}/substitution-eligibility` | Whether Substitute should render for this stop's title. | Owner picker | `200 { allowed, candidates? }` |

Drives the conditional rendering of the **Substitute** button (AC 13, field `mobile-picker-btn-short-substitute`). Returns `{ allowed: boolean }` and, when allowed, candidate substitute ISBNs.

## 7. Validation rules summary

- **ISBN-13 checksum:** mod-10 weighted (1,3,1,3…) over the first 12 digits must equal the 13th. Applied on `scan-isbn` and on `substituteIsbn13`. (AC 4, 13)
- **Shelf match:** scanned address must string-equal `shelf_locations.shelf_address` for the stop. (AC 3)
- **Sequence guard:** `confirm-qty` requires a passed `scan-shelf` **and** `scan-isbn` for the same stop; `scan-isbn` requires a passed `scan-shelf`. No skipping; the only release is short-pick. (AC 9)
- **Qty bounds:** `1 ≤ qty ≤ expected_qty`; stock guard prevents `current_qty` going negative. (AC 5)
- **Actor integrity:** `picker_id` / `device_id` always from the JWT. (AC 5, 20)
- **One-hand ergonomics** (AC 8) are a front-end concern (≥56pt buttons, audio/error tones); the back-end's contribution is fast, unambiguous `blocked`/`next` responses so the FE can fire the right tone.

## 8. Service & module layout

```
src/
  modules/
    auth/                 — AD token exchange, JWT issue/revoke, device binding guard
    tours/
      tours.controller.ts — /tours, /history, /{id}, start, pair-tote, complete
      tours.service.ts    — tour lifecycle, ownership checks, drop-off
      tours.repository.ts
    stops/
      stops.controller.ts — scan-shelf, scan-isbn, confirm-qty, short-pick
      stops.service.ts    — scan validation, qty + stock decrement (tx), sequencing
      isbn.validator.ts    — ISBN-13 checksum
    shortpick/
      shortpick.service.ts — exception creation, replenishment trigger, stock lock,
                             substitution-rules check, supervisor-queue outbox
    events/                — outbox publisher: shortpick.raised, tote.at_pack_queue
    audit/                 — append-only pick_events + audit_log writer
  common/
    guards/                — JwtAuthGuard, DeviceBindingGuard, TourOwnershipGuard
    idempotency/           — Idempotency-Key middleware (Redis-backed)
    filters/               — error envelope exception filter
```

Cross-cutting: `JwtAuthGuard` + `DeviceBindingGuard` on every Picker route; `TourOwnershipGuard` resolves `{tourId}` and rejects non-owners with `404`; `IdempotencyMiddleware` short-circuits replays; `AuditInterceptor` writes `audit_log` for every blocking event (shelf mismatch, ISBN mismatch, short-pick, substitute — AC 20).

Business rules that live in services, not controllers: the scan sequence lock (AC 9), short-pick branching side effects (AC 10–13), stock decrement guard (AC 5), tour-complete gating (AC 6), and "short-picked/skipped still completes the tour" (AC 6).

## 9. Sequence diagrams

### 9.1 Happy-path stop (scan → confirm)

```mermaid
sequenceDiagram
    participant FE as Picker Handheld
    participant API as NestJS API
    participant DB as PostgreSQL
    FE->>API: POST /stops/{id}/scan-shelf {shelfBarcode}
    API->>DB: SELECT stop, shelf_location
    API->>DB: INSERT pick_event(scan_shelf, is_blocked=false)
    API-->>FE: 200 {blocked:false, next:"scan_isbn"}
    FE->>API: POST /stops/{id}/scan-isbn {isbn13}
    API->>API: match expected ISBN + checksum
    API->>DB: INSERT pick_event(scan_isbn, is_blocked=false)
    API-->>FE: 200 {blocked:false, next:"confirm_qty"}
    FE->>API: POST /stops/{id}/confirm-qty {qty}
    API->>DB: BEGIN; INSERT pick_event(qty_confirmed)
    API->>DB: UPDATE shelf_locations.current_qty -= qty
    API->>DB: UPDATE tour_stops status='picked'; COMMIT
    API-->>FE: 200 {stop, nextStop}
```

### 9.2 Short-pick: Item Missing

```mermaid
sequenceDiagram
    participant FE as Picker Handheld
    participant API as NestJS API
    participant DB as PostgreSQL
    participant Q as Outbox/Queue
    participant SUP as Supervisor Console
    FE->>API: POST /stops/{id}/short-pick {reason:"missing"}
    API->>DB: BEGIN
    API->>DB: INSERT pick_event(short_pick, reason=missing)
    API->>DB: UPDATE tour_stops status='short_picked'
    API->>DB: INSERT replenishment_tasks(open)
    API->>DB: INSERT short_pick_exceptions(open, replenishment_task_id)
    API->>DB: UPDATE tours.short_pick_count += 1
    API->>DB: INSERT outbox(shortpick.raised); COMMIT
    Q->>SUP: shortpick.raised -> Supervisor Short-pick Queue
    API-->>FE: 200 {options:["skip_continue","call_supervisor","substitute?"]}
```

### 9.3 Drop-off

```mermaid
sequenceDiagram
    participant FE as Picker Handheld
    participant API as NestJS API
    participant DB as PostgreSQL
    participant Q as Outbox/Queue
    participant PACK as Pack Station App
    FE->>API: POST /tours/{id}/drop-tote {dropZoneBarcode}
    API->>API: validate barcode == assigned zone
    API->>DB: BEGIN; INSERT pick_event(drop_tote)
    API->>DB: UPDATE totes status 'picked'->'at_pack_queue'
    API->>DB: INSERT outbox(tote.at_pack_queue); COMMIT
    Q->>PACK: tote.at_pack_queue -> notify Pack Station
    API-->>FE: 200 {tote, zone}
```

## 10. Integrations

| Integration | Purpose | Auth | Transport | Retry policy | Failure handling |
|---|---|---|---|---|---|
| Active Directory | Picker authentication (AD account) | AD/OIDC token | HTTPS at `/auth/ad-exchange` | None (interactive) | `401 AD_AUTH_FAILED`; picker retries login |
| Supervisor Short-pick Queue | Route short-pick exceptions to supervisor | Internal event | BullMQ `shortpick.raised` via outbox | Exp. backoff, 5 attempts → DLQ | Outbox guarantees no lost exception; DLQ alert |
| Pack Station App | Notify tote arrived at pack queue | Internal event | BullMQ `tote.at_pack_queue` via outbox | Exp. backoff, 5 attempts → DLQ | Tote state already persisted; event re-driven from outbox |
| Replenishment | Trigger row on Item Missing | DB write | In-transaction insert | n/a (Phase 1 trigger only; workflow is Phase 2) | Row persists; Phase 2 picks it up |

**No offline mode** (AC 14): if the handheld loses network mid-tour the picker stops, reports by phone, and resumes when connectivity returns — there is no local pick-event cache in Phase 1.

## 11. Non-functional requirements

- **Latency:** `GET /tours` and `/stops` P95 < 200 ms; scan/confirm writes P95 < 400 ms (single-row + one decrement in a short transaction). The handheld must feel instant per scan.
- **Audit:** every scan, confirm, short-pick, substitute, and drop writes an immutable `pick_events` row (incl. `is_blocked=true` for rejected scans); every blocking event also writes `audit_log` with actor, timestamp, entity, payload (AC 20). `pick_events` is append-only — no UPDATE/DELETE.
- **Idempotency:** all side-effectful endpoints honor `Idempotency-Key` (Redis, 24h TTL) so scanner double-fires and retries don't double-decrement stock or double-raise exceptions.
- **Concurrency:** stock decrement uses a row-level guard (`current_qty >= qty`) inside the transaction to avoid negative on-hand under concurrent tours on the same location.
- **Pagination:** lists default `limit=20`, max `100`; History search is indexed on `tour_number` and `wave_id`.
- **Security:** DTO validation on every body; actor identity from JWT only; parameterised queries (Prisma); device binding enforced; CORS limited to the handheld origin; secrets in vault.
- **Observability:** structured JSON logs with `traceparent`; metrics for scan-block rate, short-pick rate, and qty-decrement failures; `/health` + `/ready`.
- **Scale assumption:** Phase 1 single warehouse — assumed < 50 RPS, < 1M `pick_events`/launch month. Revisit indexing if off by 10×.

## 12. Open questions & assumptions

**Open questions**
1. On **Item Damaged**, does the handheld supply a specific `stock_unit_id` to lock, or does the back-end resolve the unit from the stop's location? (Spec assumes the FE passes `stockUnitId`; if not, add a resolution rule.)
2. **Substitution rules** source — is eligibility a per-title flag, a rules table, or a supervisor pre-approval per stop? Endpoint `6.4` abstracts this; the rule engine needs definition.
3. When stock is short on `confirm-qty` (location has fewer than `expected_qty`), should the system auto-suggest a partial pick, or force a short-pick? (Spec guards against negative stock and recommends short-pick.)
4. Does **History** search match on ISBN/order reference, or only `tour_number`?
5. Carrier cut-off — is `carrier_cutoff_at` per-tour (as modelled) or derived from the wave/orders?

**Assumptions**
1. AD authentication is exchanged for a service JWT bound to `device_id`; the data dictionary's `users`/`devices` rows are pre-seeded (Phase 1 has no Admin Portal).
2. Blocked scans return `200 {blocked:true}` (not 4xx) and are persisted as `is_blocked` pick events — the rejection is a business outcome, not a transport error.
3. "Back to Roles" (AC 19) is a front-end navigation that keeps the session valid; no back-end call required beyond the existing JWT.
4. Zone-completion celebration and loading-cart/confetti animations (AC 18) are front-end only; the back-end exposes per-stop `zoneId` and stop status so the FE can detect a completed zone.
5. Integer `BIGINT` PKs retained to match `data-dictionary-picker.md` rather than switching to UUIDs.

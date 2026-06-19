# Packer — Pack a Picked Tote — REST API Specification

*NestJS 10 • TypeScript 5 (strict) • PostgreSQL 16 • Prisma • JWT (AD/OIDC) bearer • BullMQ on Redis*

**Project:** Bookstore Warehouse — Phase 1
**Module:** Packer — Pack a Picked Tote (happy path + damage/repack exception)
**Source artifacts:** `phase-1-packer.md` (user story, 25 ACs), `data-dictionary-packer.md` (8 entities)
**Status:** Draft v1.0 — for BA / PM / dev review

---

## 1. Overview

This API powers the **Packer mobile surface** — a single-column, portrait, one-hand pack bench application. The back-end's job is to drive every step of the pack flow (scan tote → select order → verify ISBNs → accept carton → weigh → request label from TMS → seal → mark packed) with a full scan-by-scan audit trail, and to support the closed-loop **damage / repack** exception path that escalates to the Supervisor Pack Exception Queue.

The front-end is presentational and stateless between steps; the back-end owns the pack-session state machine, all validation (tote readiness, ISBN checksum/match, weight tolerance), the TMS label integration with retry, and every status transition (`order: picking → packed`, `tote: at_pack_queue → packing → available`, `pack_session: open → … → packed | repack_pending`).

Out of Phase 1 scope (present in UI but disabled): gift-wrap, packing-slip inserts, cartonization override, offline mode, printer-config settings.

## 2. Wireframe summary

Seven portrait screens, each a full-width column with a sticky bottom CTA:

- **Page 1 — Pack Home.** Active/History tabs, "Scan Tote to Begin" target, collapsible Waiting Totes queue, Back-to-Roles and Sign-Out.
- **Page 1b — Tote Orders.** Shown only for multi-order totes; lists each order with order number, line count, sales-channel badge; packer picks which to pack first.
- **Page 2 — Expected Contents.** Vertical list of expected ISBN lines (thumbnail, title, expected/scanned qty, tick). Sticky "Scan Next ISBN". Entry point to Report Damage / Repack.
- **Page 3 — Verify ISBN.** Fullscreen scanner; verifies each book against an expected line.
- **Page 4 — Carton Recommendation.** One recommendation card (carton, dimensions, fill rate, expected weight); "Accept & Continue to Weigh". No override in Phase 1.
- **Page 5 — Weigh & Label.** Large scale reading, expected weight, variance, OK/Re-check pill; "Print Label" (disabled out of tolerance); after print → tracking strip + Swipe-to-Seal.
- **Page 6 — Pack Complete.** Confetti, order marked packed, carton ID, "Scan Next Tote".
- **Page 7 — Report Damage / Repack.** Reason-code dropdown, optional photo + note, Escalate-to-Supervisor toggle (default on), "Submit Exception".

## 3. Stack & assumptions

- Runtime: Node.js 20 LTS
- Framework: NestJS 10 (Express platform adapter)
- Language: TypeScript 5, strict mode
- Database: PostgreSQL 16; data access via Prisma
- **Auth: JWT bearer issued after Active Directory (AD) login via OIDC.** Non-default vs the skill's generic JWT — chosen because the precondition mandates AD account login on a registered device. Every request also carries a device context (`X-Device-Id`) validated against the `devices` table.
- Background jobs / retries: BullMQ on Redis (TMS retry worker, audit-log writer, supervisor-queue push)
- Validation: class-validator + class-transformer DTOs
- Real-time: Server-Sent Events (SSE) for the scale reading and the Supervisor-queue acknowledgement; polling fallback documented in §11
- Tests: Jest + Supertest
- API base path: `/api/v1`; all paths below are relative to it.
- IDs: the data dictionary uses `BIGINT` surrogate PKs — this spec keeps `BIGINT` to match the existing schema rather than switching to UUID. IDs are not guessable resources because every endpoint is authorization-scoped to the active session.

## 4. Domain model

### 4a. Entities

| Entity | Purpose | Owns | Key fields |
|---|---|---|---|
| `totes` | Physical tote moving picked books to the pack bench | Tote lifecycle/status | `tote_id`, `tote_barcode`, `status`, `pack_station_id` |
| `pack_sessions` | One packing session for one order at a station | Weigh/label state, status machine | `pack_session_id`, `tote_id`, `order_id`, `packer_id`, `station_id`, `status` |
| `pack_lines` | Expected vs scanned ISBN lines (Expected Contents) | Verification progress | `pack_line_id`, `pack_session_id`, `isbn13`, `expected_qty`, `scanned_qty`, `is_verified` |
| `pack_scan_events` | Audit row per ISBN scan (incl. blocked) | Scan audit | `pack_scan_id`, `pack_session_id`, `scanned_isbn13`, `is_blocked`, `block_reason` |
| `cartons` | Carton master data for recommendation + tare | Read-only catalogue | `carton_id`, `carton_code`, `inner_*_mm`, `tare_weight_g` |
| `shipments` | Carrier shipment created on label issue | Label/tracking/handoff | `shipment_id`, `order_id`, `pack_session_id`, `tracking_number`, `label_status` |
| `pack_exceptions` | Damage / repack exception | Exception lifecycle | `pack_exception_id`, `pack_session_id`, `order_id`, `reason_code`, `escalate_to_supervisor`, `status` |
| *(shared, FK only)* | `books`, `orders`, `order_lines`, `users`, `devices`, `stations`, `stock_units`, `carriers`, `audit_log` | Defined in Admin/Login dictionaries | referenced by FK |

### 4b. Relationships

`totes` 1—N `pack_sessions` (multi-order tote → one session per order). `pack_sessions` 1—N `pack_lines` 1—N `pack_scan_events`. `pack_sessions` 1—1 `shipments` on successful label + mark-packed. `pack_sessions` N—1 `cartons`. `pack_exceptions` lock a `stock_units` row and push the order to `repack_pending`; resolved by the Supervisor Console. `shipments` N—1 `manifests` at carrier cut-off (Supervisor module, out of this spec).

## 5. API endpoints

All endpoints require a valid AD-derived JWT bearer and a valid `X-Device-Id` header bound to a registered pack device, unless noted. Role for every pack endpoint is **Packer** (or **Supervisor**, who inherits read). The caller is implicitly scoped to their own active sessions; cross-packer access returns `404` (no info leak).

### 5.1 Pack Home & queue

| Method | Path | Purpose | Auth | Request | Response |
|---|---|---|---|---|---|
| GET | `/pack/home` | Packer name + waiting-tote count for Active tab (AC 1) | Packer | — | `200 { packer, waitingToteCount }` |
| GET | `/pack/queue` | Collapsible Waiting Totes list at this station | Packer | `?stationId` | `200 { data: ToteSummary[] }` |
| GET | `/pack/history` | Completed pack sessions with search (AC 21) | Packer | `?q&page&limit` | `200 { data: PackSessionSummary[], page }` |

### 5.2 Tote scan & order selection

| Method | Path | Purpose | Auth | Request | Response |
|---|---|---|---|---|---|
| POST | `/pack/totes/scan` | Scan a tote to begin; validates `at_pack_queue` (AC 4) | Packer | `{ toteBarcode, stationId }` | `200 ToteScanResult` |
| GET | `/pack/totes/{toteId}/orders` | List orders in a multi-order tote (AC 5) | Packer | — | `200 { data: ToteOrder[] }` |
| POST | `/pack/sessions` | Start a pack session for a chosen order | Packer | `{ toteId, orderId, stationId }` | `201 PackSession` |

**`POST /pack/totes/scan`** — Scan tote to begin.
*Request:* `toteBarcode` (string, required, max 64), `stationId` (bigint, required, must match the device's station).
*Response 200:* `{ toteId, status, orderCount, singleOrderId? }`. When `orderCount === 1`, `singleOrderId` is returned so the FE can skip Page 1b and the client may immediately `POST /pack/sessions`.
*Errors:* `404` tote barcode unknown. `409 TOTE_NOT_READY` when `status != 'at_pack_queue'` → FE shows "Tote not ready for packing" (AC 4). `409 TOTE_ALREADY_PACKING` if a session is already open for the tote at another station.
*Side effects:* none yet (session is created by the next call). Logs a scan attempt to `audit_log`.

**`POST /pack/sessions`** — Start a session for one order in the tote.
*Request:* `{ toteId, orderId, stationId }`.
*Response 201:* `PackSession` with `status='open'`, the generated `pack_lines` (from `order_lines`), and the carton recommendation seed.
*Side effects:* `INSERT pack_sessions`; bulk `INSERT pack_lines` from the order's lines; transition `totes.status → 'packing'`; set `pack_sessions.started_at`. Idempotent per `(tote_id, order_id)` while a non-terminal session exists — a repeat call returns the existing open session (`200`).

### 5.3 Expected contents & ISBN verification

| Method | Path | Purpose | Auth | Request | Response |
|---|---|---|---|---|---|
| GET | `/pack/sessions/{id}/lines` | Expected Contents list (AC 6) | Packer | — | `200 { data: PackLine[] }` |
| POST | `/pack/sessions/{id}/scans` | Verify one scanned ISBN-13 (AC 7, 8) | Packer | `{ scannedIsbn13 }` | `200 ScanResult` |

**`GET /pack/sessions/{id}/lines`** — Expected Contents.
*Response 200:* array of `{ packLineId, isbn13, title, coverThumbnailUrl, expectedQty, scannedQty, isVerified }`, one per line (AC 6). Sorted by line sequence.

**`POST /pack/sessions/{id}/scans`** — Verify a scanned ISBN.
*Request:* `scannedIsbn13` (char(13), required). Server validates ISBN-13 checksum **and** that it matches an unverified expected line (AC 7).
*Response 200 (match):* `{ matched: true, packLineId, scannedQty, isVerified, allVerified }`. Increments `scanned_qty`; sets `is_verified` and `verified_at` when `scanned_qty == expected_qty`; `allVerified` flips true when every line is verified (gates §5.4).
*Response 200 (blocked):* `{ matched: false, blockReason: "Unexpected ISBN — remove from tote" }` with HTTP `200` so the FE can render the inline error + error tone + secondary "Report Damage / Repack" button (AC 8). A blocked scan is **not** a transport error — it is a recorded business event.
*Side effects (every call, matched or blocked):* `INSERT pack_scan_events` (with `is_blocked`, `block_reason`, `packer_id`, `device_id`); blocked scans also write to `audit_log` (AC 23). Checksum failure is treated as blocked with reason "Invalid ISBN checksum".
*Idempotency:* duplicate scan of an already-fully-verified line returns `200 { matched:false, blockReason:"Line already complete" }` rather than over-counting.

### 5.4 Carton recommendation & weigh/label

| Method | Path | Purpose | Auth | Request | Response |
|---|---|---|---|---|---|
| GET | `/pack/sessions/{id}/carton-recommendation` | Recommended carton card (AC 12) | Packer | — | `200 CartonRecommendation` |
| POST | `/pack/sessions/{id}/accept-carton` | Accept the recommendation, advance to weigh | Packer | — | `200 PackSession` |
| GET | `/pack/sessions/{id}/scale` (SSE) | Live scale reading stream | Packer | — | `text/event-stream` weight events |
| POST | `/pack/sessions/{id}/weigh` | Record actual weight, compute variance (AC 10, 11) | Packer | `{ actualWeightG }` | `200 WeighResult` |
| POST | `/pack/sessions/{id}/label` | Request label from TMS, send ZPL (AC 12, 13) | Packer | `{}` (Idempotency-Key) | `200 Shipment` / `202` retrying |
| POST | `/pack/sessions/{id}/seal` | Swipe-to-Seal → mark packed (AC 14, 15) | Packer | — | `200 PackComplete` |

**`GET /pack/sessions/{id}/carton-recommendation`** — Phase 1 accepts only; no override.
*Response 200:* `{ recommendedCartonId, cartonCode, innerLengthMm, innerWidthMm, innerHeightMm, fillRatePct, expectedWeightG }`. `expectedWeightG = Σ(books.weight) + cartons.tare_weight_g` (AC 10/23).

**`POST /pack/sessions/{id}/weigh`** — Record weight & compute variance.
*Request:* `actualWeightG` (int, required, > 0) — captured from the scale (also streamed via the SSE endpoint).
*Response 200:* `{ actualWeightG, expectedWeightG, weightVariancePct, weightStatus }` where `weightStatus = 'ok'` iff `|variance| <= 5%`, else `'recheck'` (AC 11). When `recheck`, the FE keeps Print Label disabled and shows "Re-check contents and tare".
*Side effects:* persists `actual_weight_g`, `weight_variance_pct`, `weight_status` on the session; transition `status → 'weighing'`. A `recheck` result is logged to `audit_log` (AC 23).

**`POST /pack/sessions/{id}/label`** — Request carrier label from TMS. **Side-effectful, idempotent, retried.**
*Auth:* Packer. *Header:* `Idempotency-Key` (required) so retries never double-issue a label.
*Preconditions (server-enforced):* every line verified (`allVerified`) **and** `weight_status = 'ok'`; otherwise `409` (AC 9, 11). Phase 1 uses the recommended carton only.
*Behavior:* calls TMS to generate carrier label + tracking number; on success stores `tracking_number`, `label_url`, `zpl_payload` on the `shipments` row and dispatches ZPL to the station's assigned printer.
*Response 200:* `Shipment { shipmentId, trackingNumber, labelUrl, labelStatus:'printed' }`.
*Response 202:* `{ labelStatus:'pending', retryCount }` while the BullMQ worker retries up to 3 times across 60s (AC 13); FE polls `GET /pack/sessions/{id}/label` for the result.
*Errors:* `409 LABEL_PRECONDITION` (not all verified / weight out of tolerance). `502 TMS_UNREACHABLE` after retries exhausted → `label_status='failed'`, FE prompts the packer to call the supervisor, and a label-failure `pack_exception` surfaces in the Supervisor Pack Exception Queue (AC 13).
*Side effects:* `INSERT/UPDATE shipments`; `label_retry_count` incremented per attempt; transition session `status → 'labelled'` on success; `audit_log` on every attempt and on final failure.

**`POST /pack/sessions/{id}/seal`** — Swipe-to-Seal confirmation (replaces tap "Mark Packed", AC 14).
*Precondition:* `label_status='printed'`.
*Response 200:* `{ orderId, orderNumber, cartonId, packedAt }` for the Pack Complete screen (confetti is FE-only, AC 16).
*Side effects (single transaction, AC 15):* transition `orders.status → 'packed'` (from `picking`); set `pack_sessions.status='packed'`, `packed_at=now()`; persist final `shipments` row with tracking + label URL; free the tote (`totes.status → 'available'`); write `audit_log`. Idempotent: a second seal on a packed session returns the same `200` payload.

### 5.5 Damage / repack exception

| Method | Path | Purpose | Auth | Request | Response |
|---|---|---|---|---|---|
| GET | `/pack/damage-reasons` | Reason-code options for the dropdown (AC 17) | Packer | — | `200 { data: ReasonCode[] }` |
| POST | `/pack/sessions/{id}/exception-photo` | Upload optional damage photo (multipart) | Packer | `multipart/form-data` | `201 { photoUrl }` |
| POST | `/pack/sessions/{id}/exceptions` | Submit damage/repack exception (AC 18, 19) | Packer | `CreateExceptionDto` | `201 PackException` |

**`POST /pack/sessions/{id}/exceptions`** — Submit exception.
*Request (`CreateExceptionDto`):* `{ reasonCode: 'damaged_on_shelf'|'damaged_in_transit'|'mis_pick'|'customer_note', orderLineId?, isbn13?, photoUrl?, damageNote?, escalateToSupervisor: boolean (default true) }`. `reasonCode` required; `damageNote` max 255.
*Response 201:* `PackException { packExceptionId, status }` — `status='escalated'` when `escalateToSupervisor`, else `'open'`.
*Side effects (single transaction, AC 18):* lock the affected inventory unit (`stock_units.unit_status → 'damaged_locked'`); transition the order to `repack_pending`; `INSERT pack_exceptions` (packer, station, order, ISBN, reason, optional photo); if `escalateToSupervisor` is on, enqueue a push to the **Supervisor Pack Exception Queue** (BullMQ); write `audit_log`. When the toggle is off, the packer resolves locally and nothing is pushed to the supervisor queue (AC 19).
*Post-state:* the affected order's session is blocked from packing progression while `repack_pending`; the packer may start a different tote via `POST /pack/totes/scan` (AC 20).

### 5.6 Session & navigation

| Method | Path | Purpose | Auth | Request | Response |
|---|---|---|---|---|---|
| GET | `/pack/sessions/{id}` | Current session state (resume after navigation) | Packer | — | `200 PackSession` |
| POST | `/auth/logout` | Sign out, invalidate session (AC 24) | Packer | — | `204` |

"Back to Roles" (AC 22) is a pure client navigation to Role Selection and does **not** invalidate the JWT — no endpoint required. Phase 2 UI elements (gift-wrap, cartonization override) have no Phase 1 endpoints and must be hidden/disabled (AC 25).

## 6. Status codes & error envelope

All errors use one envelope:

```json
{ "code": "TOTE_NOT_READY", "message": "Tote not ready for packing.", "traceId": "..." }
```

| Code | HTTP | Raised by |
|---|---|---|
| `TOTE_NOT_READY` | 409 | tote not `at_pack_queue` (AC 4) |
| `TOTE_ALREADY_PACKING` | 409 | session open elsewhere |
| `UNEXPECTED_ISBN` | 200 (business) | scan no match (AC 8) — returned in body, not as HTTP error |
| `LABEL_PRECONDITION` | 409 | not all verified / weight out of tolerance (AC 9, 11) |
| `TMS_UNREACHABLE` | 502 | TMS retries exhausted (AC 13) |
| `SESSION_BLOCKED_REPACK` | 409 | progressing a `repack_pending` order (AC 20) |
| `VALIDATION_ERROR` | 422 | DTO validation |
| `UNAUTHENTICATED` / `FORBIDDEN` | 401 / 403 | missing/invalid JWT or device |

## 7. Data model (SQL excerpt)

The authoritative schema is `data-dictionary-packer.md`. The pack-session state machine and the constraints this API relies on:

```sql
CREATE TYPE tote_status AS ENUM
  ('available','paired','picked','at_pack_queue','packing','packed');
CREATE TYPE pack_session_status AS ENUM
  ('open','verifying','weighing','labelled','packed','repack_pending');
CREATE TYPE weight_status AS ENUM ('ok','recheck');
CREATE TYPE label_status AS ENUM ('pending','printed','failed');
CREATE TYPE pack_exception_reason AS ENUM
  ('damaged_on_shelf','damaged_in_transit','mis_pick','customer_note');
CREATE TYPE pack_exception_status AS ENUM ('open','escalated','resolved');

-- Indexes the hot paths need:
CREATE INDEX idx_pack_sessions_tote   ON pack_sessions(tote_id);
CREATE INDEX idx_pack_sessions_order  ON pack_sessions(order_id);
CREATE INDEX idx_pack_lines_session   ON pack_lines(pack_session_id);
CREATE INDEX idx_pack_scan_session    ON pack_scan_events(pack_session_id, created_at);
CREATE UNIQUE INDEX uq_shipment_tracking ON shipments(tracking_number)
  WHERE tracking_number IS NOT NULL;

-- Invariants enforced in DB, not just app:
ALTER TABLE pack_lines  ADD CONSTRAINT chk_scanned_le_expected
  CHECK (scanned_qty <= expected_qty);
ALTER TABLE pack_sessions ADD CONSTRAINT chk_variance_sane
  CHECK (weight_variance_pct IS NULL OR weight_variance_pct BETWEEN -100 AND 100);
```

## 8. Service & module layout

```
src/modules/
  pack/
    pack.module.ts
    pack.controller.ts            — Home, queue, history, tote scan, session
    pack-verification.controller.ts — lines, scans
    pack-weigh-label.controller.ts  — carton, weigh, scale SSE, label, seal
    pack-exception.controller.ts    — damage reasons, photo, exceptions
    services/
      pack-session.service.ts     — session lifecycle + state machine
      verification.service.ts     — ISBN checksum + match, scan-event audit
      cartonization.service.ts    — recommendation (read-only in P1)
      weigh.service.ts            — variance vs expected, tolerance gate
      label.service.ts            — TMS orchestration, retry, ZPL dispatch
      exception.service.ts        — lock unit, repack_pending, escalation
    dto/ ...
  shared/  AuthModule (AD/OIDC), DeviceGuard, AuditModule, TmsModule, PrinterModule, QueueModule
```

Key business rules (transport-independent, live in services): a tote may be scanned only in `at_pack_queue`; an ISBN scan must pass checksum **and** match an open line; the weigh step is gated until all lines verified; label printing is gated on `weight_status='ok'`; sealing moves `order: picking → packed` and frees the tote atomically; submitting an exception locks stock and blocks packing progression until supervisor resolution.

## 9. Sequence diagrams

**Happy path — scan to packed:**

```mermaid
sequenceDiagram
    participant FE as Packer Mobile
    participant API as NestJS API
    participant DB as PostgreSQL
    participant TMS as TMS / Carrier
    participant PRN as ZPL Printer
    FE->>API: POST /pack/totes/scan {toteBarcode}
    API->>DB: SELECT tote; assert status=at_pack_queue
    API-->>FE: 200 {toteId, orderCount}
    FE->>API: POST /pack/sessions {toteId, orderId}
    API->>DB: INSERT pack_session + pack_lines; tote→packing
    loop each book
        FE->>API: POST /pack/sessions/{id}/scans {isbn13}
        API->>DB: validate + INSERT pack_scan_events; tick line
    end
    FE->>API: POST /pack/sessions/{id}/weigh {actualWeightG}
    API-->>FE: 200 {variance, weightStatus}
    FE->>API: POST /pack/sessions/{id}/label (Idempotency-Key)
    API->>TMS: create label (retry up to 3 / 60s)
    TMS-->>API: tracking + label
    API->>PRN: send ZPL
    API->>DB: INSERT shipments; session→labelled
    API-->>FE: 200 {trackingNumber}
    FE->>API: POST /pack/sessions/{id}/seal
    API->>DB: order→packed; session→packed; tote→available
    API-->>FE: 200 PackComplete
```

**Damage / repack exception:**

```mermaid
sequenceDiagram
    participant FE as Packer Mobile
    participant API as NestJS API
    participant DB as PostgreSQL
    participant SUP as Supervisor Queue
    FE->>API: POST /pack/sessions/{id}/exceptions {reasonCode, escalate}
    API->>DB: stock_unit→damaged_locked; order→repack_pending; INSERT pack_exceptions
    alt escalate on
        API->>SUP: push exception (BullMQ)
        API->>DB: exception.status=escalated
    else escalate off
        API->>DB: exception.status=open (resolve locally)
    end
    API-->>FE: 201 PackException
```

## 10. Integrations

| Integration | Purpose | Auth | Base URL | Rate limit | Retry policy | Failure handling |
|---|---|---|---|---|---|---|
| TMS / Carrier | Generate label + tracking (AC 12) | API key / mTLS | env `TMS_BASE_URL` | per carrier contract | up to 3 attempts / 60s, exp. backoff, `Idempotency-Key` | `502 TMS_UNREACHABLE`; `label_status='failed'`; surface in Supervisor Pack Exception Queue (AC 13) |
| ZPL Printer | Print label at station (AC 12) | LAN / IPP | station-assigned | n/a | 1 retry | toast failure; allow re-print without re-issuing label |
| Pack Scale | Live weight (AC 10) | LAN serial/HTTP bridge | station-assigned | n/a | n/a | manual entry fallback flagged to audit |
| Active Directory (OIDC) | Packer login | OIDC | env `AD_ISSUER` | n/a | n/a | `401` on invalid token |
| Supervisor Pack Exception Queue | Escalate exceptions (AC 18) | internal | service bus | n/a | outbox + retry | outbox row retried by worker |

## 11. Non-functional requirements

- **Performance.** P95 < 200ms for reads (`/lines`, `/home`, `/queue`); < 150ms for `/scans` so scanning feels instant; label call is async (202 + poll) so the UI never blocks on TMS. Scale readings via SSE (poll fallback every 500ms).
- **One-hand UX support (server side).** Every successful scan returns a body cue the FE turns into an audio confirm; every blocked scan returns `blockReason` for the error tone (AC 3).
- **Pagination.** `/pack/history` offset-based, default `limit=20`, hard max 100.
- **Idempotency.** `/label` requires `Idempotency-Key`; `/seal`, `/sessions`, and exception submit are idempotent on their natural keys.
- **Rate limiting.** Per-user + per-device; scans exempt from throttling (bursty by nature) but recorded.
- **Observability.** `traceId` on every response and error; every blocking event (ISBN mismatch, weight variance, label failure, exception raised) written to `audit_log` with actor, timestamp, entity, payload (AC 23).
- **Security.** AD/OIDC bearer + `X-Device-Id` device guard; all queries parameterised; photo upload virus-scanned and stored object-side, only the URL persisted.
- **State integrity.** Tote-free, order-packed, shipment-persist all in one DB transaction on seal; exception lock + repack transition in one transaction.

## 12. Open questions & assumptions

**Open questions**
1. Scale integration transport — is the pack scale exposed over HTTP, serial bridge, or a station agent? Affects the SSE/`/weigh` design.
2. Is the carton recommendation computed live (cartonization service) or pre-seeded on the order before it reaches pack? Phase 1 accepts only, but the source of the recommendation isn't specified.
3. Photo storage target (S3-compatible bucket vs on-prem object store) and retention period for damage photos.
4. Does a label-failure exception (AC 13) reuse the `pack_exceptions` table with a synthetic reason code, or a separate exception type? Assumed `pack_exceptions` with reason handled by supervisor.
5. Multi-order tote — must all orders in a tote be packed before the tote frees, or does each session free independently? Assumed the tote frees only when its last open session completes.

**Assumptions**
1. Kept `BIGINT` surrogate keys to match the existing data dictionary rather than switching to UUID.
2. Unexpected-ISBN is returned as HTTP `200` with a `blockReason` body (a recorded business event), not a `4xx`, so the scanner UX stays in-flow.
3. AD login yields a JWT bearer; "Back to Roles" does not invalidate it, only "Sign Out" does (AC 22 vs 24).
4. Assumed volume < 50 pack RPS and < 1M `pack_sessions`/year at launch — revisit indexing if off by 10×.
5. Confetti, tape-rip sound, and Swipe gesture are FE concerns; the back-end only exposes the `seal` transition.

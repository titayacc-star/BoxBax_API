# Warehouse API — Phase 1

REST API for the Bookstore Warehouse Phase 1 backend, implemented in **TypeScript** with
[ElysiaJS](https://elysiajs.com) on Node.js and a **SQLite** database (`node:sqlite`).
Structured per `DESIGN_PATTERN.md` (feature-based modules) with built-in **Swagger UI** at
`/swagger`.

Modules implemented:

- **Login & Role Selection** — `api-spec-login.md` / `phase-1-login.md`: AD-style
  authentication (mocked for Phase 1), a VPN gate, session lifecycle, and role selection
  that routes a user to the correct app surface.
- **Admin — Manual Order Entry** — `api-spec-admin.md` / `phase-1-admin.md`: the only
  writable order-creation path in Phase 1. An admin captures customer, shipping, carrier,
  payment, and order lines (ISBN-13 + qty); on save the order is persisted in `released`
  status and surfaced to the Supervisor inbox.
- **Supervisor Console** — `api-spec-supervisor.md` / `phase-1-supervisor.md`: drives a wave
  from release to dispatch — Daily Operations KPI tiles, Orders Inbox + read-only Order Detail,
  Wave Builder / Approve (tour generation) / Reject, Wave Detail, the real-time Wave Board,
  read-only Wave Windows, Routing Strategy selection/tuning (S-shape / ACO / TSP), the Daily
  Manifest build + sign-off, and read-only Master Data. Every state-changing action writes to
  `audit_log` (AC 19).

## Requirements

- Node.js **22.5+** (uses the built-in `node:sqlite` module)
- No native build step, no Bun required

## Setup

```bash
npm install
cp .env.example .env
npm run seed     # creates ./data/warehouse.db with demo users, roles, devices, carriers, books
npm start        # serves on http://localhost:3000
```

`npm run dev` runs with watch mode (tsx) for auto-reload. `npm run typecheck` runs `tsc --noEmit`.

## Project structure (per `DESIGN_PATTERN.md`)

```text
src/
├── modules/
│   ├── auth/
│   │   ├── dto/auth.dto.ts            # TypeBox schemas (validation + Swagger)
│   │   ├── services/auth.service.ts   # Business logic (no HTTP)
│   │   └── auth.controller.ts         # Routes + validation only
│   ├── admin/
│   │   ├── dto/admin.dto.ts           # Carrier / book / create-order schemas
│   │   ├── services/admin.service.ts  # Order validation, pricing, persistence, audit
│   │   └── admin.controller.ts        # /admin routes
│   └── supervisor/
│       ├── dto/supervisor.dto.ts          # Query / body / param schemas
│       ├── services/supervisor.service.ts # Waves, tours, routing, manifests, KPIs, audit
│       └── supervisor.controller.ts       # Dashboard, Orders, Waves, Routing, Shipping, Master Data
├── config/environment.ts              # Env variables
├── db/                                # node:sqlite connection, schema.sql, seed.ts
├── lib/                               # errors, crypto, audit, surfaces, isbn
├── plugins.ts                         # Global plugins (CORS, Swagger)
└── index.ts                           # Entry point
```

## Swagger

Interactive API docs are served by `@elysiajs/swagger`:

- UI: `http://localhost:3000/swagger`
- OpenAPI JSON: `http://localhost:3000/swagger/json`

Endpoints are grouped under the **Auth**, **Admin**, **Dashboard**, and **Supervisor · …**
tags. Authorize with the `session_id` from `POST /auth/login` (Bearer).

## Database browser (Drizzle Studio)

Browse and edit `./data/warehouse.db` in a web UI with Drizzle Studio:

```bash
npm run studio    # opens https://local.drizzle.studio
```

Studio reads `drizzle.config.ts` and connects to the SQLite file at `DB_PATH`
(default `./data/warehouse.db`) via `@libsql/client`. The app itself still uses
the built-in `node:sqlite` driver — Drizzle Kit is a dev-only tool here.

`npm run db:pull` re-introspects the live database and regenerates the Drizzle
schema/relations under `./drizzle/` (handy after editing `src/db/schema.sql`).

> Drizzle Kit drivers ship native binaries, so run `npm install` on your own
> machine before the first `npm run studio` to fetch the build for your OS.

## Authentication & authorization model (Phase 1)

Real AD bind is out of scope for Phase 1, so credentials are verified against a salted
**SHA-256 password hash** stored on the seeded `users` rows. Everything else (roles,
sessions, devices, audit) matches the production data model.

The **VPN gate** is driven by a request header on `POST /auth/login`:

| Header | Effect |
|--------|--------|
| `X-VPN-Verified: true` | VPN detected — login proceeds |
| absent / any other value | `403 VPN_REQUIRED` |

All other endpoints authenticate with `Authorization: Bearer <session_id>`. The `/admin/*`
endpoints additionally require the session's **active role** to be `admin` (set via
`POST /auth/select-role`); otherwise they return `403 FORBIDDEN_ROLE`.

## Endpoints

### Auth

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| POST | `/api/v1/auth/login` | VPN header | Authenticate, issue session, return assigned roles |
| GET | `/api/v1/auth/roles` | Bearer | Role cards for the current session |
| POST | `/api/v1/auth/select-role` | Bearer | Set active role, return redirect surface |
| POST | `/api/v1/auth/switch-role` | Bearer | Clear active role (Back to Roles) |
| POST | `/api/v1/auth/logout` | Bearer | Invalidate session |
| GET | `/api/v1/auth/session` | Bearer | Current session state (route guard helper) |

### Admin — Manual Order Entry

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| GET | `/api/v1/admin/carriers` | Bearer + admin | List active carriers (Add Order dropdown) |
| GET | `/api/v1/admin/books/{isbn13}` | Bearer + admin | Catalog lookup — auto-fill title + unit price |
| POST | `/api/v1/admin/orders` | Bearer + admin | Create a `released` order with lines; writes audit |

### Supervisor Console

All endpoints require `Authorization: Bearer <session_id>` **and** the session's active role
to be `supervisor`; otherwise they return `403 FORBIDDEN_ROLE`.

| Method | Path | Purpose | AC |
|--------|------|---------|----|
| GET | `/api/v1/auth/me` | Profile + Phase 1 navigation (fixed order, no Phase 2 entries) | 2, 14, 15 |
| GET | `/api/v1/dashboard/kpis` | Five Daily Operations KPI tiles | 1 |
| GET | `/api/v1/orders` | Orders Inbox (4 statuses, sorted `released_at` desc) | 3 |
| GET | `/api/v1/orders/{order_id}` | Read-only Order Detail | 4 |
| GET | `/api/v1/waves/candidates` | Wave Builder candidates grouped by carrier cut-off + projections | 5 |
| POST | `/api/v1/waves` | Materialise a candidate wave (`building`) | 5 |
| POST | `/api/v1/waves/{wave_id}/approve` | Approve: `released→picking`, generate tours, push to pickers | 6 |
| POST | `/api/v1/waves/{wave_id}/reject` | Reject: return orders to `released`, discard tours | 7 |
| GET | `/api/v1/waves/{wave_id}` | Wave Detail (header, orders/lines, tours, stops, routing) | 8 |
| GET | `/api/v1/waves/board` | Wave Board Kanban (search `q` + column filters) | 9, 16 |
| GET | `/api/v1/waves/board/stream` | Wave Board snapshot via SSE (poll the board as fallback) | 9 |
| GET | `/api/v1/wave-windows` | Wave Windows (read-only; writes → `405`) | 10 |
| GET | `/api/v1/routing-strategy/active` | Active routing strategy + parameters | 11 |
| GET | `/api/v1/routing-strategy/options` | Selectable algorithms + parameter schema | 11 |
| PUT | `/api/v1/routing-strategy/active` | Save strategy (applies to **next wave** only) | 11 |
| GET | `/api/v1/manifests` | Manifest screen (packed shipments by carrier) | 12 |
| POST | `/api/v1/manifests` | Build Manifest → PDF + electronic feed (`Idempotency-Key`) | 12 |
| GET | `/api/v1/manifests/{manifest_id}` | Manifest detail (read-only) | 12 |
| POST | `/api/v1/manifests/{manifest_id}/sign` | Sign Manifest — lock + carrier hand-off | 13 |
| GET | `/api/v1/master-data/{books\|shelf-locations\|cartons\|totes}` | Read-only Master Data (writes → `405`) | 17 |
| GET | `/api/v1/{carriers\|zones\|warehouses}` | Reference master data (read-only) | 17 |

`POST /api/v1/waves` and the Approve / Build Manifest / Sign Manifest actions accept an
`Idempotency-Key` header; replaying the same key returns the original result instead of
re-executing. Pick-tour generation, projected pick-minutes/walk-meters, and tour counts are
deterministic Phase 1 mocks — the real S-shape / ACO / TSP solvers are Phase 2.

| Method | Path | Auth | Purpose |
|--------|------|------|---------|
| GET | `/health` | none | Liveness check |

Full request/response shapes and error codes are in `api-spec-login.md`, `api-spec-admin.md`,
and `api-spec-supervisor.md`.

### Create-order behaviour (highlights)

- Required: customer name, phone, shipping address, carrier, payment method, payment status,
  and ≥ 1 line with a valid ISBN-13 and qty ≥ 1. Failures return `422 VALIDATION_ERROR` with
  one entry per failing field in `error.errors[]` for inline display.
- ISBN-13 is checksum-validated; unknown ISBNs are blocked (`404 ISBN_NOT_FOUND` on lookup,
  `422` per-field on create) with the message "ISBN not found in catalog".
- `title` and `unit_price` are set **authoritatively from the catalog** — client-supplied
  values are ignored. `line_subtotal`, `order_total`, and `line_count` are computed server-side.
- On success the order is persisted with `sales_channel='manual'`, `status='released'`,
  `released_at=now()`, and an `order_created` row is written to `audit_log` with the full
  order snapshot in `payload_after`.

## Demo accounts (after `npm run seed`)

All demo passwords are `Password123!`.

| Username | Roles | Notes |
|----------|-------|-------|
| `jdoe` | Picker, Supervisor | Multi-role |
| `apacker` | Packer | Single role |
| `ssmith` | Supervisor | Use this account to exercise the Supervisor Console |
| `mlopez` | Picker | Assigned to generated pick tours |
| `kwong` | Picker | Assigned to generated pick tours |
| `admin` | Admin | Use this account to exercise `/admin/*` |
| `norole` | — | Drives the no-role error state (AC 5) |
| `olduser` | Picker | `status = disabled` → INVALID_CREDENTIALS |

Demo device codes: `HH-014` (registered handheld), `RETIRED-1` (retired → 403).

Seeded master data: 6 active carriers (Flash, Kerry, J&T, Thai Post, Best Express, Ninja) plus
one inactive carrier, and a small Book Catalog including `9780132350884` (Clean Code) and
`9780201616224` (The Pragmatic Programmer).

For the Supervisor Console the seed also creates one warehouse, three zones, shelf locations
with a book→shelf map, cartons and totes, per-carrier wave windows, an active ACO routing
strategy, four `released` orders on Flash/Kerry (Wave Builder candidates), and packed shipments
on Flash/Kerry (Daily Manifest + the Packed Cartons / Ready to Dispatch tiles).

## Quick test

```bash
npm run seed
npm start            # in one terminal
npm test             # in another — runs the end-to-end checks (Auth + Admin + Supervisor)
```

The suite covers Auth (VPN gate, login, role selection, logout), Admin (role gate, carrier and
catalog lookups, validation, order creation), and the full Supervisor flow: navigation order,
KPI tiles, Orders Inbox/Detail, the wave lifecycle (build → approve → tours → detail → board,
and reject), Wave Windows, Routing Strategy (save + validation), the Daily Manifest
build/sign-off, and read-only Master Data — 80 checks in total.

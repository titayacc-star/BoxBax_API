# API Specification — Admin Module (Manual Order Entry)

**Project:** Bookstore Warehouse — Phase 1
**Module:** Admin — Manual Order Entry (Phase 1 order source)
**Sources:** `phase-1-admin.md` (user story), `data-dictionary-admin.md` (data model)
**Last updated:** 2026-06-10

---

## 1. Overview

This spec defines the REST API powering the Phase 1 Admin Manual Order Entry feature. It is the **only writable order-creation path** in Phase 1: a Warehouse Administrator manually captures customer details, shipping address, carrier, payment status, and order lines (ISBN-13 + qty). On save the order is persisted in `released` status so it surfaces in the Supervisor Orders Inbox and becomes eligible for the Wave Builder.

Phase 1 scope: manual entry only. No marketplace API, web storefront, or OMS ingestion (AC 2). Post-creation edit/cancel, on-hold flows, and the wider Admin governance screens (Users & Roles, Zones & Devices, Carriers, Cartonization Rules, Notification Templates, Integration Health, Audit Trail) are **out of scope** (Phase 2). Carrier and Book Catalog master data are seeded by the implementation team before go-live.

### Conventions

- Base path: `/api/v1`
- Content type: `application/json; charset=utf-8`
- Auth: Bearer session token (`Authorization: Bearer <session_id>`) on all endpoints. Caller must have `active_role = 'admin'`; otherwise `403 FORBIDDEN_ROLE` (AC 1).
- Timestamps: ISO 8601 UTC.
- Money: decimal strings (`unit_price`, `line_subtotal`, `order_total`).
- The order-creation action is written to `audit_log` with event `order_created` (AC 6, AC 9).

---

## 2. Authorization & Access Model

| Concept | Source | Notes |
|---------|--------|-------|
| Identity / session | `sessions` (Login module) | Valid Bearer token required on every endpoint. |
| Role gate | `sessions.active_role = 'admin'` | `+ Add Order` and all write endpoints are admin-only. Non-admin (or direct URL) → `403 FORBIDDEN_ROLE` (AC 1). |
| Order source lock | — | Phase 1 ingests orders only through this API; no external channel writes (AC 2). |
| Master data | `carriers`, `books` | Read-only lookups that populate the form (seeded in Phase 1). |

The entry point `web-admin-btn-add-order` is rendered only for the admin role; the API independently enforces the same check so direct calls from other roles are denied.

---

## 3. Endpoints

### 3.1 `GET /admin/carriers`

Return the seeded, active carriers for the Carrier dropdown (`web-admin-dd-order-carrier`).

**Auth:** Bearer token, role `admin`.

**200 Response**

```json
{
  "carriers": [
    { "carrier_id": "1", "carrier_code": "FLASH", "carrier_name": "Flash" },
    { "carrier_id": "2", "carrier_code": "KERRY", "carrier_name": "Kerry" },
    { "carrier_id": "3", "carrier_code": "JNT", "carrier_name": "J&T" },
    { "carrier_id": "4", "carrier_code": "THAIPOST", "carrier_name": "Thai Post" },
    { "carrier_id": "5", "carrier_code": "BEST", "carrier_name": "Best Express" },
    { "carrier_id": "6", "carrier_code": "NINJA", "carrier_name": "Ninja" }
  ]
}
```

Only carriers with `is_active = true` are returned.

**Errors:** `401 SESSION_INVALID`, `403 FORBIDDEN_ROLE`.

---

### 3.2 `GET /admin/books/{isbn13}`

Look up a single catalog title to auto-fill an order line (title + unit price) when the admin enters an ISBN-13 (`web-admin-input-order-isbn`). Backs AC 4.

**Auth:** Bearer token, role `admin`.

**Path parameter**

| Param | Type | Maps to | Notes |
|-------|------|---------|-------|
| `isbn13` | string(13) | `books.isbn13` | Checksum-valid ISBN-13. |

**200 Response**

```json
{
  "isbn13": "9780132350884",
  "title": "Clean Code",
  "unit_price": "1290.00",
  "is_active": true
}
```

**Errors**

| Status | Code | When |
|--------|------|------|
| 400 | `VALIDATION_ERROR` | Malformed / non-13-digit / bad checksum ISBN. |
| 401 | `SESSION_INVALID` | Bad session token. |
| 403 | `FORBIDDEN_ROLE` | Caller not admin (AC 1). |
| 404 | `ISBN_NOT_FOUND` | ISBN-13 absent from `books` → client shows "ISBN not found in catalog" (AC 4). |

> Optional: `GET /admin/books?isbn13_prefix=…` may back the ISBN autocomplete; it returns the same shape as a list. Not required for AC coverage.

---

### 3.3 `POST /admin/orders`

Create a manual order. Validates the full form, persists the order and its lines, and surfaces it to the Supervisor Orders Inbox in `released` status. Backs the **Create Order** action (`web-admin-btn-create-order`), AC 3, AC 6, AC 9.

**Auth:** Bearer token, role `admin`.

**Request body**

| Field | Type | Required | Maps to | Notes |
|-------|------|----------|---------|-------|
| `customer.customer_name` | string | Yes | `customers.customer_name` | `web-admin-input-cust-name`. |
| `customer.phone` | string | Yes | `customers.phone` | `web-admin-input-cust-phone`. |
| `customer.email` | string | No | `customers.email` | `web-admin-input-cust-email`. |
| `shipping_address` | string | Yes | `orders.shipping_address` | Full address incl. postcode (`web-admin-input-ship-address`). |
| `carrier_id` | integer | Yes | `orders.carrier_id` | From `GET /admin/carriers` (`web-admin-dd-order-carrier`). |
| `payment_method` | enum | Yes | `orders.payment_method` | `credit_card` \| `bank_transfer` \| `cod` (`web-admin-dd-payment-method`). |
| `payment_status` | enum | Yes | `orders.payment_status` | `paid` \| `cod` (`web-admin-dd-payment-status`). |
| `lines[]` | array | Yes | `order_lines` | ≥ 1 line required (AC 3). |
| `lines[].isbn13` | string(13) | Yes | `order_lines.isbn13` | Must exist in `books` (AC 4). |
| `lines[].qty` | integer | Yes | `order_lines.qty` | Must be ≥ 1 (AC 3). |

```json
{
  "customer": {
    "customer_name": "Somchai Prasert",
    "phone": "0812345678",
    "email": "somchai@example.com"
  },
  "shipping_address": "199/22 Sukhumvit Rd, Khlong Toei, Bangkok 10110",
  "carrier_id": 1,
  "payment_method": "cod",
  "payment_status": "cod",
  "lines": [
    { "isbn13": "9780132350884", "qty": 2 },
    { "isbn13": "9780201616224", "qty": 1 }
  ]
}
```

**Behaviour**

1. Enforce admin role; else `403 FORBIDDEN_ROLE` (AC 1).
2. Validate required fields: customer name, phone, shipping address, carrier, payment method, payment status, and ≥ 1 line with valid ISBN-13 and qty ≥ 1. On failure → `422 VALIDATION_ERROR` listing each failing field for inline display (AC 3).
3. Validate `carrier_id` exists and `is_active`; else field error on `carrier_id`.
4. For each line, look up `books` by `isbn13`. If any not found → `422 VALIDATION_ERROR` with field `lines[i].isbn13` and message "ISBN not found in catalog" (AC 4). Server authoritatively sets `title` and `unit_price` from the catalog (client-supplied values are ignored).
5. Compute `line_subtotal = unit_price × qty`, `order_total = Σ line_subtotal`, `line_count = lines.length`.
6. Upsert `customers`, insert `orders` with `sales_channel = 'manual'`, `status = 'released'`, `released_at = now()`, `created_by = <admin user_id>`; insert `order_lines` with `line_number` sequence and `status = 'open'`.
7. Write `audit_log` event `order_created` (actor = admin user, entity = order) with payload (AC 6, AC 9).
8. Return the created order; it is immediately eligible for the next Wave Builder run and appears in the Supervisor inbox sorted by `released_at` desc (AC 6).

**201 Response**

```json
{
  "order_id": "50012",
  "order_number": "SO-50012",
  "status": "released",
  "sales_channel": "manual",
  "customer": {
    "customer_id": "3320",
    "customer_name": "Somchai Prasert",
    "phone": "0812345678",
    "email": "somchai@example.com"
  },
  "shipping_address": "199/22 Sukhumvit Rd, Khlong Toei, Bangkok 10110",
  "carrier_id": "1",
  "payment_method": "cod",
  "payment_status": "cod",
  "line_count": 2,
  "order_total": "3870.00",
  "lines": [
    {
      "order_line_id": "90021",
      "line_number": 1,
      "isbn13": "9780132350884",
      "title": "Clean Code",
      "unit_price": "1290.00",
      "qty": 2,
      "line_subtotal": "2580.00",
      "status": "open"
    },
    {
      "order_line_id": "90022",
      "line_number": 2,
      "isbn13": "9780201616224",
      "title": "The Pragmatic Programmer",
      "unit_price": "1290.00",
      "qty": 1,
      "line_subtotal": "1290.00",
      "status": "open"
    }
  ],
  "released_at": "2026-06-10T11:05:00Z",
  "created_by": "1024",
  "created_at": "2026-06-10T11:05:00Z"
}
```

**Errors**

| Status | Code | When |
|--------|------|------|
| 401 | `SESSION_INVALID` | Missing/expired/invalidated token. |
| 403 | `FORBIDDEN_ROLE` | Caller not admin; direct URL access by other roles (AC 1). |
| 422 | `VALIDATION_ERROR` | Missing required field, qty < 1, no lines, or inactive carrier (AC 3). |
| 422 | `ISBN_NOT_FOUND` | A line's ISBN-13 not in `books` (AC 4); `field = lines[i].isbn13`. |

> **Order total (AC 8):** the running total shown as lines/qty change is computed client-side from `GET /admin/books/{isbn13}` unit prices; `POST /admin/orders` returns the authoritative `order_total` on save. No separate server endpoint is required, but `unit_price` lookups are the contract that keeps the two in sync.

---

### 3.4 `GET /admin/orders`

List orders for the Orders inbox with optional **search by customer name** and a **created-date range** (start / end). Backs the Orders list screen (`web-admin-list-orders`) and its search/filter bar.

**Auth:** Bearer token, role `admin`.

**Query parameters**

| Param | Type | Required | Maps to | Notes |
|-------|------|----------|---------|-------|
| `q` | string | No | `customers.customer_name` | Case-insensitive partial match on customer name. Trimmed; empty/whitespace ignored. |
| `created_from` | string (date) | No | `orders.created_at` | Start created date, **inclusive**. `YYYY-MM-DD` (interpreted as `00:00:00` UTC) or ISO 8601 datetime. |
| `created_to` | string (date) | No | `orders.created_at` | End created date, **inclusive**. `YYYY-MM-DD` (interpreted as end-of-day `23:59:59.999` UTC) or ISO 8601 datetime. |
| `status` | enum | No | `orders.status` | Optional filter, e.g. `released`. |
| `page` | integer | No | — | 1-based page number. Default `1`. |
| `limit` | integer | No | — | Page size. Default `20`, max `100`. |

All filters are combined with AND. When both date bounds are supplied they must satisfy `created_from <= created_to`; otherwise `422 VALIDATION_ERROR`. Results are sorted by `created_at` descending.

**Example**

```
GET /api/v1/admin/orders?q=somchai&created_from=2026-05-01&created_to=2026-05-17&page=1&limit=20
```

**200 Response**

```json
{
  "data": [
    {
      "order_id": "50012",
      "order_number": "SO-50012",
      "customer_name": "Somchai Prasert",
      "carrier_name": "Flash",
      "status": "released",
      "line_count": 2,
      "order_total": "3870.00",
      "created_at": "2026-05-17T11:05:00Z"
    }
  ],
  "page": 1,
  "limit": 20,
  "total": 1
}
```

**Errors**

| Status | Code | When |
|--------|------|------|
| 401 | `SESSION_INVALID` | Missing/expired/invalidated token. |
| 403 | `FORBIDDEN_ROLE` | Caller not admin (AC 1). |
| 422 | `VALIDATION_ERROR` | Malformed date, or `created_from > created_to`. |

---

### 3.5 Cancel (Add Order) — client-only

The **Cancel** button (`web-admin-btn-cancel-order`) discards the in-progress form and returns to the Orders Inbox **without** persisting anything (AC 7). Because nothing is saved until `POST /admin/orders`, Cancel is a pure client navigation action — there is no API call and no audit row.

> **Orders list search (Section 3.4):** the Orders inbox supports searching by customer name (`q`) and filtering by a created-date range (`created_from` / `created_to`, both inclusive). All filters combine with AND and results are sorted by `created_at` descending.

---

## 4. Standard Error Envelope

All errors share one shape. For validation failures, `errors[]` carries one entry per failing field so the client can render inline messages.

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "One or more fields are invalid.",
    "errors": [
      { "field": "customer.phone", "message": "Phone is required." },
      { "field": "lines[1].isbn13", "message": "ISBN not found in catalog." },
      { "field": "lines[2].qty", "message": "Quantity must be at least 1." }
    ]
  }
}
```

| Code | HTTP | Meaning |
|------|------|---------|
| `VALIDATION_ERROR` | 422 | Required field missing/malformed, qty < 1, or no order lines (AC 3). |
| `ISBN_NOT_FOUND` | 404 / 422 | ISBN-13 absent from `books`; 404 on lookup, 422 (per-field) on create (AC 4). |
| `SESSION_INVALID` | 401 | Token missing, expired, or invalidated. |
| `FORBIDDEN_ROLE` | 403 | Caller is not the `admin` role (AC 1). |

---

## 5. Acceptance Criteria → Endpoint Coverage

| AC | Requirement | Covered by |
|----|-------------|-----------|
| 1 | `+ Add Order` admin-only; others hidden, direct URL → 403 | Role gate on all `/admin/*` endpoints (`403 FORBIDDEN_ROLE`) |
| 2 | No external channel ingestion; manual entry is the only write path | Only `POST /admin/orders` writes orders; `sales_channel` forced to `manual` |
| 3 | Require customer name, phone, address, carrier, payment method/status, ≥1 line (ISBN + qty ≥ 1); block + inline errors | `POST /admin/orders` validation (`422 VALIDATION_ERROR`) |
| 4 | Auto-fill title/price from catalog; unknown ISBN blocked with message | `GET /admin/books/{isbn13}` + server-side catalog lookup (`ISBN_NOT_FOUND`) |
| 5 | `+ Add Line` appends an empty row | Client-side form behaviour; each row maps to a `lines[]` entry on submit |
| 6 | Create Order → persist `released`, audit `order_created`, surface to inbox, Wave-eligible | `POST /admin/orders` (status `released`, `released_at`, audit) |
| 7 | Cancel discards without persisting, returns to inbox | Client-only; no API call (Section 3.4) |
| 8 | Running order total as lines/qty change | Computed from `GET /admin/books` unit prices; authoritative `order_total` in create response |
| 9 | Log creation with user, timestamp, entity, payload | `audit_log` event `order_created` (Section 7) |

---

## 6. Field & UI Element Mapping

| UI element (user story) | API field / behaviour |
|-------------------------|-----------------------|
| `web-admin-btn-add-order` | Opens form; admin-only (enforced by role gate) |
| `web-admin-input-cust-name` | `POST /admin/orders` → `customer.customer_name` |
| `web-admin-input-cust-phone` | `POST /admin/orders` → `customer.phone` |
| `web-admin-input-cust-email` | `POST /admin/orders` → `customer.email` (optional) |
| `web-admin-input-ship-address` | `POST /admin/orders` → `shipping_address` |
| `web-admin-dd-order-carrier` | `GET /admin/carriers` → `carrier_id` |
| `web-admin-dd-payment-method` | `POST /admin/orders` → `payment_method` |
| `web-admin-dd-payment-status` | `POST /admin/orders` → `payment_status` |
| `web-admin-input-order-isbn` | `GET /admin/books/{isbn13}` → auto-fill title/price |
| `web-admin-input-order-qty` | `POST /admin/orders` → `lines[].qty` |
| `web-admin-btn-add-line` | Client appends a `lines[]` row (AC 5) |
| `web-admin-btn-create-order` | Triggers `POST /admin/orders` |
| `web-admin-btn-cancel-order` | Client discards form; no API call (AC 7) |

---

## 7. Audit Events

| Endpoint | `audit_log.event_type` | `entity_type` / `entity_id` | Payload |
|----------|------------------------|------------------------------|---------|
| `POST /admin/orders` (success) | `order_created` | `order` / `order_id` | `payload_after` = created order snapshot (customer, carrier, payment, lines, total) |

Each record stores `actor_user_id` (= admin), `actor_role = 'admin'`, `device_id` (if bound), and `created_at` (AC 9).

---

## 8. Data Model Touchpoints

| Entity | Written by | Notes |
|--------|-----------|-------|
| `customers` | `POST /admin/orders` | Upserted from the Customer & Shipping column. |
| `orders` | `POST /admin/orders` | `sales_channel='manual'`, `status='released'`, `released_at=now()`, `created_by=admin`. |
| `order_lines` | `POST /admin/orders` | One per `lines[]`; `status='open'`; priced from `books`. |
| `books` | read-only | Auto-fill title/unit_price; ISBN existence check. |
| `carriers` | read-only | Dropdown source (active only). |
| `audit_log` | `POST /admin/orders` | `order_created` event. |

Relationships: `orders` 1—N `order_lines`; `orders` N—1 `customers`; `orders` N—1 `carriers`; `order_lines` N—1 `books`. Released orders flow into `waves` (Supervisor) downstream.

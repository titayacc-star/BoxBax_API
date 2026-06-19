# Data Dictionary — Admin Module

**Project:** Bookstore Warehouse — Phase 1
**Module:** Admin — Manual Order Entry (Phase 1 order source) + shared master data
**Source:** Phase 1 — Supervisor Console (Method 2, AC 19–23)
**Last updated:** 2026-06-08

## Scope

The Admin Manual Order Entry form is the only writable order-creation path in Phase 1 (no marketplace / storefront / OMS ingestion, AC 20). This module owns the order, order_line, customer, payment, carrier, and book-catalogue entities that feed the Supervisor inbox and the whole pick-pack-dispatch flow.

> Access to `+ Add Order` is restricted to role = `admin`; direct URL access by other roles returns HTTP 403 (AC 19). Role/user data is in the Login dictionary.

---

## Entity: `orders`

A customer order created via Admin Manual Order Entry; enters in `released` status (AC 23).

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| order_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| order_number | VARCHAR(40) | UQ | Yes | — | Human-readable order number (e.g. SO-12345). |
| customer_id | BIGINT | FK → customers.customer_id | Yes | — | Customer placing the order. |
| sales_channel | ENUM('website','shopee','lazada','manual') | — | Yes | 'manual' | Channel badge shown to packer; Phase 1 orders are `manual`. |
| carrier_id | BIGINT | FK → carriers.carrier_id | Yes | — | Selected carrier. |
| payment_method | ENUM('credit_card','bank_transfer','cod') | — | Yes | — | Payment method. |
| payment_status | ENUM('paid','cod') | — | Yes | — | Payment status. |
| status | ENUM('released','picking','packed','shipped','repack_pending') | — | Yes | 'released' | Order lifecycle. |
| line_count | INT | — | Yes | 0 | Number of order lines. |
| order_total | DECIMAL(12,2) | — | Yes | 0 | Running order total. |
| shipping_address | VARCHAR(255) | — | Yes | — | Full shipping address incl. postcode. |
| released_at | TIMESTAMP | — | Yes | now() | Time the order entered `released` (inbox sort key). |
| created_by | BIGINT | FK → users.user_id | Yes | — | Admin who created the order. |
| created_at | TIMESTAMP | — | Yes | now() | Record creation timestamp. |
| updated_at | TIMESTAMP | — | Yes | now() | Last update timestamp. |

---

## Entity: `order_lines`

One book line within an order (ISBN-13 + qty), priced from the Book Catalog (AC 21–22).

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| order_line_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| order_id | BIGINT | FK → orders.order_id | Yes | — | Parent order. |
| line_number | INT | — | Yes | — | Sequence of the line in the order. |
| isbn13 | CHAR(13) | FK → books.isbn13 | Yes | — | ISBN-13 of the book; must exist in catalog. |
| title | VARCHAR(255) | — | Yes | — | Auto-filled title from Book Catalog. |
| unit_price | DECIMAL(10,2) | — | Yes | — | Auto-filled unit price from Book Catalog. |
| qty | INT | — | Yes | — | Quantity ordered; must be ≥ 1. |
| line_subtotal | DECIMAL(12,2) | — | Yes | — | unit_price × qty. |
| status | ENUM('open','picked','short_picked','substituted','cancelled') | — | Yes | 'open' | Fulfilment state of the line. |

---

## Entity: `customers`

Customer captured on the Add Order form (Customer & Shipping column).

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| customer_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| customer_name | VARCHAR(150) | — | Yes | — | Full name of the customer. |
| phone | VARCHAR(30) | — | Yes | — | Mobile number for delivery notifications. |
| email | VARCHAR(150) | — | No | — | Email for order confirmation. |
| created_at | TIMESTAMP | — | Yes | now() | Record creation timestamp. |

> A `customer_addresses` table may be normalised out later; in Phase 1 the shipping address is stored on `orders.shipping_address`.

---

## Entity: `books` (Book Catalog)

Master book catalogue. Read-only master data in Phase 1; the authoritative source for title, price, and weight used across all modules.

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| isbn13 | CHAR(13) | PK | Yes | — | ISBN-13 (primary identifier); checksum-valid. |
| title | VARCHAR(255) | — | Yes | — | Book title. |
| author | VARCHAR(200) | — | No | — | Author name. |
| publisher | VARCHAR(150) | — | No | — | Publisher. |
| unit_price | DECIMAL(10,2) | — | Yes | — | Catalog unit price (auto-fills order line). |
| weight_g | INT | — | Yes | — | Book weight in grams (used for weigh variance, Packer AC 23). |
| cover_image_url | VARCHAR(255) | — | No | — | Cover thumbnail shown in pick/pack lists. |
| is_active | BOOLEAN | — | Yes | true | Whether the title is orderable. |

---

## Entity: `carriers`

Carrier master data, seeded in Phase 1 (AC 21; dropdown on Add Order).

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| carrier_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| carrier_code | VARCHAR(40) | UQ | Yes | — | Carrier code. |
| carrier_name | VARCHAR(80) | — | Yes | — | Display name (Flash / Kerry / J&T / Thai Post / Best Express / Ninja). |
| cutoff_time | TIME | — | No | — | Daily carrier cut-off time. |
| is_active | BOOLEAN | — | Yes | true | Whether selectable. |

---

## Entity: `substitution_rules`

Rules that determine whether a title may be substituted (referenced by Picker substitute flow). Master data; admin-maintained.

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| substitution_rule_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| isbn13 | CHAR(13) | FK → books.isbn13 | Yes | — | Title the rule applies to. |
| substitute_isbn13 | CHAR(13) | FK → books.isbn13 | Yes | — | Allowed substitute title. |
| is_allowed | BOOLEAN | — | Yes | true | Whether substitution is permitted. |
| created_at | TIMESTAMP | — | Yes | now() | Record creation timestamp. |

---

## Enumerations

| Enum | Allowed Values |
|------|----------------|
| order.status | released, picking, packed, shipped, repack_pending |
| order.sales_channel | website, shopee, lazada, manual |
| order.payment_method | credit_card, bank_transfer, cod |
| order.payment_status | paid, cod |
| order_line.status | open, picked, short_picked, substituted, cancelled |

## Validation Rules (Add Order form)

- Required on Create Order: customer name, phone, shipping address, carrier, payment method, payment status, and ≥ 1 order line with valid ISBN-13 and qty ≥ 1 (AC 21).
- ISBN-13 not found in `books` → block the line, show "ISBN not found in catalog" (AC 22).
- On Create Order: persist with status = `released`, write `order_created` audit row with actor = admin (AC 23).

## Relationships

- `orders` 1—N `order_lines`; N—1 `customers`; N—1 `carriers`.
- `order_lines` N—1 `books` (auto-fill title/price); consumed by `tour_stops`, `pack_lines`.
- `books` 1—N `substitution_rules` (self-referencing via substitute_isbn13).
- `orders` flow into `waves` (Supervisor) and `shipments` (Packer).

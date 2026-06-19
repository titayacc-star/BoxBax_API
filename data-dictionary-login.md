# Data Dictionary — Login Module

**Project:** Bookstore Warehouse — Phase 1
**Module:** Login / Authentication / Role Selection
**Source:** Phase 1 — Warehouse Execution; Phase 1 — Supervisor Console
**Last updated:** 2026-06-08

## Scope

Covers authentication via Active Directory (AD), device/station registration (seeded by the implementation team in Phase 1), session management, the role model, and the shared Role Selection screen that routes a user into Picker / Packer / Supervisor / Admin surfaces.

> Phase 1 note: The full Admin Portal that manages user, role, and device registration is Phase 2. In Phase 1 these records are seeded by the implementation team. The tables below represent the underlying data model that login depends on.

---

## Entity: `users`

Application user authenticated against Active Directory. Holds the link between the AD identity and the warehouse roles a person can assume.

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| user_id | BIGINT / UUID | PK | Yes | auto | Surrogate primary key for the user. |
| ad_username | VARCHAR(100) | UQ | Yes | — | Active Directory account name used to authenticate. |
| ad_object_guid | VARCHAR(64) | UQ | No | — | AD objectGUID for stable identity mapping. |
| display_name | VARCHAR(150) | — | Yes | — | Full name shown in the UI (e.g. packer initials chip). |
| email | VARCHAR(150) | — | No | — | Work email address. |
| employee_code | VARCHAR(50) | UQ | No | — | HR / staff number. |
| status | ENUM('active','disabled') | — | Yes | 'active' | Whether the account may log in. |
| created_at | TIMESTAMP | — | Yes | now() | Record creation timestamp. |
| updated_at | TIMESTAMP | — | Yes | now() | Last update timestamp. |

---

## Entity: `roles`

Catalogue of assignable roles. Phase 1 uses four: Picker, Packer, Supervisor, Admin.

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| role_id | INT | PK | Yes | auto | Surrogate primary key. |
| role_code | ENUM('picker','packer','supervisor','admin') | UQ | Yes | — | Machine code used in access checks and route guards. |
| role_name | VARCHAR(50) | — | Yes | — | Human-readable role label shown on the Role Selection card. |
| description | VARCHAR(255) | — | No | — | Description of the role's responsibilities. |
| is_active | BOOLEAN | — | Yes | true | Whether the role is selectable. |

---

## Entity: `user_roles`

Many-to-many assignment of roles to users. Drives which cards appear on the Role Selection screen.

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| user_role_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| user_id | BIGINT / UUID | FK → users.user_id | Yes | — | The user being granted the role. |
| role_id | INT | FK → roles.role_id | Yes | — | The role granted to the user. |
| assigned_at | TIMESTAMP | — | Yes | now() | When the role was assigned. |
| assigned_by | BIGINT | FK → users.user_id | No | — | Admin/implementer who assigned the role. |

> Unique constraint on (`user_id`, `role_id`). If a user has no rows here, the Role Selection screen shows an error state (AC 24, Supervisor Console).

---

## Entity: `devices`

Registered handheld (picker), mobile/compact handheld (packer pack bench), and web client station. Seeded in Phase 1.

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| device_id | BIGINT | PK | Yes | auto | Surrogate primary key (referenced by `pick_event.device_id`). |
| device_code | VARCHAR(64) | UQ | Yes | — | Asset / registration code of the device. |
| device_type | ENUM('handheld','mobile','pack_station','web') | — | Yes | — | Hardware class. Picker = handheld; Packer = mobile/compact handheld. |
| station_id | BIGINT | FK → stations.station_id | No | — | Pack station this device is bound to (packer devices). |
| is_registered | BOOLEAN | — | Yes | true | Whether the device is allowed to authenticate. |
| status | ENUM('active','retired') | — | Yes | 'active' | Lifecycle status. |
| last_seen_at | TIMESTAMP | — | No | — | Last time the device contacted the server. |

---

## Entity: `stations`

Physical pack station / bench (printer + scale) a packer device binds to.

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| station_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| station_code | VARCHAR(64) | UQ | Yes | — | Pack bench identifier. |
| zone_id | BIGINT | FK → zones.zone_id | No | — | Warehouse zone the station belongs to. |
| printer_id | VARCHAR(64) | — | No | — | Assigned Zebra ZPL printer identifier. |
| scale_id | VARCHAR(64) | — | No | — | Assigned pack scale identifier. |
| is_online | BOOLEAN | — | Yes | true | Whether printer/scale are reachable (precondition 5). |

---

## Entity: `sessions`

Authenticated session created on login; invalidated on Sign Out (AC 29, Warehouse Execution; AC 17, Supervisor Console).

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| session_id | UUID | PK | Yes | auto | Session token / surrogate key. |
| user_id | BIGINT / UUID | FK → users.user_id | Yes | — | Authenticated user. |
| device_id | BIGINT | FK → devices.device_id | No | — | Device the session is bound to. |
| active_role | ENUM('picker','packer','supervisor','admin') | — | No | — | Role chosen on the Role Selection screen for this session. |
| vpn_verified | BOOLEAN | — | Yes | false | Whether the user connected via VPN / warehouse Wi-Fi (precondition 1). |
| issued_at | TIMESTAMP | — | Yes | now() | Login time. |
| expires_at | TIMESTAMP | — | No | — | Session expiry. |
| invalidated_at | TIMESTAMP | — | No | — | Set when the user signs out or session is revoked. |
| status | ENUM('active','expired','invalidated') | — | Yes | 'active' | Current session state. |

---

## Entity: `audit_log` (shared)

Global audit trail written by all modules. Listed here because login/session and every state change reference it (AC 28, Warehouse Execution; AC 18, Supervisor Console).

| Field | Data Type | Key | Required | Default | Description |
|-------|-----------|-----|----------|---------|-------------|
| audit_id | BIGINT | PK | Yes | auto | Surrogate primary key. |
| actor_user_id | BIGINT / UUID | FK → users.user_id | Yes | — | User who performed the action. |
| actor_role | ENUM(role_code) | — | No | — | Role active when the action occurred. |
| event_type | VARCHAR(80) | — | Yes | — | e.g. `login`, `logout`, `order_created`, `approve_wave`, `short_pick_raised`. |
| entity_type | VARCHAR(80) | — | No | — | Entity affected (order, wave, tote, etc.). |
| entity_id | VARCHAR(64) | — | No | — | Identifier of the affected entity. |
| payload_before | JSON | — | No | — | State before the change. |
| payload_after | JSON | — | No | — | State after the change. |
| device_id | BIGINT | FK → devices.device_id | No | — | Device used. |
| created_at | TIMESTAMP | — | Yes | now() | When the event was logged. |

---

## Enumerations

| Enum | Allowed Values | Used By |
|------|----------------|---------|
| role_code | picker, packer, supervisor, admin | roles, user_roles, sessions.active_role |
| user.status | active, disabled | users |
| device_type | handheld, mobile, pack_station, web | devices |
| session.status | active, expired, invalidated | sessions |

## Relationships

- `users` 1—N `user_roles` N—1 `roles` (a user may hold several roles).
- `users` 1—N `sessions`; a session optionally binds to one `devices` row.
- `devices` N—1 `stations` (packer devices bound to a bench).
- All tables reference `audit_log` for login/logout and state-change events.

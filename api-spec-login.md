# API Specification — Login Module

**Project:** Bookstore Warehouse — Phase 1
**Module:** Login / Authentication / Role Selection
**Sources:** `phase-1-login.md` (user story), `data-dictionary-login.md` (data model)
**Last updated:** 2026-06-10

---

## 1. Overview

This spec defines the REST API powering the Phase 1 Login & Role Selection feature. It authenticates every warehouse user (Picker, Packer, Supervisor, Admin) against Active Directory over VPN, returns the roles assigned to the account, lets the user select a role surface, and manages the session lifecycle (issue, refresh role, sign out).

Phase 1 scope: AD authentication only. Self-service password reset, non-AD SSO providers, and device self-registration are **out of scope** (Phase 2). User, role, and device records are seeded by the implementation team.

### Conventions

- Base path: `/api/v1`
- Content type: `application/json; charset=utf-8`
- Auth: Bearer session token (`Authorization: Bearer <session_id>`) on all endpoints except `POST /auth/login`.
- Timestamps: ISO 8601 UTC.
- All state-changing events (`login`, `logout`, role selection) are written to `audit_log`.

---

## 2. Authentication & Session Model

| Concept | Source entity | Notes |
|---------|---------------|-------|
| Identity | `users` (`ad_username`, `status`) | Account must be `status = 'active'`. |
| Roles | `user_roles` → `roles` | Drives which role cards appear. No rows ⇒ no-role error state. |
| Session | `sessions` | Created on login; `active_role` set on role selection; `status` flips to `invalidated` on sign out. |
| VPN gate | `sessions.vpn_verified` | Login blocked when VPN not detected (AC 8). |
| Device | `devices` (`is_registered`, `status`) | Optional binding; only registered+active devices may authenticate. |

A session token is returned at login **before** a role is chosen. The token is valid for role-listing and role-selection calls; downstream app surfaces require `active_role` to be set.

---

## 3. Endpoints

### 3.1 `POST /auth/login`

Authenticate AD credentials, enforce the VPN gate, and issue a session.

**Auth:** none.

**Request body**

| Field | Type | Required | Maps to | Notes |
|-------|------|----------|---------|-------|
| `username` | string | Yes | `users.ad_username` | AD account name (`web-login-input-username`). |
| `password` | string | Yes | — (AD bind) | AD password, never stored (`web-login-input-password`). |
| `device_code` | string | No | `devices.device_code` | Registered station/handheld code, if the client supplies one. |

```json
{ "username": "jdoe", "password": "••••••", "device_code": "HH-014" }
```

**Behaviour**

1. If VPN not verified (header/network signal absent) → `403 VPN_REQUIRED` (AC 8). No credential check performed.
2. Bind `username`/`password` against AD. On failure → `401 INVALID_CREDENTIALS` (AC 1).
3. Load `users` by `ad_username`. If missing or `status = 'disabled'` → `401 INVALID_CREDENTIALS` (no account enumeration).
4. If `device_code` supplied but not `is_registered`/`active` → `403 DEVICE_NOT_REGISTERED`.
5. Create `sessions` row (`status = 'active'`, `vpn_verified = true`, `issued_at`, `expires_at`, optional `device_id`).
6. Load assigned roles from `user_roles` join `roles` (`is_active = true`).
7. Write `audit_log` event `login`.

**200 Response**

```json
{
  "session_id": "f47ac10b-58cc-4372-a567-0e02b2c3d479",
  "expires_at": "2026-06-10T18:30:00Z",
  "user": {
    "user_id": "1024",
    "display_name": "Jane Doe",
    "ad_username": "jdoe"
  },
  "roles": [
    { "role_code": "picker", "role_name": "Picker" },
    { "role_code": "supervisor", "role_name": "Supervisor" }
  ],
  "active_role": null
}
```

`roles` contains only the roles assigned to the user — the client renders exactly these cards (AC 3). An empty `roles` array drives the no-role error state (AC 5).

**Errors**

| Status | Code | When |
|--------|------|------|
| 400 | `VALIDATION_ERROR` | Missing username/password. |
| 401 | `INVALID_CREDENTIALS` | Bad AD bind, unknown or disabled account (AC 1). |
| 403 | `VPN_REQUIRED` | VPN not detected (AC 8). |
| 403 | `DEVICE_NOT_REGISTERED` | Supplied device not registered/active. |

---

### 3.2 `GET /auth/roles`

Return the role cards for the current session. Backs the Role Selection screen if the client refetches rather than reusing the login payload.

**Auth:** Bearer session token.

**200 Response**

```json
{
  "roles": [
    { "role_code": "picker", "role_name": "Picker", "description": "Pick items on the handheld." },
    { "role_code": "supervisor", "role_name": "Supervisor", "description": "Monitor waves and approvals." }
  ],
  "active_role": null
}
```

When `roles` is empty, the client shows the no-role error state (`web-role-select-error`); the API does not route anywhere (AC 5).

**Errors:** `401 SESSION_INVALID` (missing/expired/invalidated token).

---

### 3.3 `POST /auth/select-role`

Record the chosen role on the session and return the destination surface (AC 4).

**Auth:** Bearer session token.

**Request body**

| Field | Type | Required | Maps to | Notes |
|-------|------|----------|---------|-------|
| `role_code` | enum | Yes | `sessions.active_role` | One of `picker`, `packer`, `supervisor`, `admin`. |

```json
{ "role_code": "picker" }
```

**Behaviour**

1. Validate `role_code` is one of the user's assigned roles. If not → `403 ROLE_NOT_ASSIGNED`.
2. Set `sessions.active_role = role_code`.
3. Write `audit_log` event `role_selected`.
4. Return the target surface for the client router.

**200 Response**

```json
{
  "active_role": "picker",
  "redirect": {
    "surface": "picker_handheld_home",
    "path": "/picker/home"
  }
}
```

Surface map: `picker → picker_handheld_home`, `packer → packer_mobile_home`, `supervisor → supervisor_console_dashboard`, `admin → admin_console`.

**Errors**

| Status | Code | When |
|--------|------|------|
| 400 | `VALIDATION_ERROR` | `role_code` missing or not a valid enum. |
| 401 | `SESSION_INVALID` | Bad session token. |
| 403 | `ROLE_NOT_ASSIGNED` | Role not in the user's `user_roles`. |

---

### 3.4 `POST /auth/switch-role` *(Back to Roles)*

Clear the active role so the user returns to the Role Selection screen without signing out (AC 6). Reachable from the Picker and Packer surfaces.

**Auth:** Bearer session token.

**Behaviour**

1. Set `sessions.active_role = null` (session stays `active`).
2. Return the available roles for re-rendering the selection screen.

**200 Response**

```json
{
  "active_role": null,
  "roles": [
    { "role_code": "picker", "role_name": "Picker" },
    { "role_code": "packer", "role_name": "Packer" }
  ]
}
```

**Errors:** `401 SESSION_INVALID`.

---

### 3.5 `POST /auth/logout`

Invalidate the session and direct the client back to Login (AC 7).

**Auth:** Bearer session token.

**Behaviour**

1. Set `sessions.status = 'invalidated'`, `invalidated_at = now()`.
2. Write `audit_log` event `logout`.

**200 Response**

```json
{ "redirect": { "surface": "login", "path": "/login" } }
```

**Errors:** `401 SESSION_INVALID` (already invalid/expired — treat as idempotent success on the client).

---

### 3.6 `GET /auth/session` *(optional helper)*

Return the current session state for app-surface route guards (verifies token, exposes `active_role`).

**Auth:** Bearer session token.

**200 Response**

```json
{
  "session_id": "f47ac10b-58cc-4372-a567-0e02b2c3d479",
  "user": { "user_id": "1024", "display_name": "Jane Doe" },
  "active_role": "picker",
  "vpn_verified": true,
  "status": "active",
  "expires_at": "2026-06-10T18:30:00Z"
}
```

**Errors:** `401 SESSION_INVALID`.

---

## 4. Standard Error Envelope

All errors share one shape; `web-login-banner-error` and `web-role-select-error` render `message`.

```json
{
  "error": {
    "code": "INVALID_CREDENTIALS",
    "message": "Username or password is incorrect.",
    "field": "password"
  }
}
```

| Code | HTTP | Meaning |
|------|------|---------|
| `VALIDATION_ERROR` | 400 | Required field missing or malformed. |
| `INVALID_CREDENTIALS` | 401 | AD bind failed, or account unknown/disabled. |
| `SESSION_INVALID` | 401 | Token missing, expired, or invalidated. |
| `VPN_REQUIRED` | 403 | Active VPN connection not detected. |
| `DEVICE_NOT_REGISTERED` | 403 | Device not registered or retired. |
| `ROLE_NOT_ASSIGNED` | 403 | Selected role not assigned to the user. |

---

## 5. Acceptance Criteria → Endpoint Coverage

| AC | Requirement | Covered by |
|----|-------------|-----------|
| 1 | Authenticate by AD; block + inline error on invalid credentials | `POST /auth/login` (401 `INVALID_CREDENTIALS`) |
| 2 | Show Role Selection as shared entry after login | `POST /auth/login` returns `roles`, `active_role: null`; `GET /auth/roles` |
| 3 | Render only assigned role cards | `roles` array filtered by `user_roles` |
| 4 | Tap role → route to the corresponding surface | `POST /auth/select-role` → `redirect.surface` |
| 5 | No role assigned → error state, no routing | Empty `roles`; `select-role` returns `403 ROLE_NOT_ASSIGNED` |
| 6 | Back to Roles without signing out | `POST /auth/switch-role` |
| 7 | Sign Out invalidates session, returns to Login | `POST /auth/logout` |
| 8 | Require active VPN; block login if absent | `POST /auth/login` (403 `VPN_REQUIRED`) |

---

## 6. Field & UI Element Mapping

| UI element (user story) | API field / behaviour |
|-------------------------|-----------------------|
| `web-login-input-username` | `POST /auth/login` → `username` |
| `web-login-input-password` | `POST /auth/login` → `password` |
| `web-login-btn-signin` | Triggers `POST /auth/login` |
| `web-login-banner-error` | Error envelope `message` (401/403) |
| `web-role-select-root` | Renders from `roles` payload |
| `web-role-select-card-{picker,packer,supervisor,admin}` | One card per `roles[].role_code`; tap → `POST /auth/select-role` |
| `web-role-select-error` | Shown when `roles` is empty (AC 5) |

---

## 7. Audit Events

| Endpoint | `audit_log.event_type` | `entity_type` / `entity_id` |
|----------|------------------------|------------------------------|
| `POST /auth/login` (success) | `login` | `session` / `session_id` |
| `POST /auth/select-role` | `role_selected` | `session` / `session_id` |
| `POST /auth/switch-role` | `role_cleared` | `session` / `session_id` |
| `POST /auth/logout` | `logout` | `session` / `session_id` |

Each record stores `actor_user_id`, `actor_role` (where applicable), `device_id`, and `created_at`.

// Business logic — no HTTP knowledge (DESIGN_PATTERN.md §2).
import { randomUUID } from 'node:crypto';
import { db } from '../../../db/index';
import { env } from '../../../config/environment';
import { verifyPassword } from '../../../lib/crypto';
import { ApiError } from '../../../lib/errors';
import { writeAudit } from '../../../lib/audit';
import { SURFACE_MAP, ROLE_CODES, type RoleCode } from '../../../lib/surfaces';
import type { LoginType, SelectRoleType } from '../dto/auth.dto';

// ── Row shapes (node:sqlite returns untyped rows) ───────────────────────────

interface UserRow {
  user_id: number;
  ad_username: string;
  display_name: string;
  password_hash: string;
  status: string;
}

interface SessionRow {
  session_id: string;
  user_id: number;
  device_id: number | null;
  vpn_verified: number;
  active_role: string | null;
  issued_at: string;
  expires_at: string | null;
  status: string;
}

interface DeviceRow {
  device_id: number;
  device_code: string;
  is_registered: number;
  status: string;
}

interface RoleRow {
  role_code: string;
  role_name: string;
  description: string | null;
}

export interface AuthContext {
  session: SessionRow;
  user: UserRow;
}

// ── Helpers ─────────────────────────────────────────────────────────────────

const nowIso = (): string => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

const expiryIso = (): string =>
  new Date(Date.now() + env.SESSION_TTL_HOURS * 3600 * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z');

const q = {
  userByUsername: db.prepare('SELECT * FROM users WHERE ad_username = ?'),
  userById: db.prepare('SELECT * FROM users WHERE user_id = ?'),
  deviceByCode: db.prepare('SELECT * FROM devices WHERE device_code = ?'),
  rolesForUser: db.prepare(`
    SELECT r.role_code, r.role_name, r.description
    FROM user_roles ur
    JOIN roles r ON r.role_id = ur.role_id
    WHERE ur.user_id = ? AND r.is_active = 1
    ORDER BY r.role_id
  `),
  insertSession: db.prepare(`
    INSERT INTO sessions (session_id, user_id, device_id, vpn_verified, issued_at, expires_at, status)
    VALUES (?, ?, ?, 1, ?, ?, 'active')
  `),
  sessionById: db.prepare('SELECT * FROM sessions WHERE session_id = ?'),
  setActiveRole: db.prepare('UPDATE sessions SET active_role = ? WHERE session_id = ?'),
  invalidateSession: db.prepare(
    "UPDATE sessions SET status = 'invalidated', invalidated_at = ? WHERE session_id = ?",
  ),
};

/** Map a role list to the public card shape. */
function roleCards(rows: RoleRow[], { withDescription = false } = {}) {
  return rows.map((r) =>
    withDescription
      ? { role_code: r.role_code, role_name: r.role_name, description: r.description ?? null }
      : { role_code: r.role_code, role_name: r.role_name },
  );
}

// ── Service ─────────────────────────────────────────────────────────────────

export class AuthService {
  /** POST /auth/login — VPN gate, AD bind (mocked), device binding, session issue. */
  login(body: LoginType, vpnVerified: boolean) {
    const { username, password } = body;

    if (!username || !password) {
      throw new ApiError('VALIDATION_ERROR', {
        message: 'Username and password are required.',
        field: !username ? 'username' : 'password',
      });
    }

    // 1. VPN gate first — no credential check when VPN is absent (AC 8).
    if (!vpnVerified) throw new ApiError('VPN_REQUIRED');

    // 2/3. AD bind (mocked) + account state. No enumeration: same error for all.
    const user = q.userByUsername.get(username) as UserRow | undefined;
    if (!user || user.status === 'disabled' || !verifyPassword(password, user.password_hash)) {
      throw new ApiError('INVALID_CREDENTIALS', { field: 'password' });
    }

    // 4. Optional device binding.
    let deviceId: number | null = null;
    if (body.device_code) {
      const device = q.deviceByCode.get(body.device_code) as DeviceRow | undefined;
      if (!device || device.is_registered !== 1 || device.status !== 'active') {
        throw new ApiError('DEVICE_NOT_REGISTERED', { field: 'device_code' });
      }
      deviceId = device.device_id;
    }

    // 5. Create session.
    const sessionId = randomUUID();
    const expiresAt = expiryIso();
    q.insertSession.run(sessionId, user.user_id, deviceId, nowIso(), expiresAt);

    // 6. Assigned roles.
    const roles = q.rolesForUser.all(user.user_id) as unknown as RoleRow[];

    // 7. Audit.
    writeAudit({
      actorUserId: user.user_id,
      eventType: 'login',
      entityType: 'session',
      entityId: sessionId,
      deviceId,
    });

    return {
      session_id: sessionId,
      expires_at: expiresAt,
      user: {
        user_id: String(user.user_id),
        display_name: user.display_name,
        ad_username: user.ad_username,
      },
      roles: roleCards(roles),
      active_role: null,
    };
  }

  /**
   * Resolve and validate a Bearer token into a live session + user.
   * Throws SESSION_INVALID when missing/expired/invalidated.
   */
  resolveSession(sessionId: string | null): AuthContext {
    if (!sessionId) throw new ApiError('SESSION_INVALID');
    const session = q.sessionById.get(sessionId) as SessionRow | undefined;
    if (!session || session.status !== 'active') throw new ApiError('SESSION_INVALID');
    if (session.expires_at && session.expires_at < nowIso()) {
      throw new ApiError('SESSION_INVALID');
    }
    const user = q.userById.get(session.user_id) as UserRow | undefined;
    if (!user || user.status === 'disabled') throw new ApiError('SESSION_INVALID');
    return { session, user };
  }

  /** GET /auth/roles */
  getRoles({ session, user }: AuthContext) {
    const roles = q.rolesForUser.all(user.user_id) as unknown as RoleRow[];
    return {
      roles: roleCards(roles, { withDescription: true }),
      active_role: session.active_role ?? null,
    };
  }

  /** POST /auth/select-role */
  selectRole({ session, user }: AuthContext, body: SelectRoleType) {
    const roleCode = body.role_code;
    if (!roleCode || !ROLE_CODES.includes(roleCode as RoleCode)) {
      throw new ApiError('VALIDATION_ERROR', {
        message: 'A valid role_code is required.',
        field: 'role_code',
      });
    }

    const assigned = (q.rolesForUser.all(user.user_id) as unknown as RoleRow[]).map(
      (r) => r.role_code,
    );
    if (!assigned.includes(roleCode)) throw new ApiError('ROLE_NOT_ASSIGNED', { field: 'role_code' });

    q.setActiveRole.run(roleCode, session.session_id);
    writeAudit({
      actorUserId: user.user_id,
      actorRole: roleCode,
      eventType: 'role_selected',
      entityType: 'session',
      entityId: session.session_id,
      deviceId: session.device_id,
    });

    return { active_role: roleCode, redirect: SURFACE_MAP[roleCode] };
  }

  /** POST /auth/switch-role — Back to Roles (AC 6). */
  switchRole({ session, user }: AuthContext) {
    q.setActiveRole.run(null, session.session_id);
    writeAudit({
      actorUserId: user.user_id,
      eventType: 'role_cleared',
      entityType: 'session',
      entityId: session.session_id,
      deviceId: session.device_id,
    });
    const roles = q.rolesForUser.all(user.user_id) as unknown as RoleRow[];
    return { active_role: null, roles: roleCards(roles) };
  }

  /** POST /auth/logout (AC 7). */
  logout({ session, user }: AuthContext) {
    q.invalidateSession.run(nowIso(), session.session_id);
    writeAudit({
      actorUserId: user.user_id,
      actorRole: session.active_role ?? null,
      eventType: 'logout',
      entityType: 'session',
      entityId: session.session_id,
      deviceId: session.device_id,
    });
    return { redirect: { surface: 'login', path: '/login' } };
  }

  /** GET /auth/session — route-guard helper. */
  sessionState({ session, user }: AuthContext) {
    return {
      session_id: session.session_id,
      user: { user_id: String(user.user_id), display_name: user.display_name },
      active_role: session.active_role ?? null,
      vpn_verified: session.vpn_verified === 1,
      status: session.status,
      expires_at: session.expires_at,
    };
  }
}

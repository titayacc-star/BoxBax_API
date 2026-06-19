import { db } from '../db/index';

const stmt = db.prepare(`
  INSERT INTO audit_log
    (actor_user_id, actor_role, event_type, entity_type, entity_id, device_id, payload_before, payload_after)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
`);

export interface AuditEntry {
  actorUserId: number;
  actorRole?: string | null;
  eventType: string;
  entityType?: string | null;
  entityId?: string | null;
  deviceId?: number | null;
  /** JSON-serialisable snapshots (api-spec-admin.md §7). Stored as TEXT. */
  payloadBefore?: unknown;
  payloadAfter?: unknown;
}

/** Write a row to the shared audit_log (api-spec-login.md §7, api-spec-admin.md §7). */
export function writeAudit({
  actorUserId,
  actorRole = null,
  eventType,
  entityType = null,
  entityId = null,
  deviceId = null,
  payloadBefore = undefined,
  payloadAfter = undefined,
}: AuditEntry): void {
  stmt.run(
    actorUserId,
    actorRole,
    eventType,
    entityType,
    entityId,
    deviceId,
    payloadBefore === undefined ? null : JSON.stringify(payloadBefore),
    payloadAfter === undefined ? null : JSON.stringify(payloadAfter),
  );
}

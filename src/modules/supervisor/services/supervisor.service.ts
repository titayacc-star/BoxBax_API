// Business logic — no HTTP knowledge (DESIGN_PATTERN.md §2).
// Backs the Phase 1 Supervisor Console (api-spec-supervisor.md §4–§9).
import { db } from '../../../db/index';
import { ApiError, type FieldError } from '../../../lib/errors';
import { writeAudit } from '../../../lib/audit';
import type { AuthContext } from '../../auth/services/auth.service';
import { SaveRoutingDTO } from '../dto/supervisor.dto';

type SaveRoutingType = typeof SaveRoutingDTO.static;

// ── Helpers ─────────────────────────────────────────────────────────────────

const nowIso = (): string => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
const today = (): string => nowIso().slice(0, 10);
const pad2 = (n: number): string => String(n).padStart(2, '0');
const money = (n: number): string => n.toFixed(2);

/** Deterministic Phase 1 projections (real S-shape/ACO/TSP solvers are Phase 2). */
function projectMetrics(orderCount: number, lineCount: number) {
  const tour_count = Math.max(1, Math.ceil(orderCount / 2));
  const projected_pick_minutes = lineCount * 3 + tour_count * 4;
  const projected_walk_meters = lineCount * 18 + tour_count * 40;
  return { tour_count, projected_pick_minutes, projected_walk_meters };
}

/** Simple in-memory idempotency cache for replayed POSTs (api-spec-supervisor.md §2.5). */
const idempotencyCache = new Map<string, unknown>();

// ── Row shapes (node:sqlite returns untyped rows) ───────────────────────────

interface CarrierRow {
  carrier_id: number;
  carrier_code: string;
  carrier_name: string;
  cutoff_time: string | null;
  is_active: number;
}
interface RoutingRow {
  routing_strategy_id: number;
  strategy_type: string;
  is_active: number;
  sshape_traversal_direction: string | null;
  aco_ants: number | null;
  aco_iterations: number | null;
  aco_evaporation: number | null;
  tsp_time_budget_ms: number | null;
  updated_by: number | null;
  updated_at: string;
}
interface WaveRow {
  wave_id: number;
  wave_number: string;
  carrier_id: number | null;
  carrier_cutoff_at: string | null;
  wave_window_id: number | null;
  routing_strategy_id: number | null;
  status: string;
  order_count: number;
  line_count: number;
  tour_count: number;
  projected_pick_minutes: number | null;
  projected_walk_meters: number | null;
  progress_pct: number;
  approved_by: number | null;
  approved_at: string | null;
  created_at: string;
}

// ── Service ─────────────────────────────────────────────────────────────────

export class SupervisorService {
  /** Role gate — every supervisor endpoint requires active_role = 'supervisor'. */
  requireSupervisor({ session }: AuthContext): void {
    if (session.active_role !== 'supervisor') throw new ApiError('FORBIDDEN_ROLE');
  }

  // ── §3.4 Navigation (Phase 1 menu, AC 2/14/15) ─────────────────────────────

  navigation({ user }: AuthContext) {
    return {
      user_id: user.user_id,
      display_name: user.display_name,
      roles: ['Supervisor'],
      navigation: [
        { key: 'dashboard', label: 'Dashboard', order: 1 },
        {
          key: 'orders',
          label: 'Orders',
          order: 2,
          children: [
            { key: 'orders-inbox', label: 'Inbox', order: 1 },
            { key: 'orders-detail', label: 'Order Detail', order: 2 },
          ],
        },
        {
          key: 'waves',
          label: 'Waves',
          order: 3,
          children: [
            { key: 'waves-builder', label: 'Wave Builder', order: 1 },
            { key: 'waves-board', label: 'Wave Board', order: 2 },
            { key: 'waves-detail', label: 'Wave Detail', order: 3 },
            { key: 'waves-windows', label: 'Wave Windows', order: 4 },
            { key: 'waves-routing', label: 'Routing Strategy', order: 5 },
          ],
        },
        {
          key: 'shipping',
          label: 'Shipping',
          order: 4,
          children: [{ key: 'shipping-manifest', label: 'Daily Manifest', order: 1 }],
        },
        {
          key: 'master-data',
          label: 'Master Data',
          order: 5,
          read_only: true,
          children: [
            { key: 'md-books', label: 'Books', order: 1 },
            { key: 'md-shelves', label: 'Shelf Locations', order: 2 },
            { key: 'md-cartons', label: 'Cartons', order: 3 },
            { key: 'md-totes', label: 'Totes', order: 4 },
          ],
        },
      ],
    };
  }

  // ── §4 Dashboard KPIs (AC 1) ───────────────────────────────────────────────

  dashboardKpis(ctx: AuthContext) {
    this.requireSupervisor(ctx);
    const d = today();
    const one = (sql: string, ...args: unknown[]): number =>
      Number((db.prepare(sql).get(...(args as never[])) as { c: number }).c);

    return {
      as_of: nowIso(),
      tiles: {
        orders_today: one("SELECT COUNT(*) c FROM orders WHERE substr(released_at,1,10) = ?", d),
        waves_in_flight: one(
          "SELECT COUNT(*) c FROM waves WHERE status IN ('building','picking','packing')",
        ),
        tours_in_progress: one("SELECT COUNT(*) c FROM tours WHERE status = 'in_progress'"),
        packed_cartons: one(
          "SELECT COALESCE(SUM(carton_count),0) c FROM shipments WHERE substr(packed_at,1,10) = ?",
          d,
        ),
        ready_to_dispatch: one(
          "SELECT COUNT(*) c FROM shipments WHERE carrier_handoff_state = 'staged'",
        ),
      },
    };
  }

  // ── §5.1 Orders Inbox (AC 3) ───────────────────────────────────────────────

  listOrders(
    ctx: AuthContext,
    query: { status?: string; date_from?: string; date_to?: string; sort?: string; page?: number; page_size?: number },
  ) {
    this.requireSupervisor(ctx);
    const page = Math.max(1, Number(query.page ?? 1));
    const pageSize = Math.min(100, Math.max(1, Number(query.page_size ?? 25)));

    const where: string[] = ["o.status IN ('released','picking','packed','shipped')"];
    const params: unknown[] = [];
    if (query.status) {
      where.push('o.status = ?');
      params.push(query.status);
    }
    if (query.date_from) {
      where.push('substr(o.released_at,1,10) >= ?');
      params.push(query.date_from);
    }
    if (query.date_to) {
      where.push('substr(o.released_at,1,10) <= ?');
      params.push(query.date_to);
    }

    // Sort — default -released_at (AC 3). Whitelist columns.
    const sortRaw = query.sort ?? '-released_at';
    const desc = sortRaw.startsWith('-');
    const col = sortRaw.replace(/^-/, '');
    const sortable: Record<string, string> = {
      released_at: 'o.released_at',
      order_number: 'o.order_number',
      status: 'o.status',
    };
    const orderBy = `${sortable[col] ?? 'o.released_at'} ${desc ? 'DESC' : 'ASC'}`;

    const whereSql = where.join(' AND ');
    const total = Number(
      (db.prepare(`SELECT COUNT(*) c FROM orders o WHERE ${whereSql}`).get(...(params as never[])) as {
        c: number;
      }).c,
    );

    const rows = db
      .prepare(`
        SELECT o.order_id, o.order_number, c.customer_name, o.carrier_id, o.line_count, o.status, o.released_at,
               (SELECT w.wave_number FROM wave_orders wo
                  JOIN waves w ON w.wave_id = wo.wave_id
                 WHERE wo.order_id = o.order_id AND w.status != 'rejected'
                 ORDER BY w.wave_id DESC LIMIT 1) AS wave_number
        FROM orders o
        JOIN customers c ON c.customer_id = o.customer_id
        WHERE ${whereSql}
        ORDER BY ${orderBy}
        LIMIT ? OFFSET ?
      `)
      .all(...(params as never[]), pageSize, (page - 1) * pageSize) as Array<{
      order_id: number;
      order_number: string;
      customer_name: string;
      carrier_id: number;
      line_count: number;
      status: string;
      released_at: string;
      wave_number: string | null;
    }>;

    return {
      data: rows.map((r) => ({
        order_id: r.order_id,
        order_number: r.order_number,
        customer_name: r.customer_name,
        carrier_id: r.carrier_id,
        line_count: r.line_count,
        status: r.status,
        released_at: r.released_at,
        wave_number: r.wave_number ?? null,
      })),
      page,
      page_size: pageSize,
      total,
    };
  }

  // ── §5.2 Order Detail (AC 4) ───────────────────────────────────────────────

  getOrder(ctx: AuthContext, orderId: number) {
    this.requireSupervisor(ctx);
    const o = db
      .prepare(`
        SELECT o.*, c.customer_name, c.email AS customer_email
        FROM orders o JOIN customers c ON c.customer_id = o.customer_id
        WHERE o.order_id = ?
      `)
      .get(orderId) as
      | (Record<string, unknown> & {
          order_id: number;
          order_number: string;
          status: string;
          released_at: string;
          payment_status: string;
          shipping_address: string;
          customer_name: string;
          customer_email: string | null;
        })
      | undefined;

    if (!o || !['released', 'picking', 'packed', 'shipped'].includes(o.status)) {
      throw new ApiError('ORDER_NOT_FOUND');
    }

    const lines = db
      .prepare(
        'SELECT order_line_id, isbn13, title, qty, unit_price FROM order_lines WHERE order_id = ? ORDER BY line_number',
      )
      .all(orderId) as Array<{
      order_line_id: number;
      isbn13: string;
      title: string;
      qty: number;
      unit_price: number;
    }>;

    const wave = db
      .prepare(`
        SELECT w.wave_id, w.wave_number FROM wave_orders wo
        JOIN waves w ON w.wave_id = wo.wave_id
        WHERE wo.order_id = ? AND w.status != 'rejected'
        ORDER BY w.wave_id DESC LIMIT 1
      `)
      .get(orderId) as { wave_id: number; wave_number: string } | undefined;

    return {
      order_id: o.order_id,
      order_number: o.order_number,
      status: o.status,
      released_at: o.released_at,
      customer: { name: o.customer_name, email: o.customer_email },
      payment_status: o.payment_status,
      shipping_address: o.shipping_address,
      lines: lines.map((l) => ({
        line_id: l.order_line_id,
        isbn: l.isbn13,
        title: l.title,
        qty: l.qty,
        unit_price: Number(money(l.unit_price)),
      })),
      wave: wave ? { wave_id: wave.wave_id, wave_number: wave.wave_number } : null,
    };
  }

  // ── §6.1 Wave Builder candidates (AC 5) ────────────────────────────────────

  waveCandidates(ctx: AuthContext, query: { carrier_id?: number; wave_window_id?: number }) {
    this.requireSupervisor(ctx);

    const carrierFilter = query.carrier_id != null ? 'AND o.carrier_id = ?' : '';
    const params: unknown[] = [];
    if (query.carrier_id != null) params.push(query.carrier_id);

    // Released orders not already attached to a (non-rejected) wave.
    const carriers = db
      .prepare(`
        SELECT o.carrier_id,
               COUNT(DISTINCT o.order_id) AS order_count,
               COALESCE(SUM(o.line_count),0) AS line_count
        FROM orders o
        WHERE o.status = 'released'
          AND o.order_id NOT IN (
            SELECT wo.order_id FROM wave_orders wo JOIN waves w ON w.wave_id = wo.wave_id
            WHERE w.status != 'rejected')
          ${carrierFilter}
        GROUP BY o.carrier_id
        ORDER BY o.carrier_id
      `)
      .all(...(params as never[])) as Array<{
      carrier_id: number;
      order_count: number;
      line_count: number;
    }>;

    const groups = carriers.map((grp) => {
      const carrier = db.prepare('SELECT * FROM carriers WHERE carrier_id = ?').get(grp.carrier_id) as
        | CarrierRow
        | undefined;
      const window = db
        .prepare('SELECT wave_window_id FROM wave_windows WHERE carrier_id = ? AND is_active = 1 LIMIT 1')
        .get(grp.carrier_id) as { wave_window_id: number } | undefined;
      const cutoff = carrier?.cutoff_time ? `${today()}T${carrier.cutoff_time}:00Z` : null;
      const proj = projectMetrics(grp.order_count, grp.line_count);
      const orders = db
        .prepare(`
          SELECT o.order_id, o.order_number, o.line_count, o.released_at
          FROM orders o
          WHERE o.status = 'released' AND o.carrier_id = ?
            AND o.order_id NOT IN (
              SELECT wo.order_id FROM wave_orders wo JOIN waves w ON w.wave_id = wo.wave_id
              WHERE w.status != 'rejected')
          ORDER BY o.released_at DESC
        `)
        .all(grp.carrier_id) as Array<{
        order_id: number;
        order_number: string;
        line_count: number;
        released_at: string;
      }>;

      return {
        carrier_id: grp.carrier_id,
        carrier_name: carrier?.carrier_name ?? null,
        carrier_cutoff_at: cutoff,
        wave_window_id: window?.wave_window_id ?? null,
        projected_pick_minutes: proj.projected_pick_minutes,
        projected_walk_meters: proj.projected_walk_meters,
        projected_tour_count: proj.tour_count,
        order_count: grp.order_count,
        line_count: grp.line_count,
        candidate_orders: orders,
      };
    });

    return { groups };
  }

  // ── §6.2 Build candidate wave ──────────────────────────────────────────────

  buildWave(
    ctx: AuthContext,
    body: { carrier_id?: number; carrier_cutoff_at?: string; wave_window_id?: number; order_ids?: number[] },
  ) {
    this.requireSupervisor(ctx);
    const { user } = ctx;
    const errors: FieldError[] = [];
    if (body.carrier_id == null) errors.push({ field: 'carrier_id', message: 'Carrier is required.' });
    const orderIds = body.order_ids ?? [];
    if (orderIds.length === 0) errors.push({ field: 'order_ids', message: 'At least one order is required.' });
    if (errors.length) {
      throw new ApiError('VALIDATION_ERROR', { status: 422, message: 'One or more fields are invalid.', errors });
    }

    // Every order must still be 'released' and not already waved (else 409).
    const placeholders = orderIds.map(() => '?').join(',');
    const rows = db
      .prepare(`SELECT order_id, status, line_count FROM orders WHERE order_id IN (${placeholders})`)
      .all(...(orderIds as never[])) as Array<{ order_id: number; status: string; line_count: number }>;
    const alreadyWaved = db
      .prepare(`
        SELECT wo.order_id FROM wave_orders wo JOIN waves w ON w.wave_id = wo.wave_id
        WHERE w.status != 'rejected' AND wo.order_id IN (${placeholders})
      `)
      .all(...(orderIds as never[])) as Array<{ order_id: number }>;
    if (rows.length !== orderIds.length || rows.some((r) => r.status !== 'released') || alreadyWaved.length > 0) {
      throw new ApiError('ORDER_ALREADY_WAVED');
    }

    const carrier = db.prepare('SELECT * FROM carriers WHERE carrier_id = ?').get(body.carrier_id!) as
      | CarrierRow
      | undefined;
    if (!carrier) throw new ApiError('VALIDATION_ERROR', { status: 422, field: 'carrier_id', message: 'Carrier not found.' });

    const lineCount = rows.reduce((s, r) => s + r.line_count, 0);
    const proj = projectMetrics(rows.length, lineCount);
    const activeStrategy = this.activeStrategyRow();

    // Wave number: W-YYYY-MMDD-<CARRIER>-NN per carrier+day.
    const d = today();
    const seq =
      Number(
        (db
          .prepare(
            "SELECT COUNT(*) c FROM waves WHERE carrier_id = ? AND substr(created_at,1,10) = ?",
          )
          .get(body.carrier_id!, d) as { c: number }).c,
      ) + 1;
    const waveNumber = `W-${d.replace(/-/g, '').slice(0, 4)}-${d.slice(5).replace('-', '')}-${carrier.carrier_code}-${pad2(seq)}`;
    const ts = nowIso();

    let waveId!: number;
    db.exec('BEGIN');
    try {
      waveId = Number(
        db
          .prepare(`
            INSERT INTO waves
              (wave_number, carrier_id, carrier_cutoff_at, wave_window_id, routing_strategy_id,
               status, order_count, line_count, tour_count, projected_pick_minutes,
               projected_walk_meters, created_at)
            VALUES (?, ?, ?, ?, ?, 'building', ?, ?, 0, ?, ?, ?)
          `)
          .run(
            waveNumber,
            body.carrier_id!,
            body.carrier_cutoff_at ?? (carrier.cutoff_time ? `${d}T${carrier.cutoff_time}:00Z` : null),
            body.wave_window_id ?? null,
            activeStrategy?.routing_strategy_id ?? null,
            rows.length,
            lineCount,
            proj.projected_pick_minutes,
            proj.projected_walk_meters,
            ts,
          ).lastInsertRowid,
      );
      const insWO = db.prepare('INSERT INTO wave_orders (wave_id, order_id, added_at) VALUES (?, ?, ?)');
      for (const id of orderIds) insWO.run(waveId, id, ts);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }

    return {
      wave_id: waveId,
      wave_number: waveNumber,
      status: 'building',
      carrier_id: body.carrier_id!,
      order_count: rows.length,
      line_count: lineCount,
      tour_count: 0,
      projected_pick_minutes: proj.projected_pick_minutes,
      projected_walk_meters: proj.projected_walk_meters,
      routing_strategy_id: activeStrategy?.routing_strategy_id ?? null,
      created_at: ts,
    };
  }

  // ── §6.3 Approve Wave (AC 6) ───────────────────────────────────────────────

  approveWave(ctx: AuthContext, waveId: number, idempotencyKey?: string) {
    this.requireSupervisor(ctx);
    const cacheKey = idempotencyKey ? `approve:${waveId}:${idempotencyKey}` : null;
    if (cacheKey && idempotencyCache.has(cacheKey)) return idempotencyCache.get(cacheKey);

    const wave = db.prepare('SELECT * FROM waves WHERE wave_id = ?').get(waveId) as WaveRow | undefined;
    if (!wave) throw new ApiError('WAVE_NOT_FOUND');
    if (wave.status !== 'building') throw new ApiError('WAVE_NOT_BUILDING');

    const strategy = this.activeStrategyRow();
    const memberOrderIds = (
      db.prepare('SELECT order_id FROM wave_orders WHERE wave_id = ?').all(waveId) as Array<{
        order_id: number;
      }>
    ).map((r) => r.order_id);

    // Gather every line + its shelf location for routing.
    const stops = db
      .prepare(`
        SELECT ol.order_id, ol.isbn13, ol.qty,
               sl.shelf_location_id, sl.location_code
        FROM wave_orders wo
        JOIN order_lines ol ON ol.order_id = wo.order_id
        LEFT JOIN book_shelf bs ON bs.isbn13 = ol.isbn13
        LEFT JOIN shelf_locations sl ON sl.shelf_location_id = bs.shelf_location_id
        WHERE wo.wave_id = ?
      `)
      .all(waveId) as Array<{
      order_id: number;
      isbn13: string;
      qty: number;
      shelf_location_id: number | null;
      location_code: string | null;
    }>;

    // Active pickers to assign tours to (push tours to pickers, AC 6).
    const pickers = db
      .prepare(`
        SELECT u.user_id, u.display_name FROM users u
        JOIN user_roles ur ON ur.user_id = u.user_id
        JOIN roles r ON r.role_id = ur.role_id
        WHERE r.role_code = 'picker' AND u.status = 'active'
        ORDER BY u.user_id
      `)
      .all() as Array<{ user_id: number; display_name: string }>;

    const tourCount = Math.max(1, Math.ceil(memberOrderIds.length / 2));
    // Round-robin orders → tours.
    const orderToTour = new Map<number, number>();
    memberOrderIds.forEach((oid, i) => orderToTour.set(oid, i % tourCount));

    // Strategy influences traversal direction (S-shape right_left reverses stops).
    const reverse = strategy?.strategy_type === 's_shape' && strategy.sshape_traversal_direction === 'right_left';

    const ts = nowIso();
    db.exec('BEGIN');
    try {
      const insTour = db.prepare(
        "INSERT INTO tours (wave_id, picker_user_id, seq, status, created_at) VALUES (?, ?, ?, 'in_progress', ?)",
      );
      const insStop = db.prepare(`
        INSERT INTO tour_stops (tour_id, seq, shelf_location_id, location_code, isbn13, qty, order_id)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      const setAssigned = db.prepare('UPDATE wave_orders SET assigned_tour_id = ? WHERE wave_id = ? AND order_id = ?');

      const tourIds: number[] = [];
      for (let i = 0; i < tourCount; i++) {
        const picker = pickers.length ? pickers[i % pickers.length] : null;
        const tourId = Number(insTour.run(waveId, picker?.user_id ?? null, i + 1, ts).lastInsertRowid);
        tourIds.push(tourId);

        const tourStops = stops.filter((s) => orderToTour.get(s.order_id) === i);
        tourStops.sort((a, b) => (a.location_code ?? '').localeCompare(b.location_code ?? ''));
        if (reverse) tourStops.reverse();
        tourStops.forEach((s, idx) =>
          insStop.run(tourId, idx + 1, s.shelf_location_id, s.location_code ?? 'UNMAPPED', s.isbn13, s.qty, s.order_id),
        );
      }
      // Map each order to its tour.
      for (const oid of memberOrderIds) {
        setAssigned.run(tourIds[orderToTour.get(oid)!], waveId, oid);
      }

      // Transition member orders released → picking.
      const ph = memberOrderIds.map(() => '?').join(',');
      db.prepare(`UPDATE orders SET status = 'picking' WHERE order_id IN (${ph})`).run(...(memberOrderIds as never[]));

      // Lock the wave.
      db.prepare(`
        UPDATE waves SET status = 'picking', tour_count = ?, routing_strategy_id = ?,
          approved_by = ?, approved_at = ? WHERE wave_id = ?
      `).run(tourCount, strategy?.routing_strategy_id ?? null, ctx.user.user_id, ts, waveId);

      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }

    const result = {
      wave_id: waveId,
      wave_number: wave.wave_number,
      status: 'picking',
      tour_count: tourCount,
      routing_strategy_id: strategy?.routing_strategy_id ?? null,
      approved_by: ctx.user.user_id,
      approved_at: ts,
      orders_transitioned: memberOrderIds.length,
    };

    writeAudit({
      actorUserId: ctx.user.user_id,
      actorRole: 'supervisor',
      eventType: 'wave_approved',
      entityType: 'wave',
      entityId: String(waveId),
      deviceId: ctx.session.device_id,
      payloadBefore: { status: 'building' },
      payloadAfter: result,
    });

    if (cacheKey) idempotencyCache.set(cacheKey, result);
    return result;
  }

  // ── §6.4 Reject Wave (AC 7) ────────────────────────────────────────────────

  rejectWave(ctx: AuthContext, waveId: number) {
    this.requireSupervisor(ctx);
    const wave = db.prepare('SELECT * FROM waves WHERE wave_id = ?').get(waveId) as WaveRow | undefined;
    if (!wave) throw new ApiError('WAVE_NOT_FOUND');
    if (wave.status !== 'building') throw new ApiError('WAVE_ALREADY_APPROVED');

    const count = Number(
      (db.prepare('SELECT COUNT(*) c FROM wave_orders WHERE wave_id = ?').get(waveId) as { c: number }).c,
    );

    db.exec('BEGIN');
    try {
      // Orders return to the released queue: discard membership + proposed tours.
      db.prepare('DELETE FROM tour_stops WHERE tour_id IN (SELECT tour_id FROM tours WHERE wave_id = ?)').run(waveId);
      db.prepare('DELETE FROM tours WHERE wave_id = ?').run(waveId);
      db.prepare('DELETE FROM wave_orders WHERE wave_id = ?').run(waveId);
      db.prepare("UPDATE waves SET status = 'rejected' WHERE wave_id = ?").run(waveId);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }

    writeAudit({
      actorUserId: ctx.user.user_id,
      actorRole: 'supervisor',
      eventType: 'wave_rejected',
      entityType: 'wave',
      entityId: String(waveId),
      deviceId: ctx.session.device_id,
      payloadBefore: { status: 'building', order_count: count },
      payloadAfter: { status: 'rejected', orders_returned: count },
    });

    return { wave_id: waveId, status: 'rejected', orders_returned: count };
  }

  // ── §6.5 Wave Detail (AC 8) ────────────────────────────────────────────────

  getWave(ctx: AuthContext, waveId: number) {
    this.requireSupervisor(ctx);
    const wave = db.prepare('SELECT * FROM waves WHERE wave_id = ?').get(waveId) as WaveRow | undefined;
    if (!wave) throw new ApiError('WAVE_NOT_FOUND');

    const carrier = wave.carrier_id
      ? (db.prepare('SELECT carrier_id, carrier_name FROM carriers WHERE carrier_id = ?').get(wave.carrier_id) as
          | { carrier_id: number; carrier_name: string }
          | undefined)
      : undefined;
    const strategy = wave.routing_strategy_id
      ? (db
          .prepare('SELECT routing_strategy_id, strategy_type FROM routing_strategies WHERE routing_strategy_id = ?')
          .get(wave.routing_strategy_id) as { routing_strategy_id: number; strategy_type: string } | undefined)
      : undefined;

    const orders = (
      db.prepare('SELECT order_id, assigned_tour_id FROM wave_orders WHERE wave_id = ?').all(waveId) as Array<{
        order_id: number;
        assigned_tour_id: number | null;
      }>
    ).map((wo) => {
      const o = db.prepare('SELECT order_number FROM orders WHERE order_id = ?').get(wo.order_id) as {
        order_number: string;
      };
      const lines = db
        .prepare('SELECT isbn13, title, qty FROM order_lines WHERE order_id = ? ORDER BY line_number')
        .all(wo.order_id) as Array<{ isbn13: string; title: string; qty: number }>;
      return {
        order_id: wo.order_id,
        order_number: o.order_number,
        assigned_tour_id: wo.assigned_tour_id,
        lines: lines.map((l) => ({ isbn: l.isbn13, title: l.title, qty: l.qty })),
      };
    });

    const tours = (
      db.prepare('SELECT tour_id, picker_user_id FROM tours WHERE wave_id = ? ORDER BY seq').all(waveId) as Array<{
        tour_id: number;
        picker_user_id: number | null;
      }>
    ).map((tr) => {
      const picker = tr.picker_user_id
        ? (db.prepare('SELECT user_id, display_name FROM users WHERE user_id = ?').get(tr.picker_user_id) as
            | { user_id: number; display_name: string }
            | undefined)
        : undefined;
      const stops = db
        .prepare('SELECT seq, location_code, isbn13, qty FROM tour_stops WHERE tour_id = ? ORDER BY seq')
        .all(tr.tour_id) as Array<{ seq: number; location_code: string; isbn13: string; qty: number }>;
      return {
        tour_id: tr.tour_id,
        picker: picker ? { user_id: picker.user_id, display_name: picker.display_name } : null,
        stops: stops.map((s) => ({ seq: s.seq, shelf_location: s.location_code, isbn: s.isbn13, qty: s.qty })),
      };
    });

    return {
      wave_id: wave.wave_id,
      wave_number: wave.wave_number,
      status: wave.status,
      carrier: carrier ? { carrier_id: carrier.carrier_id, name: carrier.carrier_name } : null,
      carrier_cutoff_at: wave.carrier_cutoff_at,
      projected_pick_minutes: wave.projected_pick_minutes,
      projected_walk_meters: wave.projected_walk_meters,
      order_count: wave.order_count,
      line_count: wave.line_count,
      tour_count: wave.tour_count,
      routing_strategy: strategy
        ? { routing_strategy_id: strategy.routing_strategy_id, strategy_type: strategy.strategy_type }
        : null,
      orders,
      tours,
    };
  }

  // ── §6.6 Wave Board (AC 9, AC 16) ──────────────────────────────────────────

  waveBoard(ctx: AuthContext, query: { q?: string; status?: string; picker_id?: number }) {
    this.requireSupervisor(ctx);
    const columns: Record<string, unknown[]> = { building: [], picking: [], packing: [], complete: [] };

    let sql = "SELECT * FROM waves WHERE status IN ('building','picking','packing','complete')";
    const params: unknown[] = [];
    if (query.status) {
      sql += ' AND status = ?';
      params.push(query.status);
    }
    sql += ' ORDER BY wave_id DESC';
    const waves = db.prepare(sql).all(...(params as never[])) as unknown as WaveRow[];

    for (const w of waves) {
      const pickers = db
        .prepare(`
          SELECT DISTINCT u.user_id, u.display_name FROM tours t
          JOIN users u ON u.user_id = t.picker_user_id
          WHERE t.wave_id = ?
        `)
        .all(w.wave_id) as Array<{ user_id: number; display_name: string }>;

      // Column filter by picker.
      if (query.picker_id != null && !pickers.some((p) => p.user_id === Number(query.picker_id))) continue;

      // Search bar — wave number, status, or assigned picker (AC 16).
      if (query.q) {
        const q = query.q.toLowerCase();
        const hit =
          w.wave_number.toLowerCase().includes(q) ||
          w.status.toLowerCase().includes(q) ||
          pickers.some((p) => p.display_name.toLowerCase().includes(q));
        if (!hit) continue;
      }

      columns[w.status].push({
        wave_id: w.wave_id,
        wave_number: w.wave_number,
        order_count: w.order_count,
        line_count: w.line_count,
        est_minutes: w.projected_pick_minutes,
        progress_pct: w.progress_pct,
        pickers,
      });
    }

    return { as_of: nowIso(), columns };
  }

  // ── §6.7 Wave Windows (read-only, AC 10) ───────────────────────────────────

  waveWindows(ctx: AuthContext, query: { carrier_id?: number; is_active?: boolean }) {
    this.requireSupervisor(ctx);
    const where: string[] = [];
    const params: unknown[] = [];
    if (query.carrier_id != null) {
      where.push('ww.carrier_id = ?');
      params.push(query.carrier_id);
    }
    if (query.is_active != null) {
      where.push('ww.is_active = ?');
      params.push(query.is_active ? 1 : 0);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const rows = db
      .prepare(`
        SELECT ww.*, c.carrier_name FROM wave_windows ww
        JOIN carriers c ON c.carrier_id = ww.carrier_id
        ${whereSql} ORDER BY ww.wave_window_id
      `)
      .all(...(params as never[])) as Array<{
      wave_window_id: number;
      carrier_id: number;
      carrier_name: string;
      window_start: string;
      window_end: string;
      days_of_week: string;
      is_active: number;
    }>;

    return {
      data: rows.map((r) => ({
        wave_window_id: r.wave_window_id,
        carrier: { carrier_id: r.carrier_id, name: r.carrier_name },
        window_start: r.window_start,
        window_end: r.window_end,
        days_of_week: r.days_of_week,
        is_active: r.is_active === 1,
      })),
      page: 1,
      page_size: rows.length,
      total: rows.length,
    };
  }

  // ── §7 Routing Strategy (AC 11) ────────────────────────────────────────────

  private activeStrategyRow(): RoutingRow | undefined {
    return db.prepare('SELECT * FROM routing_strategies WHERE is_active = 1 ORDER BY routing_strategy_id DESC LIMIT 1').get() as
      | RoutingRow
      | undefined;
  }

  private strategyView(r: RoutingRow) {
    return {
      routing_strategy_id: r.routing_strategy_id,
      strategy_type: r.strategy_type,
      is_active: r.is_active === 1,
      parameters: {
        sshape_traversal_direction: r.sshape_traversal_direction,
        aco_ants: r.aco_ants,
        aco_iterations: r.aco_iterations,
        aco_evaporation: r.aco_evaporation,
        tsp_time_budget_ms: r.tsp_time_budget_ms,
      },
      updated_by: r.updated_by,
      updated_at: r.updated_at,
    };
  }

  getActiveStrategy(ctx: AuthContext) {
    this.requireSupervisor(ctx);
    const r = this.activeStrategyRow();
    if (!r) throw new ApiError('NOT_FOUND', { message: 'No active routing strategy configured.' });
    return this.strategyView(r);
  }

  routingOptions(ctx: AuthContext) {
    this.requireSupervisor(ctx);
    return {
      options: [
        {
          strategy_type: 's_shape',
          label: 'S-shape',
          parameters: [
            { key: 'sshape_traversal_direction', type: 'enum', values: ['left_right', 'right_left'], required: true },
          ],
        },
        {
          strategy_type: 'aco',
          label: 'ACO',
          parameters: [
            { key: 'aco_ants', type: 'int', required: true },
            { key: 'aco_iterations', type: 'int', required: true },
            { key: 'aco_evaporation', type: 'decimal', min: 0, max: 1, required: true },
          ],
        },
        {
          strategy_type: 'tsp',
          label: 'TSP',
          parameters: [{ key: 'tsp_time_budget_ms', type: 'int', required: true }],
        },
      ],
    };
  }

  saveStrategy(ctx: AuthContext, body: SaveRoutingType) {
    this.requireSupervisor(ctx);
    const errors: FieldError[] = [];
    const type = body.strategy_type;
    if (!type) errors.push({ field: 'strategy_type', message: 'A valid strategy_type is required.' });

    const params: Record<string, number | string | null> = {
      sshape_traversal_direction: null,
      aco_ants: null,
      aco_iterations: null,
      aco_evaporation: null,
      tsp_time_budget_ms: null,
    };

    if (type === 's_shape') {
      if (!body.sshape_traversal_direction)
        errors.push({ field: 'sshape_traversal_direction', message: 'Traversal direction is required.' });
      else params.sshape_traversal_direction = body.sshape_traversal_direction;
    } else if (type === 'aco') {
      if (body.aco_ants == null || body.aco_ants < 1) errors.push({ field: 'aco_ants', message: 'aco_ants must be ≥ 1.' });
      else params.aco_ants = body.aco_ants;
      if (body.aco_iterations == null || body.aco_iterations < 1)
        errors.push({ field: 'aco_iterations', message: 'aco_iterations must be ≥ 1.' });
      else params.aco_iterations = body.aco_iterations;
      if (body.aco_evaporation == null || body.aco_evaporation < 0 || body.aco_evaporation > 1)
        errors.push({ field: 'aco_evaporation', message: 'aco_evaporation must be within [0,1].' });
      else params.aco_evaporation = body.aco_evaporation;
    } else if (type === 'tsp') {
      if (body.tsp_time_budget_ms == null || body.tsp_time_budget_ms < 1)
        errors.push({ field: 'tsp_time_budget_ms', message: 'tsp_time_budget_ms must be ≥ 1.' });
      else params.tsp_time_budget_ms = body.tsp_time_budget_ms;
    }

    if (errors.length) {
      throw new ApiError('VALIDATION_ERROR', { status: 422, message: 'One or more routing parameters are invalid.', errors });
    }

    const before = this.activeStrategyRow();
    const ts = nowIso();
    let newId!: number;
    db.exec('BEGIN');
    try {
      db.exec('UPDATE routing_strategies SET is_active = 0 WHERE is_active = 1');
      newId = Number(
        db
          .prepare(`
            INSERT INTO routing_strategies
              (strategy_type, is_active, sshape_traversal_direction, aco_ants, aco_iterations,
               aco_evaporation, tsp_time_budget_ms, updated_by, updated_at)
            VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            type!,
            params.sshape_traversal_direction,
            params.aco_ants,
            params.aco_iterations,
            params.aco_evaporation,
            params.tsp_time_budget_ms,
            ctx.user.user_id,
            ts,
          ).lastInsertRowid,
      );
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }

    const result = {
      routing_strategy_id: newId,
      strategy_type: type!,
      is_active: true,
      applies_to: 'next_wave',
      updated_by: ctx.user.user_id,
      updated_at: ts,
    };

    writeAudit({
      actorUserId: ctx.user.user_id,
      actorRole: 'supervisor',
      eventType: 'routing_strategy_saved',
      entityType: 'routing_strategy',
      entityId: String(newId),
      deviceId: ctx.session.device_id,
      payloadBefore: before ? { routing_strategy_id: before.routing_strategy_id, strategy_type: before.strategy_type } : null,
      payloadAfter: result,
    });

    return result;
  }

  // ── §8 Daily Manifest (AC 12–13) ───────────────────────────────────────────

  listManifests(ctx: AuthContext, query: { manifest_date?: string; carrier_id?: number }) {
    this.requireSupervisor(ctx);
    const date = query.manifest_date ?? today();

    const carrierFilter = query.carrier_id != null ? 'AND s.carrier_id = ?' : '';
    const params: unknown[] = [date];
    if (query.carrier_id != null) params.push(query.carrier_id);

    const carrierIds = (
      db
        .prepare(`
          SELECT DISTINCT s.carrier_id FROM shipments s
          WHERE s.carrier_handoff_state = 'packed' AND substr(s.packed_at,1,10) = ? ${carrierFilter}
          ORDER BY s.carrier_id
        `)
        .all(...(params as never[])) as Array<{ carrier_id: number }>
    ).map((r) => r.carrier_id);

    const carriers = carrierIds.map((cid) => {
      const carrier = db.prepare('SELECT carrier_name FROM carriers WHERE carrier_id = ?').get(cid) as {
        carrier_name: string;
      };
      const shipments = db
        .prepare(`
          SELECT s.shipment_id, o.order_number, s.carton_count, s.carrier_handoff_state
          FROM shipments s JOIN orders o ON o.order_id = s.order_id
          WHERE s.carrier_id = ? AND s.carrier_handoff_state = 'packed' AND substr(s.packed_at,1,10) = ?
        `)
        .all(cid, date) as Array<{
        shipment_id: number;
        order_number: string;
        carton_count: number;
        carrier_handoff_state: string;
      }>;
      const manifest = db
        .prepare('SELECT manifest_id, status FROM manifests WHERE carrier_id = ? AND manifest_date = ? ORDER BY manifest_id DESC LIMIT 1')
        .get(cid, date) as { manifest_id: number; status: string } | undefined;
      return {
        carrier_id: cid,
        carrier_name: carrier.carrier_name,
        packed_shipment_count: shipments.length,
        manifest: manifest ?? { manifest_id: null, status: null },
        shipments,
      };
    });

    return { manifest_date: date, carriers };
  }

  buildManifest(ctx: AuthContext, body: { carrier_id?: number; manifest_date?: string }, idempotencyKey?: string) {
    this.requireSupervisor(ctx);
    if (body.carrier_id == null) {
      throw new ApiError('VALIDATION_ERROR', { status: 422, field: 'carrier_id', message: 'Carrier is required.' });
    }
    const date = body.manifest_date ?? today();
    const cacheKey = idempotencyKey ? `build:${body.carrier_id}:${date}:${idempotencyKey}` : null;
    if (cacheKey && idempotencyCache.has(cacheKey)) return idempotencyCache.get(cacheKey);

    const carrier = db.prepare('SELECT * FROM carriers WHERE carrier_id = ?').get(body.carrier_id) as
      | CarrierRow
      | undefined;
    if (!carrier) throw new ApiError('VALIDATION_ERROR', { status: 422, field: 'carrier_id', message: 'Carrier not found.' });

    const signed = db
      .prepare("SELECT manifest_id FROM manifests WHERE carrier_id = ? AND manifest_date = ? AND status = 'signed'")
      .get(body.carrier_id, date) as { manifest_id: number } | undefined;
    if (signed) throw new ApiError('MANIFEST_ALREADY_SIGNED');

    const shipments = db
      .prepare(`
        SELECT shipment_id FROM shipments
        WHERE carrier_id = ? AND carrier_handoff_state = 'packed'
          AND manifest_id IS NULL AND substr(packed_at,1,10) = ?
      `)
      .all(body.carrier_id, date) as Array<{ shipment_id: number }>;
    if (shipments.length === 0) throw new ApiError('MANIFEST_EMPTY');

    const manifestNumber = `MF-${date.replace(/-/g, '').slice(0, 4)}-${date.slice(5).replace('-', '')}-${carrier.carrier_code}`;
    const ts = nowIso();
    const pdfUrl = `https://warehouse.local/manifests/${manifestNumber}.pdf`;
    const feedRef = `${carrier.carrier_code}-FEED-${Math.floor(1000 + Math.random() * 9000)}`;

    let manifestId!: number;
    db.exec('BEGIN');
    try {
      manifestId = Number(
        db
          .prepare(`
            INSERT INTO manifests
              (manifest_number, carrier_id, manifest_date, shipment_count, manifest_pdf_url,
               electronic_feed_ref, status, built_by, built_at)
            VALUES (?, ?, ?, ?, ?, ?, 'building', ?, ?)
          `)
          .run(manifestNumber, body.carrier_id, date, shipments.length, pdfUrl, feedRef, ctx.user.user_id, ts)
          .lastInsertRowid,
      );
      const link = db.prepare('UPDATE shipments SET manifest_id = ? WHERE shipment_id = ?');
      for (const s of shipments) link.run(manifestId, s.shipment_id);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }

    const result = {
      manifest_id: manifestId,
      manifest_number: manifestNumber,
      carrier_id: body.carrier_id,
      manifest_date: date,
      shipment_count: shipments.length,
      status: 'building',
      manifest_pdf_url: pdfUrl,
      electronic_feed_ref: feedRef,
      built_by: ctx.user.user_id,
      built_at: ts,
    };

    writeAudit({
      actorUserId: ctx.user.user_id,
      actorRole: 'supervisor',
      eventType: 'manifest_built',
      entityType: 'manifest',
      entityId: String(manifestId),
      deviceId: ctx.session.device_id,
      payloadAfter: result,
    });

    if (cacheKey) idempotencyCache.set(cacheKey, result);
    return result;
  }

  signManifest(ctx: AuthContext, manifestId: number, idempotencyKey?: string) {
    this.requireSupervisor(ctx);
    const cacheKey = idempotencyKey ? `sign:${manifestId}:${idempotencyKey}` : null;
    if (cacheKey && idempotencyCache.has(cacheKey)) return idempotencyCache.get(cacheKey);

    const manifest = db.prepare('SELECT * FROM manifests WHERE manifest_id = ?').get(manifestId) as
      | { manifest_id: number; status: string }
      | undefined;
    if (!manifest) throw new ApiError('MANIFEST_NOT_FOUND');
    if (manifest.status === 'signed') throw new ApiError('MANIFEST_ALREADY_SIGNED');
    if (manifest.status !== 'building') throw new ApiError('MANIFEST_NOT_BUILDING');

    const ts = nowIso();
    let handedOff = 0;
    db.exec('BEGIN');
    try {
      db.prepare("UPDATE manifests SET status = 'signed', signed_by = ?, signed_at = ? WHERE manifest_id = ?").run(
        ctx.user.user_id,
        ts,
        manifestId,
      );
      handedOff = Number(
        db
          .prepare("UPDATE shipments SET carrier_handoff_state = 'handed_off' WHERE manifest_id = ?")
          .run(manifestId).changes,
      );
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }

    const result = {
      manifest_id: manifestId,
      status: 'signed',
      signed_by: ctx.user.user_id,
      signed_at: ts,
      shipments_handed_off: handedOff,
    };

    writeAudit({
      actorUserId: ctx.user.user_id,
      actorRole: 'supervisor',
      eventType: 'manifest_signed',
      entityType: 'manifest',
      entityId: String(manifestId),
      deviceId: ctx.session.device_id,
      payloadBefore: { status: 'building' },
      payloadAfter: result,
    });

    if (cacheKey) idempotencyCache.set(cacheKey, result);
    return result;
  }

  getManifest(ctx: AuthContext, manifestId: number) {
    this.requireSupervisor(ctx);
    const m = db.prepare('SELECT * FROM manifests WHERE manifest_id = ?').get(manifestId) as
      | Record<string, unknown>
      | undefined;
    if (!m) throw new ApiError('MANIFEST_NOT_FOUND');
    const shipments = db
      .prepare(`
        SELECT s.shipment_id, o.order_number, s.carton_count, s.carrier_handoff_state
        FROM shipments s JOIN orders o ON o.order_id = s.order_id WHERE s.manifest_id = ?
      `)
      .all(manifestId);
    return { ...m, status: m.status, shipments };
  }

  // ── §9 Master Data (read-only, AC 17) ──────────────────────────────────────

  private paginate(query: { page?: number; page_size?: number }) {
    const page = Math.max(1, Number(query.page ?? 1));
    const pageSize = Math.min(100, Math.max(1, Number(query.page_size ?? 25)));
    return { page, pageSize, offset: (page - 1) * pageSize };
  }

  masterBooks(ctx: AuthContext, query: { q?: string; page?: number; page_size?: number }) {
    this.requireSupervisor(ctx);
    const { page, pageSize, offset } = this.paginate(query);
    const like = query.q ? `%${query.q}%` : null;
    const where = like ? 'WHERE title LIKE ? OR isbn13 LIKE ? OR author LIKE ?' : '';
    const args = like ? [like, like, like] : [];
    const total = Number(
      (db.prepare(`SELECT COUNT(*) c FROM books ${where}`).get(...(args as never[])) as { c: number }).c,
    );
    const rows = db
      .prepare(`SELECT isbn13, title, author, weight_g FROM books ${where} ORDER BY title LIMIT ? OFFSET ?`)
      .all(...(args as never[]), pageSize, offset) as Array<{
      isbn13: string;
      title: string;
      author: string | null;
      weight_g: number;
    }>;
    return {
      data: rows.map((b) => ({ isbn: b.isbn13, title: b.title, author: b.author, weight_g: b.weight_g })),
      page,
      page_size: pageSize,
      total,
    };
  }

  masterShelfLocations(ctx: AuthContext, query: { q?: string; page?: number; page_size?: number }) {
    this.requireSupervisor(ctx);
    const { page, pageSize, offset } = this.paginate(query);
    const like = query.q ? `%${query.q}%` : null;
    const where = like ? 'WHERE sl.location_code LIKE ?' : '';
    const args = like ? [like] : [];
    const total = Number(
      (db.prepare(`SELECT COUNT(*) c FROM shelf_locations sl ${where}`).get(...(args as never[])) as { c: number }).c,
    );
    const rows = db
      .prepare(`
        SELECT sl.location_code, z.zone_code, sl.aisle, sl.bay, sl.level
        FROM shelf_locations sl LEFT JOIN zones z ON z.zone_id = sl.zone_id
        ${where} ORDER BY sl.location_code LIMIT ? OFFSET ?
      `)
      .all(...(args as never[]), pageSize, offset);
    return { data: rows, page, page_size: pageSize, total };
  }

  masterCartons(ctx: AuthContext, query: { q?: string; page?: number; page_size?: number }) {
    this.requireSupervisor(ctx);
    const { page, pageSize, offset } = this.paginate(query);
    const like = query.q ? `%${query.q}%` : null;
    const where = like ? 'WHERE carton_code LIKE ?' : '';
    const args = like ? [like] : [];
    const total = Number(
      (db.prepare(`SELECT COUNT(*) c FROM cartons ${where}`).get(...(args as never[])) as { c: number }).c,
    );
    const rows = db
      .prepare(`
        SELECT carton_code, inner_l_mm, inner_w_mm, inner_h_mm, max_weight_g
        FROM cartons ${where} ORDER BY carton_code LIMIT ? OFFSET ?
      `)
      .all(...(args as never[]), pageSize, offset);
    return { data: rows, page, page_size: pageSize, total };
  }

  masterTotes(ctx: AuthContext, query: { q?: string; page?: number; page_size?: number }) {
    this.requireSupervisor(ctx);
    const { page, pageSize, offset } = this.paginate(query);
    const like = query.q ? `%${query.q}%` : null;
    const where = like ? 'WHERE t.tote_code LIKE ?' : '';
    const args = like ? [like] : [];
    const total = Number(
      (db.prepare(`SELECT COUNT(*) c FROM totes t ${where}`).get(...(args as never[])) as { c: number }).c,
    );
    const rows = db
      .prepare(`
        SELECT t.tote_code, t.status, z.zone_code AS current_zone
        FROM totes t LEFT JOIN zones z ON z.zone_id = t.current_zone_id
        ${where} ORDER BY t.tote_code LIMIT ? OFFSET ?
      `)
      .all(...(args as never[]), pageSize, offset);
    return { data: rows, page, page_size: pageSize, total };
  }

  // ── Reference master data (filters + headers, §9) ──────────────────────────

  carriers(ctx: AuthContext) {
    this.requireSupervisor(ctx);
    const rows = db.prepare('SELECT carrier_id, carrier_code, carrier_name, is_active FROM carriers ORDER BY carrier_id').all();
    return { data: rows };
  }

  zones(ctx: AuthContext) {
    this.requireSupervisor(ctx);
    const rows = db.prepare('SELECT zone_id, zone_code, warehouse_id, zone_type, is_active FROM zones ORDER BY zone_id').all();
    return { data: rows };
  }

  warehouses(ctx: AuthContext) {
    this.requireSupervisor(ctx);
    const rows = db.prepare('SELECT warehouse_id, warehouse_code, name, is_active FROM warehouses ORDER BY warehouse_id').all();
    return { data: rows };
  }
}

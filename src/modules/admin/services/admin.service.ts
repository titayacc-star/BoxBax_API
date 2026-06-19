// Business logic — no HTTP knowledge (DESIGN_PATTERN.md §2).
import { db } from '../../../db/index';
import { ApiError, type FieldError } from '../../../lib/errors';
import { writeAudit } from '../../../lib/audit';
import { isValidIsbn13 } from '../../../lib/isbn';
import type { AuthContext } from '../../auth/services/auth.service';
import type { CreateOrderType, ListOrdersQueryType } from '../dto/admin.dto';

// ── Row shapes (node:sqlite returns untyped rows) ───────────────────────────

interface CarrierRow {
  carrier_id: number;
  carrier_code: string;
  carrier_name: string;
  is_active: number;
}

interface BookRow {
  isbn13: string;
  title: string;
  unit_price: number;
  is_active: number;
}

// ── Helpers ─────────────────────────────────────────────────────────────────

const nowIso = (): string => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

/** DECIMAL columns are stored as REAL; the contract returns 2-dp decimal strings. */
const money = (n: number): string => n.toFixed(2);

/**
 * Normalize a created-date filter bound into an ISO-8601 string comparable to
 * `orders.created_at` (api-spec-admin.md §3.4). Accepts a `YYYY-MM-DD` date
 * (expanded to the start/end of that UTC day) or a full ISO 8601 datetime.
 * Returns undefined when the value is empty; throws 422 on malformed input.
 */
const normalizeDateBound = (
  value: string | undefined,
  edge: 'start' | 'end',
  field: string,
): string | undefined => {
  const v = value?.trim();
  if (!v) return undefined;
  const bad = () => new ApiError('VALIDATION_ERROR', { status: 422, message: `\`${field}\` is not a valid date.`, field });

  // Date-only → expand to the inclusive day boundary.
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    if (Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw bad();
    return edge === 'start' ? `${v}T00:00:00Z` : `${v}T23:59:59.999Z`;
  }
  // Otherwise expect a parseable ISO 8601 datetime.
  if (Number.isNaN(Date.parse(v))) throw bad();
  return v;
};

const PAYMENT_METHODS = ['credit_card', 'bank_transfer', 'cod'];
const PAYMENT_STATUSES = ['paid', 'cod'];

const q = {
  activeCarriers: db.prepare(
    'SELECT carrier_id, carrier_code, carrier_name FROM carriers WHERE is_active = 1 ORDER BY carrier_id',
  ),
  carrierById: db.prepare('SELECT * FROM carriers WHERE carrier_id = ?'),
  bookByIsbn: db.prepare('SELECT isbn13, title, unit_price, is_active FROM books WHERE isbn13 = ?'),
  insertCustomer: db.prepare(
    'INSERT INTO customers (customer_name, phone, email) VALUES (?, ?, ?)',
  ),
  insertOrder: db.prepare(`
    INSERT INTO orders
      (customer_id, sales_channel, carrier_id, payment_method, payment_status,
       status, line_count, order_total, shipping_address, released_at, created_by)
    VALUES (?, 'manual', ?, ?, ?, 'released', ?, ?, ?, ?, ?)
  `),
  setOrderNumber: db.prepare('UPDATE orders SET order_number = ? WHERE order_id = ?'),
  insertLine: db.prepare(`
    INSERT INTO order_lines
      (order_id, line_number, isbn13, title, unit_price, qty, line_subtotal, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'open')
  `),
};

// ── Service ─────────────────────────────────────────────────────────────────

export class AdminService {
  /** Role gate — every /admin endpoint requires active_role = 'admin' (AC 1). */
  requireAdmin({ session }: AuthContext): void {
    if (session.active_role !== 'admin') throw new ApiError('FORBIDDEN_ROLE');
  }

  /** GET /admin/carriers — active carriers for the dropdown (§3.1). */
  getCarriers(ctx: AuthContext) {
    this.requireAdmin(ctx);
    const rows = q.activeCarriers.all() as unknown as CarrierRow[];
    return {
      carriers: rows.map((c) => ({
        carrier_id: String(c.carrier_id),
        carrier_code: c.carrier_code,
        carrier_name: c.carrier_name,
      })),
    };
  }

  /** GET /admin/books/{isbn13} — catalog lookup for line auto-fill (§3.2, AC 4). */
  getBook(ctx: AuthContext, isbn13: string) {
    this.requireAdmin(ctx);
    if (!isValidIsbn13(isbn13)) {
      throw new ApiError('VALIDATION_ERROR', {
        message: 'A valid 13-digit ISBN-13 is required.',
        field: 'isbn13',
      });
    }
    const book = q.bookByIsbn.get(isbn13) as BookRow | undefined;
    if (!book) throw new ApiError('ISBN_NOT_FOUND', { field: 'isbn13' });
    return {
      isbn13: book.isbn13,
      title: book.title,
      unit_price: money(book.unit_price),
      is_active: book.is_active === 1,
    };
  }

  /** POST /admin/orders — validate, persist released order + lines, audit (§3.3, AC 3/4/6/9). */
  createOrder(ctx: AuthContext, body: CreateOrderType) {
    this.requireAdmin(ctx);
    const { user } = ctx;
    const errors: FieldError[] = [];

    const customer = body.customer ?? {};
    const name = customer.customer_name?.trim();
    const phone = customer.phone?.trim();
    const email = customer.email?.trim() || null;
    const shippingAddress = body.shipping_address?.trim();

    if (!name) errors.push({ field: 'customer.customer_name', message: 'Customer name is required.' });
    if (!phone) errors.push({ field: 'customer.phone', message: 'Phone is required.' });
    if (!shippingAddress) errors.push({ field: 'shipping_address', message: 'Shipping address is required.' });

    // Carrier — required + must exist + active.
    let carrier: CarrierRow | undefined;
    if (body.carrier_id == null) {
      errors.push({ field: 'carrier_id', message: 'Carrier is required.' });
    } else {
      carrier = q.carrierById.get(body.carrier_id) as CarrierRow | undefined;
      if (!carrier || carrier.is_active !== 1) {
        errors.push({ field: 'carrier_id', message: 'Selected carrier is invalid or inactive.' });
      }
    }

    if (!body.payment_method || !PAYMENT_METHODS.includes(body.payment_method)) {
      errors.push({ field: 'payment_method', message: 'A valid payment method is required.' });
    }
    if (!body.payment_status || !PAYMENT_STATUSES.includes(body.payment_status)) {
      errors.push({ field: 'payment_status', message: 'A valid payment status is required.' });
    }

    // Lines — ≥ 1 required; each needs a catalog ISBN-13 and qty ≥ 1 (AC 3/4).
    const lines = body.lines ?? [];
    if (lines.length === 0) {
      errors.push({ field: 'lines', message: 'At least one order line is required.' });
    }

    const resolved: Array<{ isbn13: string; title: string; unitPrice: number; qty: number }> = [];
    lines.forEach((line, i) => {
      const isbn = line.isbn13?.trim();
      if (!isbn) {
        errors.push({ field: `lines[${i}].isbn13`, message: 'ISBN-13 is required.' });
      } else if (!isValidIsbn13(isbn)) {
        errors.push({ field: `lines[${i}].isbn13`, message: 'ISBN-13 is malformed.' });
      }
      if (line.qty == null || line.qty < 1) {
        errors.push({ field: `lines[${i}].qty`, message: 'Quantity must be at least 1.' });
      }
      if (isbn && isValidIsbn13(isbn)) {
        const book = q.bookByIsbn.get(isbn) as BookRow | undefined;
        if (!book) {
          errors.push({ field: `lines[${i}].isbn13`, message: 'ISBN not found in catalog.' });
        } else if (line.qty != null && line.qty >= 1) {
          resolved.push({ isbn13: book.isbn13, title: book.title, unitPrice: book.unit_price, qty: line.qty });
        }
      }
    });

    if (errors.length) {
      throw new ApiError('VALIDATION_ERROR', {
        status: 422,
        message: 'One or more fields are invalid.',
        errors,
      });
    }

    // All valid → persist in a single transaction.
    const ts = nowIso();
    let orderId!: number;
    let customerId!: number;
    let orderNumber!: string;
    const persistedLines: Array<{
      order_line_id: string;
      line_number: number;
      isbn13: string;
      title: string;
      unit_price: string;
      qty: number;
      line_subtotal: string;
      status: string;
    }> = [];

    db.exec('BEGIN');
    try {
      customerId = Number(q.insertCustomer.run(name!, phone!, email).lastInsertRowid);

      const orderTotal = resolved.reduce((sum, l) => sum + l.unitPrice * l.qty, 0);
      orderId = Number(
        q.insertOrder.run(
          customerId,
          carrier!.carrier_id,
          body.payment_method!,
          body.payment_status!,
          resolved.length,
          orderTotal,
          shippingAddress!,
          ts,
          user.user_id,
        ).lastInsertRowid,
      );
      orderNumber = `SO-${orderId}`;
      q.setOrderNumber.run(orderNumber, orderId);

      resolved.forEach((l, idx) => {
        const lineNumber = idx + 1;
        const subtotal = l.unitPrice * l.qty;
        const lineId = Number(
          q.insertLine.run(orderId, lineNumber, l.isbn13, l.title, l.unitPrice, l.qty, subtotal).lastInsertRowid,
        );
        persistedLines.push({
          order_line_id: String(lineId),
          line_number: lineNumber,
          isbn13: l.isbn13,
          title: l.title,
          unit_price: money(l.unitPrice),
          qty: l.qty,
          line_subtotal: money(subtotal),
          status: 'open',
        });
      });
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }

    const result = {
      order_id: String(orderId),
      order_number: orderNumber,
      status: 'released',
      sales_channel: 'manual',
      customer: {
        customer_id: String(customerId),
        customer_name: name!,
        phone: phone!,
        email,
      },
      shipping_address: shippingAddress!,
      carrier_id: String(carrier!.carrier_id),
      payment_method: body.payment_method!,
      payment_status: body.payment_status!,
      line_count: persistedLines.length,
      order_total: money(persistedLines.reduce((s, l) => s + Number(l.line_subtotal), 0)),
      lines: persistedLines,
      released_at: ts,
      created_by: String(user.user_id),
      created_at: ts,
    };

    // Audit (AC 6, AC 9) — full created-order snapshot in payload_after.
    writeAudit({
      actorUserId: user.user_id,
      actorRole: 'admin',
      eventType: 'order_created',
      entityType: 'order',
      entityId: String(orderId),
      deviceId: ctx.session.device_id,
      payloadAfter: result,
    });

    return result;
  }

  /**
   * GET /admin/orders — list orders for the Orders inbox screen (§3.4).
   *
   * Backs `web-admin-list-orders`. Supports partial customer-name search (`q`),
   * an inclusive created-date range, and an optional status filter — all ANDed,
   * sorted by `created_at` desc. This is the reload path that lets created
   * orders survive a logout/refresh instead of living only in client state.
   */
  listOrders(ctx: AuthContext, query: ListOrdersQueryType) {
    this.requireAdmin(ctx);

    const page = Math.max(1, Math.floor(Number(query.page ?? 1)) || 1);
    const limit = Math.min(100, Math.max(1, Math.floor(Number(query.limit ?? 20)) || 20));

    const where: string[] = [];
    const params: unknown[] = [];

    const q = query.q?.trim();
    if (q) {
      where.push('LOWER(c.customer_name) LIKE ?');
      params.push(`%${q.toLowerCase()}%`);
    }

    // Created-date range — accept YYYY-MM-DD (→ day bounds) or full ISO 8601.
    const from = normalizeDateBound(query.created_from, 'start', 'created_from');
    const to = normalizeDateBound(query.created_to, 'end', 'created_to');
    if (from && to && from > to) {
      throw new ApiError('VALIDATION_ERROR', {
        status: 422,
        message: '`created_from` must be on or before `created_to`.',
        field: 'created_from',
      });
    }
    if (from) {
      where.push('o.created_at >= ?');
      params.push(from);
    }
    if (to) {
      where.push('o.created_at <= ?');
      params.push(to);
    }

    if (query.status) {
      where.push('o.status = ?');
      params.push(query.status);
    }

    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const total = Number(
      (
        db
          .prepare(`SELECT COUNT(*) c FROM orders o JOIN customers c ON c.customer_id = o.customer_id ${whereSql}`)
          .get(...(params as never[])) as { c: number }
      ).c,
    );

    const rows = db
      .prepare(`
        SELECT o.order_id, o.order_number, c.customer_name, ca.carrier_name,
               o.status, o.line_count, o.order_total, o.created_at
        FROM orders o
        JOIN customers c ON c.customer_id = o.customer_id
        JOIN carriers ca ON ca.carrier_id = o.carrier_id
        ${whereSql}
        ORDER BY o.created_at DESC, o.order_id DESC
        LIMIT ? OFFSET ?
      `)
      .all(...(params as never[]), limit, (page - 1) * limit) as Array<{
      order_id: number;
      order_number: string;
      customer_name: string;
      carrier_name: string;
      status: string;
      line_count: number;
      order_total: number;
      created_at: string;
    }>;

    return {
      data: rows.map((r) => ({
        order_id: String(r.order_id),
        order_number: r.order_number,
        customer_name: r.customer_name,
        carrier_name: r.carrier_name,
        status: r.status,
        line_count: r.line_count,
        order_total: money(r.order_total),
        created_at: r.created_at,
      })),
      page,
      limit,
      total,
    };
  }
}

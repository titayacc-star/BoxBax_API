// End-to-end test against a live server instance.
// Run: npm test   (expects `npm run seed` + `npm start` already running on PORT,
// or set BASE_URL). Exits non-zero on any failure.
import assert from 'node:assert';

const BASE = (process.env.BASE_URL || `http://localhost:${process.env.PORT || 3000}`) + '/api/v1';
const VPN = { 'Content-Type': 'application/json', 'X-VPN-Verified': 'true' };

let passed = 0;
const check = (name: string, cond: unknown): void => {
  assert.ok(cond, `FAIL: ${name}`);
  console.log(`  ok  ${name}`);
  passed++;
};

interface ReqOptions {
  headers?: Record<string, string>;
  body?: unknown;
  token?: string;
}

async function req(method: string, path: string, { headers = {}, body, token }: ReqOptions = {}) {
  const h: Record<string, string> = { 'Content-Type': 'application/json', ...headers };
  if (token) h['Authorization'] = `Bearer ${token}`;
  const res = await fetch(BASE + path, {
    method,
    headers: h,
    body: body ? JSON.stringify(body) : undefined,
  });
  let json: any = null;
  try { json = await res.json(); } catch {}
  return { status: res.status, json };
}

async function main(): Promise<void> {
  // AC 8 — VPN gate blocks login (no VPN header).
  let r = await req('POST', '/auth/login', { headers: { 'Content-Type': 'application/json' }, body: { username: 'jdoe', password: 'Password123!' } });
  check('AC8 no VPN → 403 VPN_REQUIRED', r.status === 403 && r.json.error.code === 'VPN_REQUIRED');

  // AC 1 — bad password blocked.
  r = await req('POST', '/auth/login', { headers: VPN, body: { username: 'jdoe', password: 'wrong' } });
  check('AC1 bad password → 401 INVALID_CREDENTIALS', r.status === 401 && r.json.error.code === 'INVALID_CREDENTIALS');

  // AC1 — disabled account returns same error (no enumeration).
  r = await req('POST', '/auth/login', { headers: VPN, body: { username: 'olduser', password: 'Password123!' } });
  check('AC1 disabled account → 401 INVALID_CREDENTIALS', r.status === 401 && r.json.error.code === 'INVALID_CREDENTIALS');

  // Validation — missing password.
  r = await req('POST', '/auth/login', { headers: VPN, body: { username: 'jdoe' } });
  check('missing password → 400 VALIDATION_ERROR', r.status === 400 && r.json.error.code === 'VALIDATION_ERROR');

  // Device — unregistered device rejected.
  r = await req('POST', '/auth/login', { headers: VPN, body: { username: 'jdoe', password: 'Password123!', device_code: 'RETIRED-1' } });
  check('retired device → 403 DEVICE_NOT_REGISTERED', r.status === 403 && r.json.error.code === 'DEVICE_NOT_REGISTERED');

  // AC1/AC2/AC3 — successful login returns session + only assigned roles, active_role null.
  r = await req('POST', '/auth/login', { headers: VPN, body: { username: 'jdoe', password: 'Password123!', device_code: 'HH-014' } });
  check('login success → 200 + session_id', r.status === 200 && typeof r.json.session_id === 'string');
  check('AC2 active_role null after login', r.json.active_role === null);
  const codes = r.json.roles.map((x: { role_code: string }) => x.role_code).sort();
  check('AC3 only assigned roles [picker,supervisor]', JSON.stringify(codes) === JSON.stringify(['picker', 'supervisor']));
  const token: string = r.json.session_id;

  // GET /auth/roles with descriptions.
  r = await req('GET', '/auth/roles', { token });
  check('GET roles → 200 with description field', r.status === 200 && 'description' in r.json.roles[0]);

  // SESSION_INVALID — no token.
  r = await req('GET', '/auth/roles', {});
  check('no token → 401 SESSION_INVALID', r.status === 401 && r.json.error.code === 'SESSION_INVALID');

  // AC5 — selecting an unassigned role rejected.
  r = await req('POST', '/auth/select-role', { token, body: { role_code: 'packer' } });
  check('AC5 unassigned role → 403 ROLE_NOT_ASSIGNED', r.status === 403 && r.json.error.code === 'ROLE_NOT_ASSIGNED');

  // Validation — invalid enum.
  r = await req('POST', '/auth/select-role', { token, body: { role_code: 'wizard' } });
  check('invalid role enum → 400 VALIDATION_ERROR', r.status === 400 && r.json.error.code === 'VALIDATION_ERROR');

  // AC4 — select assigned role → redirect surface.
  r = await req('POST', '/auth/select-role', { token, body: { role_code: 'picker' } });
  check('AC4 select picker → 200 redirect surface', r.status === 200 && r.json.active_role === 'picker' && r.json.redirect.surface === 'picker_handheld_home' && r.json.redirect.path === '/picker/home');

  // Session helper reflects active_role.
  r = await req('GET', '/auth/session', { token });
  check('GET session → active_role picker, vpn_verified true', r.json.active_role === 'picker' && r.json.vpn_verified === true);

  // AC6 — Back to Roles clears active role, session stays active.
  r = await req('POST', '/auth/switch-role', { token });
  check('AC6 switch-role → active_role null + roles list', r.status === 200 && r.json.active_role === null && Array.isArray(r.json.roles));
  r = await req('GET', '/auth/session', { token });
  check('AC6 session still active after switch', r.json.status === 'active' && r.json.active_role === null);

  // AC5 — no-role user gets empty roles array.
  r = await req('POST', '/auth/login', { headers: VPN, body: { username: 'norole', password: 'Password123!' } });
  check('AC5 no-role user → empty roles[]', r.status === 200 && r.json.roles.length === 0);

  // AC7 — logout invalidates session.
  r = await req('POST', '/auth/logout', { token });
  check('AC7 logout → 200 redirect login', r.status === 200 && r.json.redirect.surface === 'login');
  r = await req('GET', '/auth/session', { token });
  check('AC7 token invalid after logout → 401', r.status === 401 && r.json.error.code === 'SESSION_INVALID');

  // ── Admin — Manual Order Entry (api-spec-admin.md) ─────────────────────────

  // Admin session: login + select admin role (role gate uses active_role).
  r = await req('POST', '/auth/login', { headers: VPN, body: { username: 'admin', password: 'Password123!' } });
  const adminToken: string = r.json.session_id;
  await req('POST', '/auth/select-role', { token: adminToken, body: { role_code: 'admin' } });

  // Non-admin session (picker) for the role-gate check.
  r = await req('POST', '/auth/login', { headers: VPN, body: { username: 'jdoe', password: 'Password123!' } });
  const pickerToken: string = r.json.session_id;
  await req('POST', '/auth/select-role', { token: pickerToken, body: { role_code: 'picker' } });

  // AC1 — non-admin role blocked on admin endpoint.
  r = await req('GET', '/admin/carriers', { token: pickerToken });
  check('AC1 non-admin → 403 FORBIDDEN_ROLE', r.status === 403 && r.json.error.code === 'FORBIDDEN_ROLE');

  // AC1 — no token blocked.
  r = await req('GET', '/admin/carriers', {});
  check('admin no token → 401 SESSION_INVALID', r.status === 401 && r.json.error.code === 'SESSION_INVALID');

  // §3.1 — active carriers only (LEGACY is inactive → excluded).
  r = await req('GET', '/admin/carriers', { token: adminToken });
  const carrierCodes = r.json.carriers.map((c: { carrier_code: string }) => c.carrier_code);
  check('GET carriers → 200 active only (no LEGACY)', r.status === 200 && r.json.carriers.length === 6 && !carrierCodes.includes('LEGACY'));
  const carrierId = Number(r.json.carriers[0].carrier_id);

  // §3.2 / AC4 — catalog lookup auto-fill.
  r = await req('GET', '/admin/books/9780132350884', { token: adminToken });
  check('GET book → 200 title + unit_price', r.status === 200 && r.json.title === 'Clean Code' && r.json.unit_price === '1290.00');

  // §3.2 — malformed ISBN → 400 VALIDATION_ERROR.
  r = await req('GET', '/admin/books/123', { token: adminToken });
  check('bad ISBN → 400 VALIDATION_ERROR', r.status === 400 && r.json.error.code === 'VALIDATION_ERROR');

  // AC4 — unknown (checksum-valid) ISBN → 404 ISBN_NOT_FOUND.
  r = await req('GET', '/admin/books/9780000000002', { token: adminToken });
  check('unknown ISBN → 404 ISBN_NOT_FOUND', r.status === 404 && r.json.error.code === 'ISBN_NOT_FOUND');

  // AC3 — missing fields + no lines → 422 with errors[].
  r = await req('POST', '/admin/orders', { token: adminToken, body: { customer: {}, lines: [] } });
  check('AC3 invalid order → 422 VALIDATION_ERROR + errors[]', r.status === 422 && r.json.error.code === 'VALIDATION_ERROR' && Array.isArray(r.json.error.errors) && r.json.error.errors.length > 0);

  // AC4 — line ISBN not in catalog → 422 field error on lines[i].isbn13.
  r = await req('POST', '/admin/orders', {
    token: adminToken,
    body: {
      customer: { customer_name: 'Test', phone: '0810000000' },
      shipping_address: '1 Test Rd, Bangkok 10110',
      carrier_id: carrierId,
      payment_method: 'cod',
      payment_status: 'cod',
      lines: [{ isbn13: '9780000000002', qty: 1 }],
    },
  });
  const isbnErr = r.json.error?.errors?.find((e: { field: string }) => e.field === 'lines[0].isbn13');
  check('AC4 unknown line ISBN → 422 field error', r.status === 422 && !!isbnErr && /not found/i.test(isbnErr.message));

  // AC3/AC6/AC8 — valid order persists in released status with computed total.
  r = await req('POST', '/admin/orders', {
    token: adminToken,
    body: {
      customer: { customer_name: 'Somchai Prasert', phone: '0812345678', email: 'somchai@example.com' },
      shipping_address: '199/22 Sukhumvit Rd, Khlong Toei, Bangkok 10110',
      carrier_id: carrierId,
      payment_method: 'cod',
      payment_status: 'cod',
      lines: [
        { isbn13: '9780132350884', qty: 2 },
        { isbn13: '9780201616224', qty: 1 },
      ],
    },
  });
  check('AC6 create order → 201 released', r.status === 201 && r.json.status === 'released' && r.json.sales_channel === 'manual');
  check('AC8 order_total computed (2580+1290=3870)', r.json.order_total === '3870.00' && r.json.line_count === 2);
  check('order_number SO- prefixed + server-priced lines', /^SO-\d+$/.test(r.json.order_number) && r.json.lines[0].unit_price === '1290.00' && r.json.lines[0].line_subtotal === '2580.00');
  check('AC2 created_by + customer_id returned', typeof r.json.created_by === 'string' && typeof r.json.customer.customer_id === 'string');

  // ── Supervisor Console (api-spec-supervisor.md) ────────────────────────────

  // Supervisor session: login ssmith + select supervisor role.
  r = await req('POST', '/auth/login', { headers: VPN, body: { username: 'ssmith', password: 'Password123!' } });
  const supToken: string = r.json.session_id;
  await req('POST', '/auth/select-role', { token: supToken, body: { role_code: 'supervisor' } });

  // Role gate — picker blocked, no token blocked.
  r = await req('GET', '/dashboard/kpis', { token: pickerToken });
  check('SUP role gate → 403 FORBIDDEN_ROLE', r.status === 403 && r.json.error.code === 'FORBIDDEN_ROLE');
  r = await req('GET', '/dashboard/kpis', {});
  check('SUP no token → 401 SESSION_INVALID', r.status === 401 && r.json.error.code === 'SESSION_INVALID');

  // §3.4 / AC14-15 — navigation in fixed Phase 1 order, no Phase 2 entries.
  r = await req('GET', '/auth/me', { token: supToken });
  const navKeys = r.json.navigation.map((n: { key: string }) => n.key);
  check('AC14 nav order Dashboard→Orders→Waves→Shipping→Master Data',
    JSON.stringify(navKeys) === JSON.stringify(['dashboard', 'orders', 'waves', 'shipping', 'master-data']));
  const waveKids = r.json.navigation.find((n: { key: string }) => n.key === 'waves').children.map((c: { key: string }) => c.key);
  check('AC15 waves branch fixed order',
    JSON.stringify(waveKids) === JSON.stringify(['waves-builder', 'waves-board', 'waves-detail', 'waves-windows', 'waves-routing']));
  check('AC2 no Phase 2 entries (reports/inventory/admin absent)',
    !navKeys.some((k: string) => ['reports', 'inventory', 'returns', 'tracking', 'admin'].includes(k)));

  // AC1 — five KPI tiles.
  r = await req('GET', '/dashboard/kpis', { token: supToken });
  check('AC1 dashboard 5 tiles', r.status === 200 &&
    ['orders_today', 'waves_in_flight', 'tours_in_progress', 'packed_cartons', 'ready_to_dispatch'].every((k) => k in r.json.tiles));

  // AC3 — Orders Inbox, four statuses, sorted released_at desc.
  r = await req('GET', '/orders', { token: supToken });
  check('AC3 orders inbox envelope', r.status === 200 && Array.isArray(r.json.data) && typeof r.json.total === 'number');
  const sorted = r.json.data.every((o: { released_at: string }, i: number, a: { released_at: string }[]) =>
    i === 0 || a[i - 1].released_at >= o.released_at);
  check('AC3 sorted by released_at desc', sorted);
  const anOrderId = r.json.data[0].order_id;

  // AC4 — read-only Order Detail; unknown → 404; POST → 405.
  r = await req('GET', `/orders/${anOrderId}`, { token: supToken });
  check('AC4 order detail', r.status === 200 && r.json.order_id === anOrderId && Array.isArray(r.json.lines));
  r = await req('GET', '/orders/99999999', { token: supToken });
  check('AC4 unknown order → 404 ORDER_NOT_FOUND', r.status === 404 && r.json.error.code === 'ORDER_NOT_FOUND');
  r = await req('POST', '/orders', { token: supToken, body: {} });
  check('orders read-only → 405 METHOD_NOT_ALLOWED', r.status === 405 && r.json.error.code === 'METHOD_NOT_ALLOWED');

  // AC5 — Wave Builder candidates grouped by carrier with projections.
  r = await req('GET', '/waves/candidates', { token: supToken });
  check('AC5 candidates grouped + projections', r.status === 200 && r.json.groups.length > 0 &&
    typeof r.json.groups[0].projected_pick_minutes === 'number' && typeof r.json.groups[0].projected_tour_count === 'number');
  const flashGroup = r.json.groups.find((g: { carrier_id: number }) => g.carrier_id === 1);
  const buildOrderIds = flashGroup.candidate_orders.slice(0, 2).map((o: { order_id: number }) => o.order_id);

  // §6.2 — build a candidate wave.
  r = await req('POST', '/waves', { token: supToken, body: { carrier_id: 1, order_ids: buildOrderIds } });
  check('build wave → 201 building', r.status === 201 && r.json.status === 'building' && /^W-/.test(r.json.wave_number));
  const waveId = r.json.wave_id;

  // §6.2 — re-building the same orders → 409 ORDER_ALREADY_WAVED.
  r = await req('POST', '/waves', { token: supToken, body: { carrier_id: 1, order_ids: buildOrderIds } });
  check('re-wave same orders → 409 ORDER_ALREADY_WAVED', r.status === 409 && r.json.error.code === 'ORDER_ALREADY_WAVED');

  // AC6 — Approve Wave: released→picking, tours generated.
  r = await req('POST', `/waves/${waveId}/approve`, { token: supToken });
  check('AC6 approve → picking + tours', r.status === 200 && r.json.status === 'picking' && r.json.tour_count >= 1 && r.json.orders_transitioned === buildOrderIds.length);
  // Approving again → 409.
  r = await req('POST', `/waves/${waveId}/approve`, { token: supToken });
  check('approve non-building → 409 WAVE_NOT_BUILDING', r.status === 409 && r.json.error.code === 'WAVE_NOT_BUILDING');
  // Member order now in picking.
  r = await req('GET', `/orders/${buildOrderIds[0]}`, { token: supToken });
  check('AC6 member order transitioned to picking', r.json.status === 'picking');

  // AC8 — Wave Detail with tours, stops, picker, routing.
  r = await req('GET', `/waves/${waveId}`, { token: supToken });
  check('AC8 wave detail tours + stops + routing', r.status === 200 && r.json.tours.length >= 1 &&
    Array.isArray(r.json.tours[0].stops) && !!r.json.routing_strategy);

  // AC9/AC16 — Wave Board shows the wave in picking; search filter works.
  r = await req('GET', '/waves/board', { token: supToken });
  check('AC9 board has picking column with wave', r.status === 200 &&
    r.json.columns.picking.some((w: { wave_id: number }) => w.wave_id === waveId));
  r = await req('GET', `/waves/board?q=${encodeURIComponent(r.json.columns.picking[0].wave_number)}`, { token: supToken });
  check('AC16 board search by wave number', r.json.columns.picking.length >= 1);

  // AC7 — Reject Wave: build then reject returns orders to released.
  r = await req('GET', '/waves/candidates', { token: supToken });
  const g2 = r.json.groups.find((g: { carrier_id: number; candidate_orders: unknown[] }) => g.candidate_orders.length > 0);
  const rejectIds = [g2.candidate_orders[0].order_id];
  r = await req('POST', '/waves', { token: supToken, body: { carrier_id: g2.carrier_id, order_ids: rejectIds } });
  const rejectWaveId = r.json.wave_id;
  r = await req('POST', `/waves/${rejectWaveId}/reject`, { token: supToken });
  check('AC7 reject → orders returned', r.status === 200 && r.json.status === 'rejected' && r.json.orders_returned === 1);
  r = await req('GET', `/orders/${rejectIds[0]}`, { token: supToken });
  check('AC7 rejected order back to released', r.json.status === 'released');

  // AC10 — Wave Windows read-only; writes → 405.
  r = await req('GET', '/wave-windows', { token: supToken });
  check('AC10 wave windows list', r.status === 200 && r.json.data.length > 0 && 'is_active' in r.json.data[0]);
  r = await req('POST', '/wave-windows', { token: supToken, body: {} });
  check('AC10 wave windows write → 405', r.status === 405 && r.json.error.code === 'METHOD_NOT_ALLOWED');

  // AC11 — Routing Strategy options/active/save (applies to next wave).
  r = await req('GET', '/routing-strategy/options', { token: supToken });
  check('AC11 routing options (3 algorithms)', r.status === 200 && r.json.options.length === 3);
  r = await req('GET', '/routing-strategy/active', { token: supToken });
  check('AC11 active strategy', r.status === 200 && typeof r.json.strategy_type === 'string');
  r = await req('PUT', '/routing-strategy/active', { token: supToken, body: { strategy_type: 'aco', aco_ants: 40, aco_iterations: 250, aco_evaporation: 1.5 } });
  check('AC11 invalid evaporation → 422', r.status === 422 && r.json.error.code === 'VALIDATION_ERROR');
  r = await req('PUT', '/routing-strategy/active', { token: supToken, body: { strategy_type: 'tsp', tsp_time_budget_ms: 1500 } });
  check('AC11 save strategy → applies_to next_wave', r.status === 200 && r.json.applies_to === 'next_wave' && r.json.strategy_type === 'tsp');

  // AC12 — Build Manifest (packed shipments by carrier → PDF + feed).
  r = await req('GET', '/manifests', { token: supToken });
  check('AC12 manifest screen packed by carrier', r.status === 200 && Array.isArray(r.json.carriers));
  const manCarrier = r.json.carriers.find((c: { packed_shipment_count: number }) => c.packed_shipment_count > 0);
  r = await req('POST', '/manifests', { token: supToken, body: { carrier_id: manCarrier.carrier_id, manifest_date: r.json.manifest_date } });
  check('AC12 build manifest → 201 PDF + feed', r.status === 201 && !!r.json.manifest_pdf_url && !!r.json.electronic_feed_ref);
  const manifestId = r.json.manifest_id;
  // Building when nothing left to aggregate → 422 MANIFEST_EMPTY.
  r = await req('POST', '/manifests', { token: supToken, body: { carrier_id: manCarrier.carrier_id } });
  check('AC12 no packed left → 422 MANIFEST_EMPTY', r.status === 422 && r.json.error.code === 'MANIFEST_EMPTY');

  // AC13 — Sign Manifest locks it; double sign → 409.
  r = await req('POST', `/manifests/${manifestId}/sign`, { token: supToken });
  check('AC13 sign manifest → signed + handoff', r.status === 200 && r.json.status === 'signed' && r.json.shipments_handed_off >= 1);
  r = await req('POST', `/manifests/${manifestId}/sign`, { token: supToken });
  check('AC13 double sign → 409 MANIFEST_ALREADY_SIGNED', r.status === 409 && r.json.error.code === 'MANIFEST_ALREADY_SIGNED');

  // AC17 — Master Data read-only; writes → 405.
  for (const path of ['books', 'shelf-locations', 'cartons', 'totes']) {
    r = await req('GET', `/master-data/${path}`, { token: supToken });
    check(`AC17 master-data/${path} list`, r.status === 200 && Array.isArray(r.json.data) && typeof r.json.total === 'number');
    r = await req('POST', `/master-data/${path}`, { token: supToken, body: {} });
    check(`AC17 master-data/${path} write → 405`, r.status === 405 && r.json.error.code === 'METHOD_NOT_ALLOWED');
  }
  // Reference master data.
  r = await req('GET', '/carriers', { token: supToken });
  check('reference carriers', r.status === 200 && r.json.data.length > 0);
  r = await req('GET', '/zones', { token: supToken });
  check('reference zones', r.status === 200 && r.json.data.length > 0);
  r = await req('GET', '/warehouses', { token: supToken });
  check('reference warehouses', r.status === 200 && r.json.data.length > 0);

  // Swagger built-in — UI + OpenAPI spec served by @elysiajs/swagger.
  const root = BASE.replace('/api/v1', '');
  const ui = await fetch(`${root}/swagger`);
  check('Swagger UI served at /swagger', ui.status === 200);
  const spec: any = await (await fetch(`${root}/swagger/json`)).json();
  check('OpenAPI spec includes /api/v1/auth/login', !!spec.paths?.['/api/v1/auth/login']?.post);
  check('OpenAPI spec includes /api/v1/admin/orders', !!spec.paths?.['/api/v1/admin/orders']?.post);
  check('OpenAPI spec includes /api/v1/waves/{wave_id}/approve', !!spec.paths?.['/api/v1/waves/{wave_id}/approve']?.post);
  check('OpenAPI spec includes /api/v1/dashboard/kpis', !!spec.paths?.['/api/v1/dashboard/kpis']?.get);

  console.log(`\nAll ${passed} checks passed.`);
}

main().catch((e: Error) => {
  console.error('\n' + e.message);
  process.exit(1);
});

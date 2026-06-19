// Routes + validation only — business logic lives in SupervisorService (DESIGN_PATTERN.md §3).
// Implements api-spec-supervisor.md §4–§9 under the /api/v1 base.
import { Elysia } from 'elysia';
import { AuthService } from '../auth/services/auth.service';
import { SupervisorService } from './services/supervisor.service';
import { ApiError } from '../../lib/errors';
import {
  OrdersQueryDTO,
  OrderIdParamDTO,
  WaveCandidatesQueryDTO,
  BuildWaveDTO,
  WaveIdParamDTO,
  BoardQueryDTO,
  WaveWindowsQueryDTO,
  SaveRoutingDTO,
  ManifestsQueryDTO,
  BuildManifestDTO,
  ManifestIdParamDTO,
  MasterDataQueryDTO,
  KpisResponseDTO,
} from './dto/supervisor.dto';

const authService = new AuthService();
const supervisor = new SupervisorService();

type Headers = Record<string, string | undefined>;

const bearer = (headers: Headers): string | null => {
  const h = headers['authorization'] ?? headers['Authorization'];
  if (!h) return null;
  const [scheme, token] = h.split(' ');
  return scheme && scheme.toLowerCase() === 'bearer' ? (token ?? null) : null;
};

const idem = (headers: Headers): string | undefined =>
  headers['idempotency-key'] ?? headers['Idempotency-Key'];

const TAG_DASH = 'Dashboard';
const TAG_ORD = 'Supervisor · Orders';
const TAG_WAVE = 'Supervisor · Waves';
const TAG_ROUTE = 'Supervisor · Routing';
const TAG_SHIP = 'Supervisor · Shipping';
const TAG_MD = 'Supervisor · Master Data';
const secured = { security: [{ bearerAuth: [] }] };

/** 405 thrower for write verbs on Phase 1 read-only resources (§10.1). */
const readOnly = () => {
  throw new ApiError('METHOD_NOT_ALLOWED');
};

export const supervisorController = new Elysia({ prefix: '/api/v1' })
  // Every endpoint requires a valid Bearer session; the supervisor role gate is in the service.
  .resolve(({ headers }) => {
    const { session, user } = authService.resolveSession(bearer(headers));
    return { session, user };
  })

  // ── Session profile + Phase 1 navigation (§3.4, AC 2/14/15) ───────────────
  .get('/auth/me', (ctx) => supervisor.navigation(ctx), {
    detail: { tags: ['Auth'], summary: 'Profile + Phase 1 navigation entitlements', ...secured },
  })

  // ── Dashboard (§4) ──────────────────────────────────────────────────────
  .get('/dashboard/kpis', (ctx) => supervisor.dashboardKpis(ctx), {
    response: { 200: KpisResponseDTO },
    detail: { tags: [TAG_DASH], summary: 'Daily Operations KPI tiles', ...secured },
  })

  // ── Orders (§5) ─────────────────────────────────────────────────────────
  .get('/orders', ({ query, session, user }) => supervisor.listOrders({ session, user }, query), {
    query: OrdersQueryDTO,
    detail: { tags: [TAG_ORD], summary: 'Orders Inbox (released/picking/packed/shipped)', ...secured },
  })
  .get('/orders/:order_id', ({ params: { order_id }, session, user }) =>
    supervisor.getOrder({ session, user }, Number(order_id)), {
    params: OrderIdParamDTO,
    detail: { tags: [TAG_ORD], summary: 'Read-only Order Detail', ...secured },
  })
  .post('/orders', readOnly, { detail: { tags: [TAG_ORD], summary: 'Read-only in Phase 1 → 405', ...secured } })

  // ── Waves (§6) ──────────────────────────────────────────────────────────
  .get('/waves/candidates', ({ query, session, user }) =>
    supervisor.waveCandidates({ session, user }, query), {
    query: WaveCandidatesQueryDTO,
    detail: { tags: [TAG_WAVE], summary: 'Wave Builder candidates grouped by carrier cut-off', ...secured },
  })
  .get('/waves/board', ({ query, session, user }) => supervisor.waveBoard({ session, user }, query), {
    query: BoardQueryDTO,
    detail: { tags: [TAG_WAVE], summary: 'Wave Board Kanban (search + column filters)', ...secured },
  })
  // SSE stream — emits a board snapshot then closes (poll GET /waves/board as fallback).
  .get('/waves/board/stream', async function* ({ query, session, user, set }) {
    set.headers['content-type'] = 'text/event-stream';
    set.headers['cache-control'] = 'no-cache';
    const board = supervisor.waveBoard({ session, user }, query);
    yield `event: snapshot\ndata: ${JSON.stringify(board)}\n\n`;
  }, {
    query: BoardQueryDTO,
    detail: { tags: [TAG_WAVE], summary: 'Wave Board real-time stream (SSE)', ...secured },
  })
  .get('/wave-windows', ({ query, session, user }) => supervisor.waveWindows({ session, user }, query), {
    query: WaveWindowsQueryDTO,
    detail: { tags: [TAG_WAVE], summary: 'Wave Windows (read-only)', ...secured },
  })
  .post('/wave-windows', readOnly, { detail: { tags: [TAG_WAVE], summary: 'Read-only → 405', ...secured } })
  .put('/wave-windows', readOnly, { detail: { tags: [TAG_WAVE], summary: 'Read-only → 405', ...secured } })
  .delete('/wave-windows', readOnly, { detail: { tags: [TAG_WAVE], summary: 'Read-only → 405', ...secured } })

  .post('/waves', ({ body, session, user }) => supervisor.buildWave({ session, user }, body), {
    body: BuildWaveDTO,
    detail: { tags: [TAG_WAVE], summary: 'Materialise a candidate wave', ...secured },
    afterHandle({ set }) {
      set.status = 201;
    },
  })
  .post('/waves/:wave_id/approve', ({ params: { wave_id }, headers, session, user }) =>
    supervisor.approveWave({ session, user }, Number(wave_id), idem(headers)), {
    params: WaveIdParamDTO,
    detail: {
      tags: [TAG_WAVE],
      summary: 'Approve Wave — lock, generate tours, push to pickers (Idempotency-Key)',
      ...secured,
    },
  })
  .post('/waves/:wave_id/reject', ({ params: { wave_id }, session, user }) =>
    supervisor.rejectWave({ session, user }, Number(wave_id)), {
    params: WaveIdParamDTO,
    detail: { tags: [TAG_WAVE], summary: 'Reject Wave — return orders to released', ...secured },
  })
  .get('/waves/:wave_id', ({ params: { wave_id }, session, user }) =>
    supervisor.getWave({ session, user }, Number(wave_id)), {
    params: WaveIdParamDTO,
    detail: { tags: [TAG_WAVE], summary: 'Wave Detail (header, orders, tours, routing)', ...secured },
  })

  // ── Routing Strategy (§7) ─────────────────────────────────────────────────
  .get('/routing-strategy/active', (ctx) => supervisor.getActiveStrategy(ctx), {
    detail: { tags: [TAG_ROUTE], summary: 'Active routing strategy', ...secured },
  })
  .get('/routing-strategy/options', (ctx) => supervisor.routingOptions(ctx), {
    detail: { tags: [TAG_ROUTE], summary: 'Selectable strategies + parameter schema', ...secured },
  })
  .put('/routing-strategy/active', ({ body, session, user }) =>
    supervisor.saveStrategy({ session, user }, body), {
    body: SaveRoutingDTO,
    detail: { tags: [TAG_ROUTE], summary: 'Save strategy (applies to next wave only)', ...secured },
  })

  // ── Shipping — Daily Manifest (§8) ────────────────────────────────────────
  .get('/manifests', ({ query, session, user }) => supervisor.listManifests({ session, user }, query), {
    query: ManifestsQueryDTO,
    detail: { tags: [TAG_SHIP], summary: 'Manifest screen (packed shipments by carrier)', ...secured },
  })
  .post('/manifests', ({ body, headers, session, user }) =>
    supervisor.buildManifest({ session, user }, body, idem(headers)), {
    body: BuildManifestDTO,
    detail: { tags: [TAG_SHIP], summary: 'Build Manifest — PDF + electronic feed (Idempotency-Key)', ...secured },
    afterHandle({ set }) {
      set.status = 201;
    },
  })
  .post('/manifests/:manifest_id/sign', ({ params: { manifest_id }, headers, session, user }) =>
    supervisor.signManifest({ session, user }, Number(manifest_id), idem(headers)), {
    params: ManifestIdParamDTO,
    detail: { tags: [TAG_SHIP], summary: 'Sign Manifest — lock + carrier hand-off', ...secured },
  })
  .get('/manifests/:manifest_id', ({ params: { manifest_id }, session, user }) =>
    supervisor.getManifest({ session, user }, Number(manifest_id)), {
    params: ManifestIdParamDTO,
    detail: { tags: [TAG_SHIP], summary: 'Manifest detail (read-only)', ...secured },
  })

  // ── Master Data (read-only, §9) ───────────────────────────────────────────
  .get('/master-data/books', ({ query, session, user }) => supervisor.masterBooks({ session, user }, query), {
    query: MasterDataQueryDTO,
    detail: { tags: [TAG_MD], summary: 'Books (read-only)', ...secured },
  })
  .post('/master-data/books', readOnly, { detail: { tags: [TAG_MD], summary: 'Read-only → 405', ...secured } })
  .get('/master-data/shelf-locations', ({ query, session, user }) =>
    supervisor.masterShelfLocations({ session, user }, query), {
    query: MasterDataQueryDTO,
    detail: { tags: [TAG_MD], summary: 'Shelf Locations (read-only)', ...secured },
  })
  .post('/master-data/shelf-locations', readOnly, { detail: { tags: [TAG_MD], summary: 'Read-only → 405', ...secured } })
  .get('/master-data/cartons', ({ query, session, user }) => supervisor.masterCartons({ session, user }, query), {
    query: MasterDataQueryDTO,
    detail: { tags: [TAG_MD], summary: 'Cartons (read-only)', ...secured },
  })
  .post('/master-data/cartons', readOnly, { detail: { tags: [TAG_MD], summary: 'Read-only → 405', ...secured } })
  .get('/master-data/totes', ({ query, session, user }) => supervisor.masterTotes({ session, user }, query), {
    query: MasterDataQueryDTO,
    detail: { tags: [TAG_MD], summary: 'Totes (read-only)', ...secured },
  })
  .post('/master-data/totes', readOnly, { detail: { tags: [TAG_MD], summary: 'Read-only → 405', ...secured } })

  // Reference master data for filters + headers (§9).
  .get('/carriers', (ctx) => supervisor.carriers(ctx), {
    detail: { tags: [TAG_MD], summary: 'Carriers (reference, read-only)', ...secured },
  })
  .get('/zones', (ctx) => supervisor.zones(ctx), {
    detail: { tags: [TAG_MD], summary: 'Zones (reference, read-only)', ...secured },
  })
  .get('/warehouses', (ctx) => supervisor.warehouses(ctx), {
    detail: { tags: [TAG_MD], summary: 'Warehouses (reference, read-only)', ...secured },
  });

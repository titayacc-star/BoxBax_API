// TypeBox schemas — request validation + Swagger docs (DESIGN_PATTERN.md §1).
// Responses are documented loosely; the service owns the exact shape and the
// validation rules (api-spec-supervisor.md §2–§10).
import { t } from 'elysia';

// ── Shared ───────────────────────────────────────────────────────────────────

export const PageQueryDTO = t.Object({
  page: t.Optional(t.Numeric({ minimum: 1, default: 1, description: '1-based page (default 1)' })),
  page_size: t.Optional(
    t.Numeric({ minimum: 1, maximum: 100, default: 25, description: 'Default 25, max 100' }),
  ),
});

export const ErrorEnvelopeDTO = t.Object(
  {
    error: t.Object({
      code: t.String(),
      message: t.String(),
      field: t.Optional(t.String()),
      errors: t.Optional(t.Array(t.Object({ field: t.String(), message: t.String() }))),
    }),
  },
  { description: 'Standard error envelope (api-spec-supervisor.md §10.1)' },
);

// ── Orders (Inbox + Detail, §5) ───────────────────────────────────────────────

export const OrdersQueryDTO = t.Object({
  status: t.Optional(
    t.Union(
      [t.Literal('released'), t.Literal('picking'), t.Literal('packed'), t.Literal('shipped')],
      { description: 'Filter rail — status' },
    ),
  ),
  date_from: t.Optional(t.String({ description: 'Filter rail — released_at date range (YYYY-MM-DD)' })),
  date_to: t.Optional(t.String({ description: 'Filter rail — released_at date range (YYYY-MM-DD)' })),
  sort: t.Optional(t.String({ default: '-released_at', description: '`-` prefix = descending' })),
  page: t.Optional(t.Numeric({ minimum: 1, default: 1 })),
  page_size: t.Optional(t.Numeric({ minimum: 1, maximum: 100, default: 25 })),
});

export const OrderIdParamDTO = t.Object({
  order_id: t.Numeric({ description: 'Order identifier (BIGINT)', examples: [10001] }),
});

// ── Waves (§6) ────────────────────────────────────────────────────────────────

export const WaveCandidatesQueryDTO = t.Object({
  carrier_id: t.Optional(t.Numeric()),
  wave_window_id: t.Optional(t.Numeric()),
});

export const BuildWaveDTO = t.Object({
  carrier_id: t.Optional(t.Numeric({ examples: [1] })),
  carrier_cutoff_at: t.Optional(t.String({ examples: ['2026-06-18T16:00:00Z'] })),
  wave_window_id: t.Optional(t.Numeric({ examples: [1] })),
  order_ids: t.Optional(t.Array(t.Numeric(), { description: 'Orders to materialise into the wave' })),
});

export const WaveIdParamDTO = t.Object({
  wave_id: t.Numeric({ examples: [1] }),
});

export const BoardQueryDTO = t.Object({
  q: t.Optional(t.String({ description: 'Search wave number, status, or assigned picker (AC 16)' })),
  status: t.Optional(
    t.Union([
      t.Literal('building'),
      t.Literal('picking'),
      t.Literal('packing'),
      t.Literal('complete'),
    ]),
  ),
  picker_id: t.Optional(t.Numeric({ description: 'Column filter by assigned picker' })),
});

export const WaveWindowsQueryDTO = t.Object({
  carrier_id: t.Optional(t.Numeric()),
  is_active: t.Optional(t.Boolean()),
});

// ── Routing Strategy (§7) ─────────────────────────────────────────────────────

// Loose on purpose: the service validates per strategy_type and returns 422 with
// a per-field errors[] (api-spec-supervisor.md §7.3).
export const SaveRoutingDTO = t.Object({
  strategy_type: t.Optional(
    t.Union([t.Literal('s_shape'), t.Literal('aco'), t.Literal('tsp')], { examples: ['aco'] }),
  ),
  sshape_traversal_direction: t.Optional(
    t.Union([t.Literal('left_right'), t.Literal('right_left')]),
  ),
  aco_ants: t.Optional(t.Numeric({ examples: [40] })),
  aco_iterations: t.Optional(t.Numeric({ examples: [250] })),
  aco_evaporation: t.Optional(t.Numeric({ examples: [0.3] })),
  tsp_time_budget_ms: t.Optional(t.Numeric({ examples: [1500] })),
});

// ── Manifests (§8) ────────────────────────────────────────────────────────────

export const ManifestsQueryDTO = t.Object({
  manifest_date: t.Optional(t.String({ description: 'Defaults to today (YYYY-MM-DD)' })),
  carrier_id: t.Optional(t.Numeric()),
});

export const BuildManifestDTO = t.Object({
  carrier_id: t.Optional(t.Numeric({ examples: [1] })),
  manifest_date: t.Optional(t.String({ examples: ['2026-06-18'] })),
});

export const ManifestIdParamDTO = t.Object({
  manifest_id: t.Numeric({ examples: [1] }),
});

// ── Master Data (§9) ──────────────────────────────────────────────────────────

export const MasterDataQueryDTO = t.Object({
  q: t.Optional(t.String({ description: 'Free-text filter' })),
  page: t.Optional(t.Numeric({ minimum: 1, default: 1 })),
  page_size: t.Optional(t.Numeric({ minimum: 1, maximum: 100, default: 25 })),
});

// ── Selected response DTOs (the simple, fixed-shape ones) ─────────────────────

export const KpisResponseDTO = t.Object({
  as_of: t.String(),
  tiles: t.Object({
    orders_today: t.Integer(),
    waves_in_flight: t.Integer(),
    tours_in_progress: t.Integer(),
    packed_cartons: t.Integer(),
    ready_to_dispatch: t.Integer(),
  }),
});

export const NavigationResponseDTO = t.Object({
  user_id: t.Integer(),
  display_name: t.String(),
  roles: t.Array(t.String()),
  navigation: t.Array(t.Any()),
});

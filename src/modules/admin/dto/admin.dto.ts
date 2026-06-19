// TypeBox schemas — request validation + Swagger docs (DESIGN_PATTERN.md §1).
import { t } from 'elysia';

// ── Requests ────────────────────────────────────────────────────────────────

// Fields are loose on purpose: the service owns validation so it can return a
// 422 VALIDATION_ERROR carrying one entry per failing field (api-spec-admin.md §4).
export const CreateOrderDTO = t.Object({
  customer: t.Optional(
    t.Object({
      customer_name: t.Optional(t.String({ examples: ['Somchai Prasert'] })),
      phone: t.Optional(t.String({ examples: ['0812345678'] })),
      email: t.Optional(t.String({ examples: ['somchai@example.com'] })),
    }),
  ),
  shipping_address: t.Optional(
    t.String({ examples: ['199/22 Sukhumvit Rd, Khlong Toei, Bangkok 10110'] }),
  ),
  carrier_id: t.Optional(t.Integer({ description: 'Active carrier_id from GET /admin/carriers', examples: [1] })),
  payment_method: t.Optional(t.String({ description: 'credit_card | bank_transfer | cod', examples: ['cod'] })),
  payment_status: t.Optional(t.String({ description: 'paid | cod', examples: ['cod'] })),
  lines: t.Optional(
    t.Array(
      t.Object({
        isbn13: t.Optional(t.String({ examples: ['9780132350884'] })),
        qty: t.Optional(t.Integer({ examples: [2] })),
      }),
      { description: 'At least one order line (AC 3)' },
    ),
  ),
});
export type CreateOrderType = typeof CreateOrderDTO.static;

export const IsbnParamDTO = t.Object({
  isbn13: t.String({ description: 'Checksum-valid ISBN-13', examples: ['9780132350884'] }),
});

// GET /admin/orders — Orders list search/filter bar (api-spec-admin.md §3.4).
// Loose like the create DTO: the service validates dates and returns 422 on bad input.
export const ListOrdersQueryDTO = t.Object({
  q: t.Optional(t.String({ description: 'Partial, case-insensitive customer-name match', examples: ['somchai'] })),
  created_from: t.Optional(
    t.String({ description: 'Created date lower bound (inclusive), YYYY-MM-DD or ISO 8601', examples: ['2026-05-01'] }),
  ),
  created_to: t.Optional(
    t.String({ description: 'Created date upper bound (inclusive), YYYY-MM-DD or ISO 8601', examples: ['2026-05-17'] }),
  ),
  status: t.Optional(t.String({ description: 'Optional order status filter', examples: ['released'] })),
  page: t.Optional(t.Numeric({ description: '1-based page number', examples: [1] })),
  limit: t.Optional(t.Numeric({ description: 'Page size (default 20, max 100)', examples: [20] })),
});
export type ListOrdersQueryType = typeof ListOrdersQueryDTO.static;

// ── Responses ────────────────────────────────────────────────────────────────

export const CarrierDTO = t.Object({
  carrier_id: t.String(),
  carrier_code: t.String(),
  carrier_name: t.String(),
});

export const CarriersResponseDTO = t.Object({
  carriers: t.Array(CarrierDTO),
});

export const BookResponseDTO = t.Object({
  isbn13: t.String(),
  title: t.String(),
  unit_price: t.String(),
  is_active: t.Boolean(),
});

export const OrderLineDTO = t.Object({
  order_line_id: t.String(),
  line_number: t.Integer(),
  isbn13: t.String(),
  title: t.String(),
  unit_price: t.String(),
  qty: t.Integer(),
  line_subtotal: t.String(),
  status: t.String(),
});

export const CreateOrderResponseDTO = t.Object({
  order_id: t.String(),
  order_number: t.String(),
  status: t.String(),
  sales_channel: t.String(),
  customer: t.Object({
    customer_id: t.String(),
    customer_name: t.String(),
    phone: t.String(),
    email: t.Union([t.String(), t.Null()]),
  }),
  shipping_address: t.String(),
  carrier_id: t.String(),
  payment_method: t.String(),
  payment_status: t.String(),
  line_count: t.Integer(),
  order_total: t.String(),
  lines: t.Array(OrderLineDTO),
  released_at: t.String(),
  created_by: t.String(),
  created_at: t.String(),
});

// One row of the Orders list screen (api-spec-admin.md §3.4).
export const OrderListItemDTO = t.Object({
  order_id: t.String(),
  order_number: t.String(),
  customer_name: t.String(),
  carrier_name: t.String(),
  status: t.String(),
  line_count: t.Integer(),
  order_total: t.String(),
  created_at: t.String(),
});

export const ListOrdersResponseDTO = t.Object({
  data: t.Array(OrderListItemDTO),
  page: t.Integer(),
  limit: t.Integer(),
  total: t.Integer(),
});

// Routes + validation only — business logic lives in AdminService (DESIGN_PATTERN.md §3).
import { Elysia } from 'elysia';
import { AuthService } from '../auth/services/auth.service';
import { AdminService } from './services/admin.service';
import {
  CreateOrderDTO,
  IsbnParamDTO,
  CarriersResponseDTO,
  BookResponseDTO,
  CreateOrderResponseDTO,
  ListOrdersQueryDTO,
  ListOrdersResponseDTO,
} from './dto/admin.dto';

const authService = new AuthService();
const adminService = new AdminService();

type Headers = Record<string, string | undefined>;

const bearer = (headers: Headers): string | null => {
  const h = headers['authorization'] ?? headers['Authorization'];
  if (!h) return null;
  const [scheme, token] = h.split(' ');
  return scheme && scheme.toLowerCase() === 'bearer' ? (token ?? null) : null;
};

const TAG = 'Admin';
const secured = { security: [{ bearerAuth: [] }] };

export const adminController = new Elysia({ prefix: '/api/v1/admin' })
  // Every endpoint requires a valid Bearer session; role gate is enforced in the service.
  .resolve(({ headers }) => {
    const { session, user } = authService.resolveSession(bearer(headers));
    return { session, user };
  })

  .get('/carriers', (ctx) => adminService.getCarriers(ctx), {
    response: { 200: CarriersResponseDTO },
    detail: {
      tags: [TAG],
      summary: 'List active carriers',
      description: 'Active carriers for the Add Order carrier dropdown. Admin role required.',
      ...secured,
    },
  })

  .get('/books/:isbn13', ({ params: { isbn13 }, session, user }) =>
    adminService.getBook({ session, user }, isbn13), {
    params: IsbnParamDTO,
    response: { 200: BookResponseDTO },
    detail: {
      tags: [TAG],
      summary: 'Look up a catalog title by ISBN-13',
      description: 'Auto-fills order-line title and unit price. Admin role required (AC 4).',
      ...secured,
    },
  })

  .get('/orders', ({ query, session, user }) =>
    adminService.listOrders({ session, user }, query), {
    query: ListOrdersQueryDTO,
    response: { 200: ListOrdersResponseDTO },
    detail: {
      tags: [TAG],
      summary: 'List orders for the Orders inbox',
      description:
        'Lists persisted orders for the Orders list screen with optional customer-name search and ' +
        'created-date range. This is the reload path so created orders persist across logout/refresh. ' +
        'Admin role required (§3.4).',
      ...secured,
    },
  })

  .post('/orders', ({ body, session, user }) =>
    adminService.createOrder({ session, user }, body), {
    body: CreateOrderDTO,
    response: { 201: CreateOrderResponseDTO },
    detail: {
      tags: [TAG],
      summary: 'Create a manual order',
      description:
        'Validates the form, persists the order and its lines in `released` status, writes an ' +
        '`order_created` audit row, and surfaces the order to the Supervisor inbox. Admin role required (AC 3/6/9).',
      ...secured,
    },
    afterHandle({ set }) {
      set.status = 201;
    },
  });

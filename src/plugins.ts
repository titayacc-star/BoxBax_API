// Global plugins: CORS + Swagger (DESIGN_PATTERN.md §4).
import { Elysia } from 'elysia';
import { cors } from '@elysiajs/cors';
import { swagger } from '@elysiajs/swagger';

export const globalPlugins = new Elysia()
  .use(cors())
  .use(
    swagger({
      path: '/swagger',
      documentation: {
        info: {
          title: 'Warehouse API',
          version: '1.0.0',
          description:
            'Phase 1 — Login, Admin Manual Order Entry & Supervisor Console (ElysiaJS + SQLite). All endpoints are under `/api/v1`.',
        },
        tags: [
          { name: 'Auth', description: 'Login, role selection, session management, navigation' },
          { name: 'Admin', description: 'Manual Order Entry — carriers, catalog lookup, create order' },
          { name: 'Dashboard', description: 'Daily Operations KPI tiles' },
          { name: 'Supervisor · Orders', description: 'Orders Inbox + read-only Order Detail' },
          { name: 'Supervisor · Waves', description: 'Wave Builder, Approve/Reject, Detail, Board, Wave Windows' },
          { name: 'Supervisor · Routing', description: 'Routing Strategy selection and tuning' },
          { name: 'Supervisor · Shipping', description: 'Daily Manifest build and sign-off' },
          { name: 'Supervisor · Master Data', description: 'Read-only Books, Shelves, Cartons, Totes + reference data' },
        ],
        components: {
          securitySchemes: {
            bearerAuth: {
              type: 'http',
              scheme: 'bearer',
              description: 'session_id returned by POST /auth/login',
            },
          },
        },
      },
    }),
  );

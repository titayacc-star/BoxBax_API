// Entry point (DESIGN_PATTERN.md §5): global plugins → modules → listen.
import { Elysia } from 'elysia';
import { node } from '@elysiajs/node';
import { env } from './config/environment';
import { migrate } from './db/index';
import { ApiError, errorBody } from './lib/errors';
import { globalPlugins } from './plugins';
import { authController } from './modules/auth/auth.controller';
import { adminController } from './modules/admin/admin.controller';
import { supervisorController } from './modules/supervisor/supervisor.controller';

// Ensure tables exist before serving (safe if seed already ran).
console.log(`[startup] Running database migration (db: ${env.DB_PATH})...`);
migrate();
console.log('[startup] Migration complete.');

export const app = new Elysia({ adapter: node() })
  // Global error mapper → standard error envelope (api-spec-login.md §4).
  .onError(({ error, code, set }) => {
    if (error instanceof ApiError) {
      set.status = error.status;
      return errorBody(error.code, error.message, error.field, error.errors);
    }
    // Elysia body validation failure.
    if (code === 'VALIDATION') {
      set.status = 400;
      return errorBody('VALIDATION_ERROR', 'Required field missing or malformed.');
    }
    if (code === 'NOT_FOUND') {
      set.status = 404;
      return { error: { code: 'NOT_FOUND', message: 'Resource not found.' } };
    }
    set.status = 500;
    console.error('[unhandled]', error);
    return { error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' } };
  })
  .use(globalPlugins) // 1. Global middleware / plugins (CORS, Swagger)
  .get('/health', () => ({ status: 'ok', module: 'login', ts: new Date().toISOString() }), {
    detail: { tags: ['System'], summary: 'Health check' },
  })
  .use(authController) // 2. API routes (modules)
  .use(adminController) // Admin — Manual Order Entry (api-spec-admin.md)
  .use(supervisorController); // Supervisor Console (api-spec-supervisor.md)

// Only listen when run directly (so tests can import `app` without binding a port).
if (process.argv[1] && /index\.(ts|js)$/.test(process.argv[1])) {
  const startedAt = new Date();
  app.listen(env.PORT, () => {
    console.log('');
    console.log('🦊 💕 Warehouse Login API started');
    console.log(`   Started at:   ${startedAt.toISOString()}`);
    console.log(`   Environment:  ${process.env.NODE_ENV || 'development'}`);
    console.log(`   Node version: ${process.version}`);
    console.log(`   URL:          http://localhost:${env.PORT}`);
    console.log(`   Base path:    /api/v1`);
    console.log(`   Health check: http://localhost:${env.PORT}/health`);
    console.log(`   Swagger UI:   http://localhost:${env.PORT}/swagger`);
    console.log(`   Database:     ${env.DB_PATH}`);
    console.log(`   Session TTL:  ${env.SESSION_TTL_HOURS}h`);
    console.log('');
  });
}

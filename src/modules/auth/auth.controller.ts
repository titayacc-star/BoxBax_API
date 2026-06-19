// Routes + validation only — business logic lives in AuthService (DESIGN_PATTERN.md §3).
import { Elysia } from 'elysia';
import { AuthService } from './services/auth.service';
import {
  LoginDTO,
  SelectRoleDTO,
  LoginResponseDTO,
  RolesResponseDTO,
  SelectRoleResponseDTO,
  SwitchRoleResponseDTO,
  LogoutResponseDTO,
  SessionStateResponseDTO,
} from './dto/auth.dto';

const authService = new AuthService();

type Headers = Record<string, string | undefined>;

const bearer = (headers: Headers): string | null => {
  const h = headers['authorization'] ?? headers['Authorization'];
  if (!h) return null;
  const [scheme, token] = h.split(' ');
  return scheme && scheme.toLowerCase() === 'bearer' ? (token ?? null) : null;
};

const vpnVerified = (headers: Headers): boolean =>
  String(headers['x-vpn-verified'] ?? headers['X-VPN-Verified'] ?? '').toLowerCase() === 'true';

const TAG = 'Auth';
const secured = { security: [{ bearerAuth: [] }] };

export const authController = new Elysia({ prefix: '/api/v1/auth' })
  // POST /auth/login — public, VPN-gated
  .post('/login', ({ body, headers }) => authService.login(body, vpnVerified(headers)), {
    body: LoginDTO,
    response: { 200: LoginResponseDTO },
    detail: {
      tags: [TAG],
      summary: 'Login with AD credentials',
      description:
        'VPN-gated (send `X-VPN-Verified: true`). Optional device binding via `device_code`. Returns a session token and the assigned role cards.',
    },
  })

  // Everything below requires a valid Bearer session; resolve it once.
  .resolve(({ headers }) => {
    const { session, user } = authService.resolveSession(bearer(headers));
    return { session, user };
  })

  .get('/roles', ({ session, user }) => authService.getRoles({ session, user }), {
    response: { 200: RolesResponseDTO },
    detail: { tags: [TAG], summary: 'List assigned roles', ...secured },
  })

  .post(
    '/select-role',
    ({ session, user, body }) => authService.selectRole({ session, user }, body),
    {
      body: SelectRoleDTO,
      response: { 200: SelectRoleResponseDTO },
      detail: { tags: [TAG], summary: 'Select active role', ...secured },
    },
  )

  .post('/switch-role', ({ session, user }) => authService.switchRole({ session, user }), {
    response: { 200: SwitchRoleResponseDTO },
    detail: { tags: [TAG], summary: 'Clear active role (back to role picker)', ...secured },
  })

  .post('/logout', ({ session, user }) => authService.logout({ session, user }), {
    response: { 200: LogoutResponseDTO },
    detail: { tags: [TAG], summary: 'Logout and invalidate session', ...secured },
  })

  .get('/session', ({ session, user }) => authService.sessionState({ session, user }), {
    response: { 200: SessionStateResponseDTO },
    detail: { tags: [TAG], summary: 'Current session state (route guard)', ...secured },
  });

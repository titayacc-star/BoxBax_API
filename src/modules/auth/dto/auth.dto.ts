// TypeBox schemas — request validation + Swagger docs (DESIGN_PATTERN.md §1).
import { t } from 'elysia';

// ── Requests ────────────────────────────────────────────────────────────────

export const LoginDTO = t.Object({
  username: t.Optional(t.String({ description: 'AD username', examples: ['jdoe'] })),
  password: t.Optional(t.String({ examples: ['Password123!'] })),
  device_code: t.Optional(t.String({ description: 'Optional device binding', examples: ['HH-014'] })),
});
export type LoginType = typeof LoginDTO.static;

export const SelectRoleDTO = t.Object({
  role_code: t.Optional(t.String({ examples: ['picker'] })),
});
export type SelectRoleType = typeof SelectRoleDTO.static;

// ── Shared response fragments ───────────────────────────────────────────────

export const RoleCardDTO = t.Object({
  role_code: t.String(),
  role_name: t.String(),
  description: t.Optional(t.Union([t.String(), t.Null()])),
});

export const SurfaceDTO = t.Object({
  surface: t.String(),
  path: t.String(),
});

export const ErrorEnvelopeDTO = t.Object(
  {
    error: t.Object({
      code: t.String(),
      message: t.String(),
      field: t.Optional(t.String()),
    }),
  },
  { description: 'Standard error envelope (api-spec-login.md §4)' },
);

// ── Responses ───────────────────────────────────────────────────────────────

export const LoginResponseDTO = t.Object({
  session_id: t.String(),
  expires_at: t.String(),
  user: t.Object({
    user_id: t.String(),
    display_name: t.String(),
    ad_username: t.String(),
  }),
  roles: t.Array(RoleCardDTO),
  active_role: t.Null(),
});

export const RolesResponseDTO = t.Object({
  roles: t.Array(RoleCardDTO),
  active_role: t.Union([t.String(), t.Null()]),
});

export const SelectRoleResponseDTO = t.Object({
  active_role: t.String(),
  redirect: SurfaceDTO,
});

export const SwitchRoleResponseDTO = t.Object({
  active_role: t.Null(),
  roles: t.Array(RoleCardDTO),
});

export const LogoutResponseDTO = t.Object({
  redirect: SurfaceDTO,
});

export const SessionStateResponseDTO = t.Object({
  session_id: t.String(),
  user: t.Object({ user_id: t.String(), display_name: t.String() }),
  active_role: t.Union([t.String(), t.Null()]),
  vpn_verified: t.Boolean(),
  status: t.String(),
  expires_at: t.Union([t.String(), t.Null()]),
});

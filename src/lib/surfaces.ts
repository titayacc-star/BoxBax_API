// Role → destination surface map (api-spec-login.md §3.3).
export interface Surface {
  surface: string;
  path: string;
}

export const SURFACE_MAP: Record<string, Surface> = {
  picker:     { surface: 'picker_handheld_home',         path: '/picker/home' },
  packer:     { surface: 'packer_mobile_home',           path: '/packer/home' },
  supervisor: { surface: 'supervisor_console_dashboard', path: '/supervisor/dashboard' },
  admin:      { surface: 'admin_console',                path: '/admin' },
};

export const ROLE_CODES = ['picker', 'packer', 'supervisor', 'admin'] as const;
export type RoleCode = (typeof ROLE_CODES)[number];

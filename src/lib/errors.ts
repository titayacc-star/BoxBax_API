// Standard error envelope (api-spec-login.md §4, api-spec-admin.md §4).
export const ERRORS = {
  VALIDATION_ERROR:      { status: 400, message: 'Required field missing or malformed.' },
  INVALID_CREDENTIALS:   { status: 401, message: 'Username or password is incorrect.' },
  SESSION_INVALID:       { status: 401, message: 'Your session is invalid or has expired. Please sign in again.' },
  VPN_REQUIRED:          { status: 403, message: 'Active VPN connection not detected. Connect to the warehouse network and try again.' },
  DEVICE_NOT_REGISTERED: { status: 403, message: 'This device is not registered or has been retired.' },
  ROLE_NOT_ASSIGNED:     { status: 403, message: 'The selected role is not assigned to your account.' },
  FORBIDDEN_ROLE:        { status: 403, message: 'You do not have permission to perform this action.' },
  ISBN_NOT_FOUND:        { status: 404, message: 'ISBN not found in catalog.' },
  // ── Supervisor module (api-spec-supervisor.md §10.1) ──────────────────────
  NOT_FOUND:              { status: 404, message: 'Resource not found.' },
  METHOD_NOT_ALLOWED:     { status: 405, message: 'This resource is read-only in Phase 1.' },
  ORDER_NOT_FOUND:        { status: 404, message: 'Order not found or not Phase-1-visible.' },
  WAVE_NOT_FOUND:         { status: 404, message: 'Wave not found.' },
  WAVE_NOT_BUILDING:      { status: 409, message: 'Wave cannot be modified because it is not in the building state.' },
  WAVE_ALREADY_APPROVED:  { status: 409, message: 'Wave is already approved and cannot be rejected.' },
  ORDER_ALREADY_WAVED:    { status: 409, message: 'One or more orders are no longer released (already waved).' },
  MANIFEST_NOT_FOUND:     { status: 404, message: 'Manifest not found.' },
  MANIFEST_ALREADY_SIGNED:{ status: 409, message: 'A signed manifest already exists for this carrier and date.' },
  MANIFEST_NOT_BUILDING:  { status: 409, message: 'Manifest is not in the building state.' },
  MANIFEST_EMPTY:         { status: 422, message: 'No packed shipments to aggregate for this carrier.' },
} as const;

export type ErrorCode = keyof typeof ERRORS;

/** One per failing field, for inline display (api-spec-admin.md §4). */
export interface FieldError {
  field: string;
  message: string;
}

export interface ErrorBody {
  error: { code: string; message: string; field?: string; errors?: FieldError[] };
}

export interface ApiErrorOpts {
  message?: string;
  field?: string;
  /** Override the default HTTP status for this code (e.g. VALIDATION_ERROR → 422 on create). */
  status?: number;
  /** Per-field error list for validation failures. */
  errors?: FieldError[];
}

/** Thrown anywhere in a handler; caught by the global onError mapper. */
export class ApiError extends Error {
  code: ErrorCode;
  status: number;
  field?: string;
  errors?: FieldError[];

  constructor(code: ErrorCode, opts: ApiErrorOpts = {}) {
    const def = ERRORS[code] ?? { status: 400, message: 'Request could not be processed.' };
    super(opts.message || def.message);
    this.code = code;
    this.status = opts.status ?? def.status;
    this.field = opts.field;
    this.errors = opts.errors;
  }
}

export function errorBody(
  code: string,
  message?: string,
  field?: string,
  errors?: FieldError[],
): ErrorBody {
  const def = ERRORS[code as ErrorCode];
  const body: ErrorBody = { error: { code, message: message || def?.message || 'Error' } };
  if (field) body.error.field = field;
  if (errors && errors.length) body.error.errors = errors;
  return body;
}

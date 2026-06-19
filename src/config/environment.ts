// Centralised environment variables (DESIGN_PATTERN.md §config).
export const env = {
  PORT: Number(process.env.PORT || 3000),
  DB_PATH: process.env.DB_PATH || './data/warehouse.db',
  /** Session lifetime in hours (token issued at login). */
  SESSION_TTL_HOURS: Number(process.env.SESSION_TTL_HOURS || 8),
} as const;

// ISBN-13 validation (api-spec-admin.md §3.2 — checksum-valid ISBN-13).

/** True when the value is 13 digits with a valid ISBN-13 check digit. */
export function isValidIsbn13(value: string | null | undefined): boolean {
  if (!value || !/^\d{13}$/.test(value)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const digit = value.charCodeAt(i) - 48; // '0' = 48
    sum += i % 2 === 0 ? digit : digit * 3;
  }
  const check = (10 - (sum % 10)) % 10;
  return check === value.charCodeAt(12) - 48;
}

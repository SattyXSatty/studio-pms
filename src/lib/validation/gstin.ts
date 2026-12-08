/**
 * 15-character Indian GSTIN format validator (optional field).
 * Format: 2 digits state code + 5 uppercase letters + 4 digits + 1 uppercase letter + 1 alphanumeric (1-9/A-Z) + 'Z' + 1 checksum alphanumeric.
 */
export const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export const GSTIN_ERROR_MESSAGE =
  "Enter a valid 15-character Indian GSTIN (e.g. 27AABCL1234F1Z5) or leave blank.";

export function validateOptionalGstin(
  raw: string | null | undefined
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined) return { ok: true, value: null };
  const trimmed = raw.trim().toUpperCase();
  if (!trimmed) return { ok: true, value: null };
  if (!GSTIN_REGEX.test(trimmed)) {
    return { ok: false, error: GSTIN_ERROR_MESSAGE };
  }
  return { ok: true, value: trimmed };
}

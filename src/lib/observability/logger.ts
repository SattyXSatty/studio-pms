/**
 * Structured log redactor (PRD §13, M9).
 * Strips credentials, session/magic-link tokens, cookies, client-private drafts, and PII
 * before emitting JSON logs.
 */

const SENSITIVE_KEY_PATTERN =
  /^(authorization|cookie|set-cookie|token|tokenhash|session|sessiontoken|password|secret|draftbody|private_draft|phone|email)$/i;

export function redactForLogs(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value === "string") {
    // Scrub bearer tokens or magic-link query tokens embedded in strings
    return value
      .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, "$1[REDACTED]")
      .replace(/([?&](?:token|sig|session)=)[^&\s]+/gi, "$1[REDACTED]");
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactForLogs(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactForLogs(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export function formatRedactedLog(level: "info" | "warn" | "error", event: string, meta?: Record<string, unknown>): string {
  return JSON.stringify({
    ts: new Date().toISOString(),
    level,
    event,
    ...(meta ? { meta: redactForLogs(meta) } : {}),
  });
}

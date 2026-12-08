/**
 * Validates internal return routes after magic-link or Google sign-in.
 * Blocks open redirects (protocol-relative //, absolute URLs, backslash tricks, control chars).
 */
const ALLOWED_PREFIXES = ["/projects", "/revenue", "/admin"];

export function sanitizeReturnRoute(raw: string | null | undefined, fallback = "/projects"): string {
  if (!raw || typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/")) return fallback;
  if (trimmed.startsWith("//") || trimmed.includes("\\") || /[\r\n\0]/.test(trimmed)) {
    return fallback;
  }
  try {
    const parsed = new URL(trimmed, "http://pipeline.local");
    if (parsed.origin !== "http://pipeline.local") return fallback;
    const pathname = parsed.pathname;
    if (!ALLOWED_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))) {
      return fallback;
    }
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return fallback;
  }
}

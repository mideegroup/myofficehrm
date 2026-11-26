/**
 * `originalName` is display-only EVERYWHERE (07 §5) — it may appear in
 * exactly one transport place: `Content-Disposition` on the download,
 * and only SANITIZED (never raw: CR/LF injection, path separators,
 * quotes, and control bytes are stripped). Logs and storage keys never
 * carry it.
 */

/** Strip to a printable-ASCII fallback for `filename="…"` — drops
 *  quotes, backslashes, separators, and all control characters. */
function asciiFallback(name: string): string {
  const cleaned = name
    .split("/")
    .pop()!
    .split("\\")
    .pop()!
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/["\\]/g, "_")
    .trim();
  return cleaned === "" ? "download" : cleaned.slice(0, 180);
}

/**
 * RFC 6266/5987 disposition for a download — `attachment` (never
 * inline-rendered; `X-Content-Type-Options: nosniff` rides beside it
 * on the response) with both an ASCII `filename=` fallback and a
 * UTF-8 `filename*=` for the display-accurate name.
 */
export function contentDisposition(originalName: string): string {
  const fallback = asciiFallback(originalName);
  const encoded = encodeURIComponent(originalName)
    // RFC 5987 attr-char set — encodeURIComponent leaves these literal.
    .replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

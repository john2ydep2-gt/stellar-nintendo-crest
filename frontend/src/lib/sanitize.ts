/**
 * Sanitization utilities for user-supplied content.
 */

export const MARKET_TITLE_MAX_LENGTH = 160;

export const MARKET_DESCRIPTION_MAX_LENGTH = 1000;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntitiesOnce(input: string): string {
  return input.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity[0] === "#") {
      const isHex = entity[1] === "x" || entity[1] === "X";
      const code = parseInt(entity.slice(isHex ? 2 : 1), isHex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return "";
      try {
        return String.fromCodePoint(code);
      } catch {
        return "";
      }
    }
    const named = NAMED_ENTITIES[entity.toLowerCase()];
    return named !== undefined ? named : match;
  });
}

/**
 * Strip HTML from a string. Entities are decoded first (iteratively, so
 * double-encoded payloads like `&amp;lt;script&amp;gt;` cannot smuggle tags
 * past the sanitizer), then tags and stray angle brackets are removed.
 */
export function stripHtml(input: string): string {
  if (!input) return "";

  // Remove null bytes and control characters that can be used for injection.
  let value = input.replace(/\u0000/g, "");

  // Decode entities until convergence (bounded to avoid pathological input).
  for (let i = 0; i < 5; i++) {
    const decoded = decodeEntitiesOnce(value);
    if (decoded === value) break;
    value = decoded;
  }

  // Strip tags (including malformed/unclosed ones) and any remaining angle brackets.
  value = value.replace(/<[^>]*>?/g, "");
  value = value.replace(/[<>]/g, "");

  return value.trim();
}

export function sanitizeMarketTitle(input: string): string {
  return stripHtml(input).slice(0, MARKET_TITLE_MAX_LENGTH);
}

export function sanitizeMarketDescription(input: string): string {
  return stripHtml(input).slice(0, MARKET_DESCRIPTION_MAX_LENGTH);
}

/**
 * Sanitize an evidence URL. Only http(s) URLs are allowed; anything else
 * (including `javascript:` and `data:` schemes) is rejected.
 */
export function sanitizeEvidenceUrl(input: string): string {
  const cleaned = stripHtml(input).replace(/\s+/g, "");
  if (!cleaned) return "";
  try {
    const url = new URL(cleaned);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return url.toString();
    }
  } catch {
    // fall through
  }
  return "";
}

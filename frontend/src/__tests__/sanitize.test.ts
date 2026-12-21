import {
  stripHtml,
  sanitizeMarketTitle,
  sanitizeEvidenceUrl,
  MARKET_TITLE_MAX_LENGTH,
} from "@/lib/sanitize";

describe("stripHtml", () => {
  it("strips single-encoded tag payloads", () => {
    const result = stripHtml("&lt;img src=x onerror=alert(1)&gt;");
    expect(result).not.toMatch(/[<>]/);
    expect(result).not.toContain("onerror");
  });

  it("strips double-encoded tag payloads", () => {
    const result = stripHtml("&amp;lt;script&amp;gt;alert(1)&amp;lt;/script&amp;gt;");
    expect(result).not.toMatch(/[<>]/);
    expect(result).not.toContain("script");
  });

  it("handles malformed unclosed tags", () => {
    const result = stripHtml("<img src=x onerror=alert(1)");
    expect(result).not.toMatch(/[<>]/);
  });

  it("removes null-byte injection", () => {
    const result = stripHtml("safe\u0000<script>alert(1)</script>");
    expect(result).not.toContain("\u0000");
    expect(result).not.toMatch(/[<>]/);
  });
});

describe("sanitizeMarketTitle", () => {
  it("enforces MARKET_TITLE_MAX_LENGTH", () => {
    const long = "a".repeat(MARKET_TITLE_MAX_LENGTH + 50);
    expect(sanitizeMarketTitle(long).length).toBe(MARKET_TITLE_MAX_LENGTH);
  });
});

describe("sanitizeEvidenceUrl", () => {
  it("rejects javascript: URLs", () => {
    expect(sanitizeEvidenceUrl("javascript:alert(1)")).toBe("");
  });

  it("allows http(s) URLs", () => {
    expect(sanitizeEvidenceUrl("https://example.com/a.png")).toBe(
      "https://example.com/a.png"
    );
  });
});

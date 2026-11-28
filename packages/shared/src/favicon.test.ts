import { describe, expect, it } from "@effect/vitest";

import { faviconUrlForOrigin, toolActivityFaviconUrl, toolActivityLogoUrl } from "./favicon.ts";

describe("faviconUrlForOrigin", () => {
  // Fork: no Google favicon lookup, even for a public host.
  it("never builds a third-party favicon URL", () => {
    expect(faviconUrlForOrigin("https://github.com:8443/pingdotgg/t3code?private=query", 64)).toBe(
      null,
    );
  });

  // regression: #5838 no favicon request for missing or non-http origins
  it.each([null, "invalid URL", "file:///tmp/private"])(
    "rejects an invalid or unsupported origin %s",
    (origin) => {
      expect(faviconUrlForOrigin(origin)).toBeNull();
    },
  );
});

describe("toolActivityFaviconUrl", () => {
  it("never fetches a linked origin's favicon or GitHub's asset CDN", () => {
    for (const appearance of ["light", "dark"] as const) {
      expect(toolActivityFaviconUrl({ pageUrl: "https://example.com/docs?q=1" }, appearance)).toBe(
        null,
      );
      expect(toolActivityFaviconUrl({ pageUrl: "https://github.com/o/r/pull/1" }, appearance)).toBe(
        null,
      );
    }
  });

  it("shows only inline provider images, never a remote or extension URL", () => {
    const inline = "data:image/png;base64,iVBORw0KGgo=";
    expect(
      toolActivityFaviconUrl({ pageUrl: "https://example.com", faviconUrl: inline }, "light"),
    ).toBe(inline);
    expect(
      toolActivityFaviconUrl(
        { pageUrl: "https://example.com", faviconUrl: "https://example.com/icon.png" },
        "light",
      ),
    ).toBeNull();
    expect(
      toolActivityFaviconUrl(
        { pageUrl: "https://example.com", faviconUrl: "chrome-extension://example/_favicon/" },
        "dark",
      ),
    ).toBeNull();
  });
});

describe("toolActivityLogoUrl", () => {
  // Fork: a provider's themed tool logo (for example an s2 favicon URL) is never fetched remotely.
  it("shows only an inline themed logo, never a remote URL", () => {
    const inline = "data:image/png;base64,iVBORw0KGgo=";
    const remote = "https://www.google.com/s2/favicons?domain=example.com";
    for (const appearance of ["light", "dark"] as const) {
      expect(toolActivityLogoUrl({ logoUrl: remote, logoUrlDark: remote }, appearance)).toBeNull();
      expect(toolActivityLogoUrl({ logoUrl: inline, logoUrlDark: remote }, appearance)).toBe(
        inline,
      );
    }
    expect(toolActivityLogoUrl({ logoUrl: remote, logoUrlDark: inline }, "dark")).toBe(inline);
    expect(toolActivityLogoUrl({ logoUrl: remote, logoUrlDark: inline }, "light")).toBeNull();
  });
});

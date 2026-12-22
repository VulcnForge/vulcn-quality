import { describe, expect, it } from "vitest";
import { REGISTERABLE_WEB_SURFACES, webSurfacesForTier } from "./checks";

describe("runner tier composition", () => {
  it("tier 0 wires web-smoke + hygiene", () => {
    expect(webSurfacesForTier(0)).toEqual(["web-smoke", "hygiene"]);
  });

  it("tiers 1 and 2 wire web-smoke + hygiene", () => {
    expect(webSurfacesForTier(1)).toEqual(["web-smoke", "hygiene"]);
    expect(webSurfacesForTier(2)).toEqual(["web-smoke", "hygiene"]);
  });

  it("tier 2 is cumulative over tier 1's registerable web surfaces", () => {
    for (const s of webSurfacesForTier(1)) {
      expect(webSurfacesForTier(2)).toContain(s);
    }
  });

  it("web composition never returns a non-Playwright surface", () => {
    const all = new Set(
      ([0, 1, 2] as const).flatMap((t) => webSurfacesForTier(t)),
    );
    for (const s of all) expect(REGISTERABLE_WEB_SURFACES).toContain(s);
    expect(all.has("worker-contract")).toBe(false);
  });
});

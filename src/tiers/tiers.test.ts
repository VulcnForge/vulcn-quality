import { describe, expect, it } from "vitest";
import {
  BLOCKING_SURFACES,
  blockingSurfacesForTier,
  FLOOR_TIER,
  FLOOR_WEB_SURFACES,
  NIGHTLY_SURFACES,
  REGISTERABLE_WEB_SURFACES,
  surfacesForTier,
  TIER_SURFACES,
  type Tier,
} from "./index";

describe("tiers", () => {
  it("tier 0 is the low-touch site set", () => {
    expect(surfacesForTier(0)).toEqual(["web-smoke", "worker-contract", "hygiene"]);
  });

  it("higher tiers are cumulative supersets", () => {
    const t1 = new Set(surfacesForTier(1));
    const t2 = new Set(surfacesForTier(2));
    for (const s of surfacesForTier(0)) expect(t1.has(s)).toBe(true);
    for (const s of surfacesForTier(1)) expect(t2.has(s)).toBe(true);
  });

  it("nightly surfaces are never in the blocking set", () => {
    for (const s of NIGHTLY_SURFACES) {
      expect(blockingSurfacesForTier(2)).not.toContain(s);
    }
  });

  it("tier 2 adds fan-out-review on top of tier 1", () => {
    expect(surfacesForTier(2)).toContain("fan-out-review");
    expect(TIER_SURFACES[2].length).toBe(TIER_SURFACES[1].length + 1);
  });
});

describe("the floor", () => {
  it("every floor surface blocks a merge", () => {
    for (const s of FLOOR_WEB_SURFACES) expect(BLOCKING_SURFACES.has(s)).toBe(true);
  });

  it("every floor surface is a registerable web surface", () => {
    for (const s of FLOOR_WEB_SURFACES) expect(REGISTERABLE_WEB_SURFACES).toContain(s);
  });

  it("is a subset of every tier above FLOOR_TIER", () => {
    const above = (Object.keys(TIER_SURFACES).map(Number) as Tier[]).filter((t) => t > FLOOR_TIER);
    expect(above.length).toBeGreaterThan(0);
    for (const t of above) {
      for (const s of FLOOR_WEB_SURFACES) expect(surfacesForTier(t)).toContain(s);
    }
  });

  it("is web-smoke + hygiene today", () => {
    expect(FLOOR_WEB_SURFACES).toEqual(["web-smoke", "hygiene"]);
  });
});

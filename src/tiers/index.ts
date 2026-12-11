/**
 * Tier model — which surfaces a project composes at each criticality level.
 * Cumulative: a higher tier is a superset of the one below. Canonical: Forum b96b17c1.
 */

export type Surface =
  | "web-smoke"
  | "worker-contract"
  | "hygiene"
  | "a11y"
  | "visual"
  | "perf"
  | "fan-out-review";

export type Tier = 0 | 1 | 2;

/** Surfaces composed at each tier (cumulative). */
export const TIER_SURFACES: Record<Tier, readonly Surface[]> = {
  0: ["web-smoke", "worker-contract", "hygiene"],
  1: ["web-smoke", "worker-contract", "hygiene", "a11y", "visual", "perf"],
  2: ["web-smoke", "worker-contract", "hygiene", "a11y", "visual", "perf", "fan-out-review"],
};

/** Nightly / report-only surfaces — composed but never block a merge. */
export const NIGHTLY_SURFACES: ReadonlySet<Surface> = new Set<Surface>(["visual", "perf"]);

/**
 * Surfaces that BLOCK a merge when present (deterministic, pre-merge). Everything
 * else in a tier is nightly/advisory. `fan-out-review`'s LLM/vision verdicts are
 * advisory until calibrated, so it is not a hard blocker here.
 */
export const BLOCKING_SURFACES: ReadonlySet<Surface> = new Set<Surface>([
  "web-smoke",
  "worker-contract",
  "hygiene",
  "a11y",
]);

/**
 * Pre-merge, BLOCKING Playwright web surfaces `registerTier` wires today.
 * `visual` is nightly (see REGISTERABLE_NIGHTLY_SURFACES, not pre-merge);
 * `perf` is Lighthouse CI (not a Playwright `test()`); `worker-contract` is
 * consumer-side vitest-pool-workers; `fan-out-review` is manifold-review. All
 * absent so the pre-merge runner never references a surface it shouldn't wire here.
 * Lives here (re-exported by ../runner/checks) so the floor below can derive
 * from it without an import cycle.
 */
export const REGISTERABLE_WEB_SURFACES: readonly Surface[] = ["web-smoke", "hygiene", "a11y"];

/** The tier whose registerable web surfaces form the floor every site runs. */
export const FLOOR_TIER: Tier = 0;

/**
 * The floor: the registerable web surfaces of FLOOR_TIER, derived rather than
 * listed so it cannot drift from the tier model. A site's own gates sit on top
 * of it; a surface joins it only in its own pull request.
 */
export const FLOOR_WEB_SURFACES: readonly Surface[] = TIER_SURFACES[FLOOR_TIER].filter((s) =>
  REGISTERABLE_WEB_SURFACES.includes(s),
);

export function surfacesForTier(tier: Tier): readonly Surface[] {
  return TIER_SURFACES[tier];
}

/** The merge-blocking subset of a tier's surfaces. */
export function blockingSurfacesForTier(tier: Tier): Surface[] {
  return surfacesForTier(tier).filter((s) => BLOCKING_SURFACES.has(s));
}

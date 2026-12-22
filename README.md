# vulcn-quality

Composable, reusable QC **surfaces** + project **tiers** for the Vulcn platform. A project plane composes its quality gate from the same shared surfaces at a tier set by its criticality — not bespoke per project. Services-bucket sibling of `vulcn-render` (a shared library consumed at arm's length).

## Surfaces

| Surface | Checks | Tool |
|---|---|---|
| `web-smoke` | pages 2xx + key elements present | Playwright |
| `worker-contract` | the code we own: auth / fail-closed / schema | vitest-pool-workers + Zod |
| `hygiene` | broken links / console errors / OG+meta / mixed-content | Playwright |

## Tiers

- **Tier 0** — low-touch site: `web-smoke` + `worker-contract` + `hygiene`.
- **Tier 1** — customer-facing product: composes what tier 0 composes.
- **Tier 2** — platform: composes what tier 0 composes.

Merge gate: all three surfaces are deterministic and blocking.

## The floor

The floor is `FLOOR_WEB_SURFACES` at `FLOOR_TIER` (both exported from `src/tiers`): the registerable web surfaces of tier 0, derived from the tier model rather than listed again — `web-smoke` + `hygiene` today. A test holds every floor surface to blocking, deterministic and registerable.

A site runs the floor by calling the reusable workflow with exactly one source:

- `base_url` — a deployed or preview address; or
- `serve_dir`, with an optional `build` — a directory built on the runner (from the repository root) and served on its loopback address, `127.0.0.1`. `build` is one simple command (such as `npm run build`): it runs without a shell, so `&&`, pipes and quoting do not work there; put a compound build in a package script.

Setting neither or both fails the job before any surface runs. A site's own gates stay on top of the floor; the floor never replaces them. A surface joins the floor only in its own pull request, justified by a count of misses or by an existing check in two or more sites.

```yaml
jobs:
  quality:
    uses: VulcnForge/vulcn-quality/.github/workflows/quality.yml@vX.Y.Z
    with:
      tier: 0
      build: npm run build
      serve_dir: dist
```

## Use

A consuming repo adds a thin Playwright spec that imports a surface and feeds it the project's routes:

```ts
import { registerWebSmoke } from "@vulcn/quality/surfaces/web-smoke";

registerWebSmoke({
  baseUrl: process.env.BASE_URL!,
  routes: [{ path: "/", mustContain: ["Example"] }],
});
```

### One-line tier opt-in

Rather than wiring each surface by hand, compose a whole tier in one call with `registerTier`, and adopt it in CI with one caller block.

In the consuming repo, one spec (`quality/tier.spec.ts`):

```ts
import { registerTier } from "@vulcn/quality/runner";

registerTier({
  tier: Number(process.env.QUALITY_TIER ?? 0),
  baseUrl: process.env.BASE_URL!,
  routes: [{ path: "/", mustContain: ["Example"] }],
});
```

…and one caller workflow that runs the tier in CI:

```yaml
# .github/workflows/quality.yml (in the consuming repo)
name: quality
on: [pull_request]
jobs:
  quality:
    uses: VulcnForge/vulcn-quality/.github/workflows/quality.yml@main
    with:
      tier: 0
      base_url: https://staging.example.com
```

`registerTier` composes the built deterministic web surfaces for the tier (web-smoke + hygiene at every tier). worker-contract runs in the consumer's own vitest-pool-workers job.

Status: three surfaces shipped, all pre-merge: `web-smoke` + `hygiene` + `worker-contract`, the tier model, `registerTier`, and the one reusable `quality.yml` workflow. Project adoption is tracked on the `vulcn-quality` Linear project.

Canonical scope + decisions: Forum architecture doc `b96b17c1`.

# Contract — authoring a quality surface

**This is the source of truth** for how a new QC surface ships here. Don't
reconstruct the convention from an exemplar surface — that mechanism is the
ENE-347 failure class (doctrine Forum `0db70efc` P1.1; ticket VLCN-638).
CLAUDE.md §Naming covers identifiers; this doc covers the artifact contract.

## The artifact class

A surface is one folder under `src/surfaces/<name>/` (exemplars: `hygiene`,
`web-smoke`, `worker-contract`) plus its consumer registration and consumption
story:

| Piece            | Where                          | Rule                                                          |
| ---------------- | ------------------------------ | -------------------------------------------------------------- |
| Surface module   | `src/surfaces/<name>/`         | composable; no hidden cross-surface imports                    |
| Registry row     | vulcn-manifold (private)       | REQUIRED, added by its own PR there — the consumer registry is kept in the private vulcn-manifold repository, not here; `status: "active"` only with a VERIFIED consumer (fetch the consuming workflow; never invent one); `"unconsumed"` is the honest empty state |
| Tier wiring      | `src/tiers/`                   | where the surface composes into tier presets                   |
| Consumer surface | consumer repo's CI             | reusable mode (`workflows/quality.yml` workflow_call) or package mode (`@vulcn/quality` git-dep pinned to a TAG) |

**A surface with no registered consumer is mis-homed** (doctrine P2.7): name
the consuming repo + workflow BEFORE building. Don't manufacture surfaces.

## Enforcing CI (what makes this contract real)

`src/surface-parity.test.ts` is the gate here (blocking, under
`manifold-eval`'s node profile): it still blocks a surface without its three
files and its package export, and it fails if a `surfaces.registry.json` is
added back to this public repository. The consumer registry is kept in the
private vulcn-manifold repository, not here. Every night,
vulcn-manifold's nightly verifier reads the registry, re-checks each active row
against the LIVE consumer (reusable-path or package-manifest reference),
auto-PRs broken rows back to `unconsumed` (VLCN-641), and reports a surface of
this repository that has no row. The coverage this repository's test held at
merge is now read nightly there.

## The floor

The floor is `FLOOR_WEB_SURFACES` at `FLOOR_TIER` in `src/tiers/index.ts`, derived from
`TIER_SURFACES` and `REGISTERABLE_WEB_SURFACES` (never listed again). A site
runs it through `quality.yml` with `base_url` (a preview address) or with
`serve_dir` and an optional `build` (a directory built on the runner and
served on its loopback address), exactly one of the two. A site's own gates
stay on top of the floor and are never replaced by it. A surface joins the
floor only in its own pull request, justified by a count of misses or by an
existing check in two or more sites.

## Conventions that bite

- **Consumption pin is the git TAG** (`github:VulcnForge/vulcn-quality#vX.Y.Z`),
  not package.json's version field (it lags; VLCN-613). Cutting a release =
  tag push; consumers bump deliberately.
- **This repo is PUBLIC** (VLCN-602) — no secrets, no client names in
  comments/fixtures; the gate action is fetched via a read-only deploy key
  because public repos can't reference private actions.
- **Heavy execution lives in CONSUMER CI** via the reusable tier workflows
  (`workflows/quality.yml`, `quality-nightly.yml` — workflow_call only,
  never checks here). This repo's own gate stays fast and browser-free.

## Ship loop

1. Slug via `~/projects/vulcn/manifold/bin/next-slug.sh` → branch
   `WO-YYYY-MM-DD-NNN/<kebab-slug>`.
2. Author surface (+ tier wiring) in one PR here; add its registry row in
   vulcn-manifold by its own PR there. Pre-push:
   `npm run lint && npm run typecheck && npm test` (parity test must pass).
3. PR → `manifold-eval` green → trio verdict → self-merge on green.
4. Live pass: the consumer's workflow RUNNING the surface (or resolving the
   package) is the boundary — cite the consumer run, not this repo's CI.

Pointer: repo `CLAUDE.md` → this file. Fleet gate model: vulcn-manifold
`docs/contracts/fleet-ci.md`.

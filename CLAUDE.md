# Vulcn Quality — Agent Context

> **v3 shared library** (services bucket, sibling of `vulcn-render`) — NOT a deployed
> service. No Supabase, no Edge Functions, no Deno runtime: this is an npm/Node
> repo (vitest + eslint + tsc). Deno is used only by CI's format step, at the
> fleet's Deno pin copied by hand (see `CI checks`).
> Canonical scope + decisions: Forum architecture doc `b96b17c1`; build-fidelity
> doctrine: Forum doc `0db70efc`. This file is agent context for the `quality`
> repo specifically.

## What this repo is

Quality plane — composable, reusable QC **surfaces** + project **tiers**. A project
plane composes its quality gate from these shared surfaces at a tier set by its
criticality, instead of bespoke per-project QC.

- **Surfaces** (`src/surfaces/<name>/`): `web-smoke`, `hygiene`,
  `worker-contract` (pre-merge, blocking). Each splits pure logic
  (`checks.ts`, browser-free, unit-tested here) from the consumer-facing API
  (`index.ts`, may register Playwright tests).
- **Tiers** (`src/tiers/`): 0 low-touch site · 1 customer-facing product · 2
  platform; tiers 1 and 2 compose what tier 0 composes. `BLOCKING_SURFACES`
  is the merge-gate set.
- **Runner** (`src/runner/`): `registerTier` — the one-call consumer-side
  composition; paired with the reusable `workflow_call` workflow
  `.github/workflows/quality.yml` that CONSUMER repos call.

- **Blocks** (`src/blocks/`, `.github/workflows/blocks*.yml`): the shared
  building blocks a product takes by its calling files and one settings file.
  They read the caller's record in GitHub and its changes: whether what is live
  is right and is what main holds, whether borrowed parts are current, whether
  each required check earns its place in time, and whether a change collides
  with another or adds unused or copied code. Contract:
  `docs/contracts/blocks.md`.

Consumption is at arm's length: a consumer pins the git dep
(`"@vulcn/quality": "github:VulcnForge/vulcn-quality#vX.Y.Z"`), imports a surface
into its own thin spec, and calls the reusable workflow from its own CI. This
repo's own CI never launches a browser — the heavy Playwright execution belongs
to consumer CI.

## Surfaces must have consumers (doctrine P2.7)

**A surface with no registered consumer is mis-homed.** This is the
gate-with-nothing-to-gate lesson: a `module-contract` surface was built here
(PR #6) and reverted the next morning (PR #7) because its real home
was the host repo's CI — quality had nothing to run it against.

- The consumer registry is kept in the private vulcn-manifold repository, not
  here: this repository is public (VLCN-602) and names no consumer. It holds one
  row per surface — `{surface, consumer_repo, consumer_workflow, status}`.
  `status: "active"` requires a VERIFIED consumer (fetch the consuming workflow,
  e.g. `gh api repos/<owner>/<repo>/contents/<workflow>` — never invent one);
  `status: "unconsumed"` is the honest empty state.
- Before building a new surface: name the consuming repo + workflow FIRST; its
  row is added to the registry in vulcn-manifold by its own pull request. If you
  cannot name a consumer, the surface belongs in the host repo, not here.
- vulcn-manifold's nightly verifier reads the registry, re-checks each active
  row against the live consumer, and reports a surface of this repository that
  has no row. The coverage this repository's test held at merge is now read
  nightly there.
- `src/surface-parity.test.ts` still blocks a surface without its three files
  and its package export, and fails if a `surfaces.registry.json` is added back
  here.

## Ship loop

Operator-direct PRs (v3 — does NOT route through omv2 `bin/wo`).

1. **Branch** (WO shape only; `chore/` is retracted fleet-wide, VLCN-409; manual
   NNN-picking forbidden):
   ```bash
   SLUG=$(~/projects/vulcn/manifold/bin/next-slug.sh)
   git checkout -b "$SLUG/<kebab-description>"
   ```
2. **Preflight** (npm, NOT deno — all three must be green before push):
   ```bash
   npm run lint && npm run typecheck && npm test
   ```
3. **PR** to `main` on `VulcnForge/vulcn-quality`; reference `VLCN-NNN` in the
   title/body for traceability. Wait for green `manifold-eval`.
4. **Review trio**:
   `~/.claude/skills/bin/merge-watch/trio-launch VulcnForge/vulcn-quality <N> <full head SHA>`
   (VLCN-1911; never a bare `bin/manifold review`) — posts the `manifold-review`
   status to the PR head SHA. It is `success` only on a non-block `approve` that
   names a live-boundary signal.
5. **Self-merge on green** (BOTH checks) per [[v3-self-merge-on-green]]:
   `gh pr merge <n> --squash --delete-branch`.
6. **Reconcile** (always, per [[post-merge-local-reconcile]]): `git fetch
   --prune && git checkout main && git pull --ff-only`.

## Naming

Surface convention (enforced by `src/surface-parity.test.ts`):

| Artifact          | Convention                                                            |
| ----------------- | --------------------------------------------------------------------- |
| Surface dir       | `src/surfaces/<kebab-name>/`                                          |
| Required files    | `checks.ts` (pure logic, browser-free) + `index.ts` (public API; may import Playwright — peer dep) + `checks.test.ts` |
| Optional          | `index.test.ts` when `index.ts` carries its own logic                 |
| Export entry      | `package.json` `exports`: `"./surfaces/<name>": "./src/surfaces/<name>/index.ts"` |
| Registration fn   | `register<PascalName>` for Playwright surfaces (e.g. `registerWebSmoke`) |
| Tier membership   | add to the `Surface` union + `TIER_SURFACES` in `src/tiers/index.ts`; wire `src/runner/checks.ts` `REGISTERABLE_*` only when the runner composes it |
| Consumer registry | row in the registry kept in vulcn-manifold, added by its own PR there (see doctrine P2.7 above) |

Non-code artifacts:

| Artifact            | Convention                                                                  |
| ------------------- | --------------------------------------------------------------------------- |
| Repo path           | `~/projects/vulcn/quality/`                                                 |
| GitHub repo         | `VulcnForge/vulcn-quality` (**public** — operator call, VLCN-602: consumers npm-install the git-dep anonymously; because it is public it cannot `uses:` a private-repo action, so the gate is INLINED — VLCN-999) |
| User-facing display | "Vulcn Quality" titlecase                                                   |
| npm name            | `@vulcn/quality` (consumed as a PINNED git dep `github:VulcnForge/vulcn-quality#vX.Y.Z` — git TAGS are the consumption pin) |
| Branch shape        | `WO-YYYY-MM-DD-NNN/<kebab>` via `bin/next-slug.sh` (see Ship loop)          |

## CI checks

Required (branch protection on `main`, `enforce_admins=true` — the live
authority is `gh api .../branches/main/protection`):

- **`manifold-eval`** — `.github/workflows/manifold-eval.yml`, a self-contained
  INLINE copy of the shared `manifold-eval-gate` composite action's **node
  profile** (vulcn-manifold; not consumed by reference — a public repo cannot
  resolve a private-repo action, VLCN-999): branch-shape validation +
  `npm ci` + `npm run typecheck` + `npm run lint` +
  `npm test`, plus a local format step: `deno fmt --check --no-config` (Deno's
  formatter at defaults) on the TypeScript and JavaScript files a change adds or
  edits, at Deno 2.8.2 copied by hand from the fleet manifest in vulcn-manifold
  (VLCN-3626). The job also refuses a change that adds a new place which hides
  a failure (an empty `catch`, a `.catch` handler that does nothing, a command
  ending in `|| true` or `|| :`), by the check in `.github/hidden-errors`, unless
  a comment there gives the reason as `harmless: <reason>` (15 characters or
  more). Fast and browser-free by design. The copy drifts from upstream by
  design — read the header comment in the workflow before changing it, and do
  NOT re-point it at the private action.
- **`manifold-review`** — NOT a workflow in this repo; posted to the PR head SHA
  by the vulcn-manifold reviewer trio, started by `trio-launch` (VLCN-1911). Without it
  the merge stays blocked even on green CI.

`.github/workflows/quality.yml` and `.github/workflows/blocks*.yml` are the
`workflow_call` REUSABLE workflows that CONSUMER repos call from their own CI;
they never run on this repo's PRs and are not checks here.

## Commands

```bash
npm ci                 # install (lockfile)
npm run lint           # eslint .
npm run typecheck      # tsc --noEmit
npm test               # vitest run (unit tests, browser-free); it first installs
                       # the tools of src/blocks/tools from the network

# Branch (WO-tracked) — allocate slug atomically, then branch
SLUG=$(~/projects/vulcn/manifold/bin/next-slug.sh)
git checkout -b "$SLUG/<kebab-description>"
```

## Bounded context

Quality does: define reusable QC surfaces (pure checks + registration fns), the
tier model, and the reusable consumer workflow. The consumer registry is kept
in the private vulcn-manifold repository, not here.

Quality does NOT: run browsers or consumer suites in its own CI; gate consumer
repos from here (consumers call the reusable workflow from their own CI); host
host-repo-specific gates (P2.7 — that was the `module-contract` mistake);
deploy anything; own a Supabase schema; replace manifold-review (quality
imports nothing from manifold and vice versa).

## Read also

- **`docs/contracts/surfaces.md`** — how a surface ships HERE (file set,
  where its consumer is registered, surface-parity gate, tag-pin consumption,
  ship loop). Read before authoring; don't reconstruct from exemplars (VLCN-638).

- Forum `b96b17c1` — canonical scope + decisions (surfaces, tiers, merge-gate
  semantics)
- Forum `0db70efc` — build-fidelity doctrine (P2.7 consumer rule; VLCN-630/631)
- `~/projects/vulcn/manifold/docs/architecture.md` — platform North Star
  pointer (head-resolving stub; read first for architectural work)
- `README.md` — consumer-facing usage (tier opt-in, the floor)
- `~/.claude/projects/-Users-OG-projects/memory/feedback_v3_self_merge_on_green.md`
- `~/.claude/projects/-Users-OG-projects/memory/feedback_v3_does_not_route_through_omv2_bin_wo.md`
- `~/.claude/projects/-Users-OG-projects/memory/feedback_post_merge_local_reconcile.md`

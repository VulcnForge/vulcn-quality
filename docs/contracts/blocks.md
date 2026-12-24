# Contract — the shared blocks

**This is the source of truth** for `.github/workflows/blocks.yml`: seven
building blocks that a product takes by one calling file and one settings file.
The workflow and its logic (`src/blocks/`) live here once. A product holds them
at one fixed commit and moves by its own change.

| Block | What it holds                                    | Its step here    |
| ----- | ------------------------------------------------ | ---------------- |
| 1     | A known right answer on the live product         | `block-1-answer` |
| 2     | Changes made side by side do not collide         | not built        |
| 3     | What is live is what main holds, with a way back | `block-3-live`   |
| 4     | Borrowed parts are kept current                  | not built        |
| 5     | One small codebase with its boundaries           | not built        |
| 6     | Few checks, each with its use                    | not built        |
| 7     | Unused and copied code is removed                | not built        |

## Blocks 1 and 3 (the job `live`)

They run on the product's main branch. The run ends in failure while the live
answer is red, late or missing, or the live version is behind main for longer
than the product allows.

- **They judge the job, never the run.** GitHub shows a run green when its job
  was skipped. Only `success` is green.
- **Block 1** is green when the newest finished run of each reading on main
  ended `success` inside its age.
- **Block 3** takes the release that started last and ended in `success` as what
  is live, a re-run of an old one included. It counts each push run of the
  workflow as a commit that owes a release; the live release delivers its own
  commit and every one before it. A commit that has been owed for longer than
  the wait is red, whether its release failed, was skipped, was cancelled or
  never started. So a release workflow runs on push to main, and one release at
  a time (a `concurrency` group).
- **A way back** is a run of the workflow that the settings name, with the whole
  commit in its run name. When it is newer than the newest release, block 3 is
  red at once and names that commit, until main's newest release commit is live
  again.
- **They fail closed.** A record that cannot be read is red. A settings file
  that cannot be read, or holds a name that this contract does not know, ends
  the run in failure whatever it says.
- **The log** holds one `ALARM` line for each red block, with the minute it
  turned red.

**What stops merges is not here.** The merge tools already hold every merge
while a `deploy-*.yml` workflow that runs on push to main ended in failure
there, and let one change through: the change whose body has the line
`Repairs deploy: <that workflow file>`. So the calling file has the name
`deploy-blocks.yml` and a push trigger, and there is no second stop to keep.

## Taking it

The calling file, `.github/workflows/deploy-blocks.yml` in the product.
`workflow_run` takes the workflows' `name:`, not their files. List each reading,
each release and each way back.

```yaml
name: deploy-blocks
on:
  push:
    branches: [main]
    paths: [blocks.settings.yml, .github/workflows/deploy-blocks.yml]
  workflow_run:
    workflows: [live-answer, release, way-back]
    types: [completed]
    branches: [main]
  schedule:
    - cron: "23 */6 * * *" # a reading that never ran raises no event
  workflow_dispatch:
permissions:
  actions: read
  contents: read
jobs:
  blocks:
    uses: VulcnForge/vulcn-quality/.github/workflows/blocks.yml@<full commit>
```

The settings file, `blocks.settings.yml` at the product's root:

```yaml
stops_merges: false # true: a red block ends the run in failure
outside_causes: []
answer: # block 1
  readings:
    - { workflow: live-answer.yml, job: answer, max_age_hours: 26 }
live: # block 3
  releases:
    - workflow: release.yml
      job: release
      max_wait_minutes: 60
      way_back: { workflow: way-back.yml, job: way-back } # if it has one
  back: "revert the change; its merge releases the version before"
```

1. Merge both files with `stops_merges: false`. For a whole day a red block
   prints its `ALARM` line and the run stays green.
2. Read that day's lines, then set `stops_merges: true`.
3. Break each block on purpose once, and find its `ALARM` line.

## A red the product did not cause

A feed or a host of another company can turn a reading red for days. The
product's owner names that one cause, with the hour it ends, in a change that
carries the repair line:

```yaml
outside_causes:
  - workflow: live-answer.yml
    cause: "the price feed of another company is down"
    until: 2030-01-31T18:00:00Z
```

Until that hour the red prints as `OUTSIDE` and stops nothing. After it, the
stop holds again with no further change.

## Limits

- The settings name a job by the name GitHub shows for it.
- It reads the newest 100 runs of a workflow. A product whose last success is
  older than those reads red, and a re-run of a release older than those is not
  seen.
- This repository is public: no product name, figure or secret goes into the
  workflow, its logic, its tests or this file.

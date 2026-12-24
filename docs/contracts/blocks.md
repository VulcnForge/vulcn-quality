# Contract — the shared blocks

**This is the source of truth** for `.github/workflows/blocks.yml`: seven
building blocks that a product takes by one calling file and one settings file.
The workflow and its logic (`src/blocks/`) live here once. A product holds them
at one fixed commit and moves by its own change.

| Block | What it holds                                    | State in this file |
| ----- | ------------------------------------------------ | ------------------ |
| 1     | A known right answer on the live product         | `block-1-answer`   |
| 2     | Changes made side by side do not collide         | not built          |
| 3     | What is live is what main holds, with a way back | `block-3-live`     |
| 4     | Borrowed parts are kept current                  | not built          |
| 5     | One small codebase with its boundaries           | not built          |
| 6     | Few checks, each with its use                    | not built          |
| 7     | Unused and copied code is removed                | not built          |

## The stop (blocks 1 and 3, the job `the-stop`)

While a product's live answer is red, late or missing, or its live version has
been behind main for longer than the product allows, only a change with the
repair label merges. The product makes the check required; GitHub does the rest.

- **It judges the job, never the run.** GitHub shows a run green when its job
  was skipped. Only `success` is green.
- **Block 1** is green when the newest finished run of each reading on main
  ended `success` inside its age.
- **Block 3** counts each push run of a release workflow as a commit that owes
  a release. The newest success delivers every commit before it. A commit that
  has been owed for longer than the wait is red, whether its release failed, was
  skipped, was cancelled or never started. So a release workflow must run
  on push to main.
- **The settings are read from the default branch**, so a change cannot switch
  off the stop for itself.
- **It fails closed.** A record or a settings file that cannot be read fails the
  check.
- **On main** it refuses nothing. It prints one `ALARM` line for each red block,
  with the minute it turned red, and asks GitHub to run the stop again on each
  open change whose verdict is no longer right.

## Taking it

The calling file, `.github/workflows/blocks.yml` in the product. `workflow_run`
takes the workflows' `name:`, not their files.

```yaml
name: blocks
on:
  pull_request:
    types: [opened, reopened, synchronize, labeled, unlabeled]
  merge_group:
  push:
    branches: [main]
    paths: [blocks.settings.yml]
  workflow_run:
    workflows: [live-answer, release]
    types: [completed]
    branches: [main]
  schedule:
    - cron: "23 */6 * * *" # a reading that never ran raises no event
permissions:
  contents: read
  pull-requests: read
  actions: write
jobs:
  blocks:
    uses: VulcnForge/vulcn-quality/.github/workflows/blocks.yml@<full commit>
```

The settings file, `blocks.settings.yml` at the product's root:

```yaml
answer: # block 1
  refuses: false # true gives the stop its power
  repair_label: live-repair
  readings:
    - { workflow: live-answer.yml, job: answer, max_age_hours: 26 }
  outside_causes: []
live: # block 3
  releases:
    - { workflow: release.yml, job: release, max_wait_minutes: 60 }
  back: "revert the change; its merge releases the version before"
```

1. Merge both files with `refuses: false`. For a whole day the check prints
   `WOULD REFUSE` where it would have refused, and passes.
2. Read that day's lines. Set `refuses: true`, and make `blocks / the-stop` a
   required check.
3. Break each block on purpose once, and find its `ALARM` line.

## A red the product did not cause

A feed or a host of another company can turn a reading red for days. The
product's owner names that one cause, with the hour it ends, in a change that
carries the repair label:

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
- GitHub runs a run again for 30 days after its start. An older change gets its
  new verdict at its next push.
- This repository is public: no product name, figure or secret goes into the
  workflow, its logic, its tests or this file.

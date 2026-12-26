# Contract — the shared blocks

**This is the source of truth** for `.github/workflows/blocks*.yml`: building
blocks that a product takes by its calling files and one settings file. The
workflows and their logic (`src/blocks/`) live here once. A product holds them
at one fixed commit and moves by its own change.

| Block | What it holds                                    | Its step           | Its workflow        |
| ----- | ------------------------------------------------ | ------------------ | ------------------- |
| 1     | A known right answer on the live product         | `block-1-answer`   | `blocks.yml`        |
| 2     | Changes made side by side do not collide         | `block-2-tracks`   | `blocks-change.yml` |
| 3     | What is live is what main holds, with a way back | `block-3-live`     | `blocks.yml`        |
| 4     | Borrowed parts are kept current                  | `block-4-borrowed` | `blocks-week.yml`   |
| 6     | Few checks, each with its use, and fast          | `block-6-checks`   | `blocks-week.yml`   |
| 7     | Unused and copied code is removed                | `block-7-unused`   | `blocks-change.yml` |

Block 5 is not here. Each block reads its own part of the settings file. A block
that the file leaves out prints `OFF` and passes; a name that the contract does
not know ends the run in failure. A red block prints exactly one line that
starts `ALARM`.

## Blocks 1 and 3 (the job `live`)

They run on the product's main branch. The run ends in failure while the live
answer is red, late or missing, or the live version is behind main for longer
than the product allows.

- **They judge the job, never the run.** GitHub shows a run green when its job
  was skipped. Only `success` is green.
- **The newest is the job that ended last.** A re-run of the job is a new end. A
  re-run of the other jobs in its run is none, and moves nothing.
- **Block 1** is green when the newest end of each reading's job on main is
  `success`, inside its age.
- **Block 3** takes the release job that ended last in `success` as what is
  live, a re-run of an old one included. It counts each push run of the workflow
  as a commit that owes a release; the live release delivers its own commit and
  every one before it. A commit that has been owed for longer than the wait is
  red, whether its release failed, was skipped, was cancelled or never started.
  So a release workflow runs on push to main, and one release at a time (a
  `concurrency` group).
- **A way back** is a run of the workflow that the settings name, with the whole
  commit in its run name. When it is newer than the newest release, block 3 is
  red at once and names that commit, until main's newest release commit is live
  again. A push that comes after it has the usual wait.
- **They fail closed.** A record that cannot be read is red. A settings file
  that cannot be read, or holds a name that this contract does not know, ends
  the run in failure whatever it says.
- **The `ALARM` line** holds the minute the block turned red.

**The stop is not here.** A red block only ends the run in failure. What a
failed run on main holds, and how its repair passes, is the product's own merge
rule.

## Taking it

The calling file in the product, under the name that its merge rule reads.
`workflow_run` takes the workflows' `name:`, not their files. List each reading,
each release and each way back.

```yaml
name: blocks-live
on:
  push:
    branches: [main]
    paths: [blocks.settings.yml, .github/workflows/blocks-live.yml]
  workflow_run:
    workflows: [live-answer, release, way-back]
    types: [completed]
    branches: [main]
  schedule:
    - cron: "23 * * * *" # a late release raises no event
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

## Blocks 4 and 6 (the job `week`)

They run once a week and hold no merge. A red one ends the run in failure, and
the product's owner acts on its line.

- **Block 4** counts Dependabot's open changes. One that waits longer than the
  product allows is red. A product with no `.github/dependabot.yml` is red too,
  because nothing would ever be offered there.
- **Block 6** reads the newest 100 finished changes, merged or closed, and each
  required check of the main branch on them. A check earns its place when it was
  the only red required one on a commit: without it, that commit could have
  merged. One that never was is red, until it is dropped or its risk stands in
  the settings. A check that has seen fewer than 90 of them is not judged on
  this yet. A check is red too when it is slower than the product's limit: 9 of
  10 of its runs on the newest 20 changes must end inside it, from the start of
  the job to its end. A run that hit its own time limit counts; a check that a
  program posts as a status has no times and is judged on its use alone. A name
  in the settings that is not a required check is red.

The calling file, `.github/workflows/blocks-week.yml` in the product:

```yaml
name: blocks-week
on:
  schedule:
    - cron: "17 10 * * 1"
  workflow_dispatch:
permissions:
  actions: read
  checks: read
  contents: read
  pull-requests: read
  statuses: read
jobs:
  blocks:
    uses: VulcnForge/vulcn-quality/.github/workflows/blocks-week.yml@<full commit>
```

Its part of the settings file:

```yaml
borrowed: # block 4
  max_wait_days: 14 # one missed week
checks: # block 6
  max_minutes: 5
  keep: # a required check that finds little, and the risk it is kept for
    secret-scan: "a key in the history cannot be taken back"
```

## Blocks 2 and 7 (the job `change`)

They run on each change, merged on main, and judge only what it adds. An old
fault of the product never stands in a change's way. A red block ends the run in
failure; it holds a merge only where the product makes `blocks / change` a
required check.

- **Block 2** merges the change with every other open one, in git alone. When
  two of them edit the same lines, the newer one is red and names the other and
  the file. The older one stays green and names the newer, so that one of the
  two can always merge. It leaves out drafts, and Dependabot's changes, which
  Dependabot makes anew when they no longer merge. In a merge queue it passes,
  because the queue tests each change on the one before.
- **Block 7** runs Knip and jscpd. A file or a name that nothing uses is red,
  and so is a copied block. Knip does not read scripts and workflows. A file
  that one of them names counts as used, and so does a name that stands in a
  script together with its file.

**Where `blocks / change` is a required check,** an older change that nobody
finishes holds each newer one that edits the same lines. The way out is to close
the older one or to make it a draft, and to run the check of the newer one
again.

**Call it on `pull_request`, never on `pull_request_target`.** It runs the tools
on the change's own files, and `pull_request_target` gives a change from outside
the keys of the repository.

The calling file, `.github/workflows/blocks-change.yml` in the product:

```yaml
name: blocks-change
on:
  pull_request:
  merge_group: # only for a product that requires the check
concurrency:
  group: blocks-change-${{ github.event.pull_request.number || github.sha }}
  cancel-in-progress: true
permissions:
  contents: read
  pull-requests: read
jobs:
  blocks:
    uses: VulcnForge/vulcn-quality/.github/workflows/blocks-change.yml@<full commit>
```

A product with a runner of its own names it, as JSON, in `with: runs_on:`, for
example `'["self-hosted", "my-label"]'`. Without it the job runs on
`ubuntu-24.04` at GitHub.

**A product that names its own runner answers for what is left on it.** The job
checks out the pull request's own code and runs it there. A runner that lives on
from job to job can carry what one pull request changed into the next job. The
runner therefore starts empty for each job, or it serves one repository.

Its part of the settings file:

```yaml
tracks: true # block 2
unused: # block 7
  names: knip.json
  copies: .jscpd.json
  paths: [src, bin]
```

The tools keep their own settings, each in its own file:

```json
{
  "entry": ["src/**/*_test.ts"],
  "project": ["src/**/*.ts"],
  "include": ["files", "exports", "types"],
  "ignoreExportsUsedInFile": true
}
```

```json
{ "minTokens": 100, "minLines": 10, "ignore": ["**/*_test.ts"] }
```

`entry` holds what a host or a test runner starts; what a script or a workflow
starts is found by itself. A copied block counts from 100 tokens and 10 lines,
SonarQube's own measure.

## A red the product did not cause

A feed or a host of another company can turn a reading red for days. The
product's owner names that one cause, with the hour it ends:

```yaml
outside_causes:
  - workflow: live-answer.yml
    cause: "the price feed of another company is down"
    until: 2030-01-31T18:00:00Z
```

Until that hour the red prints as `OUTSIDE` and stops nothing. After it, the
stop holds again with no further change.

## Limits

- A wait is judged when a run reads it, so a late release can show an hour after
  its wait, and later when GitHub starts the scheduled run late.
- The settings name a job by the name GitHub shows for it. A release to a second
  place, such as a rehearsal, needs a job name of its own.
- It reads the first 100 jobs of a run, those of its re-runs included.
- It reads the newest 100 runs of a workflow. A product whose last success is
  older than those reads red, and a re-run of a release older than those is not
  seen.
- It reads 100 open changes, the newest for block 2 and the oldest for block 4.
- An old fault in a file that a change renames counts as new, and so does an old
  copied block that a change lays out anew.
- This repository is public: no product name, figure or secret goes into the
  workflow, its logic, its tests or this file.

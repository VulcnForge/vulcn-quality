import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  findings,
  type GitHub,
  readChanges,
  readRuns,
  verdict,
} from "./run.ts";
import { parseSettings } from "./settings.ts";

const REPO = "owner/product";
const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const WHAT = { workflow: "release.yml", job: "release" };

const at = (hour: number, minute = 0) =>
  new Date(Date.UTC(2030, 0, 10, hour, minute)).toISOString();

const apiRun = (id: number, over = {}) => ({
  id,
  html_url: `https://example.test/${id}`,
  display_title: "a run",
  event: "push",
  head_sha: String(id).repeat(40),
  created_at: at(id),
  updated_at: at(id, 10),
  conclusion: "success",
  ...over,
});
const apiJob = (name: string, conclusion: string | null, end = "") => ({
  name,
  status: conclusion === null ? "in_progress" : "completed",
  conclusion,
  completed_at: conclusion === null ? null : end,
});

/** Answers by the first key found in the path; a path with no answer throws. */
function github(answers: Record<string, unknown>, pages: unknown[] = []) {
  const read: string[] = [];
  const world: GitHub = {
    get(at) {
      read.push(at);
      const key = Object.keys(answers).find((k) => at.includes(k));
      return key === undefined
        ? Promise.reject(new Error(`no answer for ${at}`))
        : Promise.resolve(answers[key]);
    },
    ask: (_query, { after }) => Promise.resolve(pages[Number(after ?? 0)]),
  };
  return { world, read };
}

describe("reading GitHub's record", () => {
  it("reads the job and not the run: a green run that skipped its job is no success", async () => {
    const { world, read } = github({
      "release.yml/runs": { workflow_runs: [apiRun(3), apiRun(2), apiRun(1)] },
      "runs/3/jobs": {
        jobs: [
          apiJob("before", "success", at(3, 5)),
          apiJob("release", "skipped", at(3, 5)),
        ],
      },
      "runs/2/jobs": { jobs: [apiJob("release", "success", at(2, 5))] },
    });
    const { runs } = await readRuns(world, REPO, "main", WHAT);
    expect(runs.map((r) => r.result)).toEqual(["skipped", "success"]);
    // Run 1 was over before that success ended, so it costs no call.
    expect(read.some((at) => at.includes("runs/1/"))).toBe(false);
  });

  it("leaves out runs of changes, whose branch may be called main too", async () => {
    const { world } = github({
      "release.yml/runs": {
        workflow_runs: [apiRun(2, { event: "pull_request" }), apiRun(1)],
      },
      "runs/1/jobs": { jobs: [apiJob("release", "success", at(1, 5))] },
    });
    const { runs } = await readRuns(world, REPO, "main", WHAT);
    expect(runs.map((r) => r.url)).toEqual(["https://example.test/1"]);
  });

  it("reads what the job did last, whatever becomes of its run", async () => {
    // Every history of three steps on three runs whose job ended at 1, 2 and 3.
    type Step = (id: number, end: string) => void;
    let runs: ReturnType<typeof apiRun>[];
    let jobs: Record<number, ReturnType<typeof apiJob>[]>;
    let ends: { id: number; result: string }[];
    const whole = (result: string): Step => (id, end) => {
      jobs[id].push(apiJob("release", result, end));
      ends.push({ id, result });
    };
    const steps: Step[] = [
      whole("success"),
      whole("failure"),
      // "Re-run failed jobs": GitHub copies the job that had passed.
      (id, end) => {
        jobs[id].push(jobs[id].at(-1)!, apiJob("other", "success", end));
      },
      // A re-run on its way: its job has no end yet.
      (id) => {
        runs[id - 1].conclusion = null!;
        jobs[id].push(apiJob("release", null));
      },
      // GitHub touches the run, and nothing in it ran.
      () => {},
    ];
    const moves = [1, 2, 3].flatMap((id) =>
      steps.map((step) => ({ id, step }))
    );
    let histories = 0;
    for (const first of moves) {
      for (const second of moves) {
        for (const third of moves) {
          runs = [apiRun(1), apiRun(2), apiRun(3)];
          jobs = { 1: [], 2: [], 3: [] };
          ends = [];
          [1, 2, 3].forEach((id) => whole("success")(id, at(id, 5)));
          [first, second, third].forEach(({ id, step }, i) => {
            step(id, at(4 + i, 5));
            runs[id - 1].updated_at = at(4 + i, 10);
          });
          const { world } = github({
            "release.yml/runs": { workflow_runs: runs },
            "runs/1/jobs": { jobs: jobs[1] },
            "runs/2/jobs": { jobs: jobs[2] },
            "runs/3/jobs": { jobs: jobs[3] },
          });
          const read = (await readRuns(world, REPO, "main", WHAT)).runs
            .filter((r) => r.completedAt !== null);
          const last = ends.at(-1)!;
          const live = ends.filter((e) => e.result === "success").at(-1)!;
          expect(read[0].url.slice(-1)).toBe(String(last.id));
          expect(read[0].result).toBe(last.result);
          expect(read.find((r) => r.result === "success")!.url.slice(-1))
            .toBe(String(live.id));
          histories++;
        }
      }
    }
    expect(histories).toBe(15 ** 3);
  });

  it("orders the pushes by when they came, not by a re-run", async () => {
    const { world } = github({
      "release.yml/runs": {
        workflow_runs: [apiRun(1, { updated_at: at(9) }), apiRun(3), apiRun(2)],
      },
      "runs/": { jobs: [apiJob("release", "failure", at(1, 5))] },
    });
    const { pushes } = await readRuns(world, REPO, "main", WHAT);
    expect(pushes.map((p) => p.url.slice(-1))).toEqual(["3", "2", "1"]);
  });

  it("keeps the last finished attempt while a run is run again", async () => {
    const { world } = github({
      "release.yml/runs": { workflow_runs: [apiRun(1, { conclusion: null })] },
      "runs/1/jobs": {
        jobs: [
          apiJob("release", "success", at(1, 0)),
          apiJob("release", "failure", at(2, 0)),
          apiJob("release", null),
        ],
      },
    });
    const { runs: [run] } = await readRuns(world, REPO, "main", WHAT);
    expect(run.result).toBe("failure");
  });

  it("tells a job that has not started from one the run does not have", async () => {
    const { world } = github({
      "release.yml/runs": {
        workflow_runs: [apiRun(2, { conclusion: null }), apiRun(1)],
      },
      "runs/": { jobs: [apiJob("other", "success", at(1, 5))] },
    });
    const { runs } = await readRuns(world, REPO, "main", WHAT);
    expect(runs.map((r) => r.result)).toEqual(["running", "absent"]);
  });
});

describe("from the record to the findings", () => {
  const settings = parseSettings({
    stops_merges: true,
    outside_causes: [{
      workflow: "answer.yml",
      cause: "a feed",
      until: "2030-01-10T18:00:00Z",
    }],
    answer: {
      readings: [{ workflow: "answer.yml", job: "answer", max_age_hours: 26 }],
    },
    live: {
      releases: [{
        ...WHAT,
        max_wait_minutes: 60,
        way_back: { workflow: "back.yml", job: "back" },
      }],
    },
  });
  const { world } = github({
    "answer.yml/runs": { workflow_runs: [apiRun(4, { event: "schedule" })] },
    "runs/4/jobs": { jobs: [apiJob("answer", "failure", at(4, 5))] },
    "release.yml/runs": { workflow_runs: [apiRun(1)] },
    "runs/1/jobs": { jobs: [apiJob("release", "success", at(1, 5))] },
    "back.yml/runs": {
      workflow_runs: [
        apiRun(6),
        apiRun(5, { display_title: `way back to ${"0".repeat(40)}` }),
      ],
    },
    "runs/6/jobs": { jobs: [apiJob("back", "failure", at(6, 5))] },
    "runs/5/jobs": { jobs: [apiJob("back", "success", at(5, 5))] },
  });
  const read = (command: string, on = world) =>
    findings(command, on, REPO, "main", settings, "2030-01-10T12:00:00Z");

  it("puts the named outside cause on the reading", async () => {
    const [found] = (await read("answer"))!;
    expect(found.outsideCause?.cause).toBe("a feed");
  });

  it("reads the newest way back that ended in success", async () => {
    const [found] = (await read("live"))!;
    expect(found.text).toContain(
      "went back to 00000000 since 2030-01-10T05:05Z",
    );
  });

  it("raises the alarm on a record it cannot read, and fails only with its power", async () => {
    const none =
      github({ "/repos/owner/product": { default_branch: "main" } }).world;
    const said = (stops_merges: boolean) =>
      verdict(
        "live",
        none,
        REPO,
        { ...settings, stops_merges },
        "2030-01-10T12:00:00Z",
      );
    const on = await said(true);
    expect(on.failed).toBe(true);
    expect(on.lines).toHaveLength(1);
    expect(on.lines[0]).toMatch(/^ALARM block-3 not read: /);
    expect((await said(false)).failed).toBe(false);
  });
});

describe("the week's record", () => {
  const commit = (...contexts: object[]) => ({
    commit: { statusCheckRollup: { contexts: { nodes: contexts } } },
  });
  const page = (endCursor: string | null, ...nodes: object[]) => ({
    repository: {
      pullRequests: {
        pageInfo: { endCursor, hasNextPage: endCursor !== null },
        nodes,
      },
    },
  });
  const queue = (runs: object[] = []) => ({
    "event=merge_group": { workflow_runs: runs },
  });

  it("reads every commit of each finished change, over every page", async () => {
    const times = {
      startedAt: "2030-01-01T10:00:00Z",
      completedAt: "2030-01-01T10:03:00Z",
    };
    const { world } = github(queue(), [
      page("1", {
        number: 2,
        commits: {
          nodes: [
            commit({ name: "tests", conclusion: "FAILURE", ...times }, {
              context: "review",
              state: "PENDING",
            }),
            commit({ name: "tests", conclusion: "SKIPPED", ...times }, {
              name: "late",
              conclusion: null,
            }, { name: "stopped", conclusion: "TIMED_OUT", ...times }),
          ],
        },
      }),
      page(null, {
        number: 1,
        commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
      }),
    ]);
    expect(await readChanges(world, REPO, "main")).toEqual([
      {
        number: 2,
        commits: [
          [{ name: "tests", red: true, minutes: 3 }, {
            name: "review",
            red: false,
          }],
          [{ name: "tests", red: false }, {
            name: "stopped",
            red: true,
            minutes: 3,
          }],
        ],
      },
      { number: 1, commits: [[]] },
    ]);
  });

  it("puts the reds of the merge queue's own commit on its change", async () => {
    const { world } = github({
      ...queue([
        apiRun(7, { head_branch: "gh-readonly-queue/main/pr-2-abc" }),
        apiRun(9, {
          head_branch: "gh-readonly-queue/main/pr-2-abc",
          head_sha: apiRun(7).head_sha,
        }),
        apiRun(8, { head_branch: "gh-readonly-queue/main/pr-99-abc" }),
      ]),
      "runs/7/jobs": {
        jobs: [apiJob("tests", "failure"), apiJob("lint", "success")],
      },
      "runs/9/jobs": { jobs: [apiJob("build", "timed_out")] },
    }, [page(null, { number: 2, commits: { nodes: [] } })]);
    const [change] = await readChanges(world, REPO, "main");
    expect(change.commits).toEqual([
      [{ name: "tests", red: true }, { name: "build", red: true }],
    ]);
  });

  const settings = parseSettings({
    stops_merges: true,
    borrowed: { max_wait_days: 14 },
    checks: { max_minutes: 5 },
  });
  const read = (command: string, answers: Record<string, unknown>) =>
    findings(
      command,
      github(answers).world,
      REPO,
      "main",
      settings,
      "2030-01-31T12:00:00Z",
    );

  it("counts Dependabot's open changes and no other", async () => {
    const pull = (number: number, login: string) => ({
      number,
      title: "a part",
      created_at: "2030-01-01T00:00:00Z",
      user: { login },
    });
    const pulls = {
      "/pulls?": [pull(1, "a-person"), pull(2, "dependabot[bot]")],
    };
    const [found] =
      (await read("borrowed", { "dependabot.yml": {}, ...pulls }))!;
    expect(found.text).toContain("1: #2 a part");
    await expect(read("borrowed", pulls)).rejects.toThrow("dependabot.yml");
  });

  it("throws when main requires no check, so nothing reads green on it", async () => {
    await expect(read("checks", { "/branches/main": { protection: {} } }))
      .rejects.toThrow("main requires no check");
  });

  it("finds nothing for a block that the settings leave out", async () => {
    expect(await read("answer", {})).toBeUndefined();
    expect(await read("live", {})).toBeUndefined();
  });
});

describe("the shared workflows", () => {
  it.each([
    ["blocks.yml", ["block-1-answer", "block-3-live"]],
    ["blocks-week.yml", ["block-4-borrowed", "block-6-checks"]],
    [
      "blocks-change.yml",
      ["block-2-tracks", "block-7-unused"],
    ],
  ])("%s names its blocks once, and only reads", (file, blocks) => {
    const workflow = fs.readFileSync(
      path.join(ROOT, ".github/workflows", file),
      "utf8",
    );
    const steps = [...workflow.matchAll(/^\s+id: (block-\d-(\w+))$/gm)];
    expect(steps.map((m) => m[1])).toEqual(blocks);
    for (const [, , command] of steps) {
      expect(workflow).toContain(`run: node src/blocks/run.ts ${command}\n`);
    }
    expect(workflow).not.toMatch(/secrets\s*[.:[]/);
    expect(workflow).not.toMatch(/:\s*write\b/);
  });
});

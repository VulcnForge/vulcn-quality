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

const apiRun = (id: number, over = {}) => ({
  id,
  html_url: `https://example.test/${id}`,
  display_title: "a run",
  event: "push",
  head_sha: String(id).repeat(40),
  created_at: `2030-01-10T0${id}:00:00Z`,
  run_started_at: `2030-01-10T0${id}:00:00Z`,
  updated_at: `2030-01-10T0${id}:10:00Z`,
  conclusion: "success",
  ...over,
});
const apiJob = (name: string, conclusion: string | null, at = "09:00") => ({
  name,
  status: conclusion === null ? "in_progress" : "completed",
  conclusion,
  completed_at: conclusion === null ? null : `2030-01-10T${at}:00Z`,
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
        jobs: [apiJob("before", "success"), apiJob("release", "skipped")],
      },
      "runs/2/jobs": { jobs: [apiJob("release", "success")] },
    });
    const { runs } = await readRuns(world, REPO, "main", WHAT);
    expect(runs.map((r) => r.result)).toEqual(["skipped", "success"]);
    // It stops at the first success, so run 1 costs no call.
    expect(read.some((at) => at.includes("runs/1/"))).toBe(false);
  });

  it("leaves out runs of changes, whose branch may be called main too", async () => {
    const { world } = github({
      "release.yml/runs": {
        workflow_runs: [apiRun(2, { event: "pull_request" }), apiRun(1)],
      },
      "runs/1/jobs": { jobs: [apiJob("release", "success")] },
    });
    const { runs } = await readRuns(world, REPO, "main", WHAT);
    expect(runs.map((r) => r.url)).toEqual(["https://example.test/1"]);
  });

  it("orders by the last start, never by the time GitHub last touched a run", async () => {
    const { world } = github({
      "release.yml/runs": {
        workflow_runs: [
          apiRun(3),
          // An old failure that GitHub touched months later.
          apiRun(1, { updated_at: "2030-06-01T00:00:00Z" }),
          // The oldest one, run again after all the others.
          apiRun(2, {
            created_at: "2030-01-09T00:00:00Z",
            run_started_at: "2030-01-10T08:00:00Z",
          }),
        ],
      },
      "runs/3/jobs": { jobs: [apiJob("release", "success")] },
      "runs/2/jobs": { jobs: [apiJob("release", "failure")] },
    });
    const { runs, pushes } = await readRuns(world, REPO, "main", WHAT);
    expect(runs.map((r) => r.url.slice(-1))).toEqual(["2", "3"]);
    expect(pushes.map((p) => p.url.slice(-1))).toEqual(["3", "1", "2"]);
  });

  it("keeps the last finished attempt while a run is run again", async () => {
    const { world } = github({
      "release.yml/runs": { workflow_runs: [apiRun(1, { conclusion: null })] },
      "runs/1/jobs": {
        jobs: [
          apiJob("release", "success", "01:00"),
          apiJob("release", "failure", "02:00"),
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
      "runs/": { jobs: [apiJob("other", "success")] },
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
    "runs/4/jobs": { jobs: [apiJob("answer", "failure")] },
    "release.yml/runs": { workflow_runs: [apiRun(1)] },
    "runs/1/jobs": { jobs: [apiJob("release", "success", "01:10")] },
    "back.yml/runs": {
      workflow_runs: [
        apiRun(6),
        apiRun(5, { display_title: `way back to ${"0".repeat(40)}` }),
      ],
    },
    "runs/6/jobs": { jobs: [apiJob("back", "failure", "06:10")] },
    "runs/5/jobs": { jobs: [apiJob("back", "success", "05:10")] },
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
      "went back to 00000000 since 2030-01-10T05:10Z",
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
    const { world } = github(queue(), [
      page("1", {
        number: 2,
        commits: {
          nodes: [
            commit({ name: "tests", conclusion: "FAILURE" }, {
              context: "review",
              state: "PENDING",
            }),
            commit({ name: "tests", conclusion: "SUCCESS" }, {
              name: "late",
              conclusion: null,
            }),
          ],
        },
      }),
      page(null, {
        number: 1,
        commits: { nodes: [{ commit: { statusCheckRollup: null } }] },
      }),
    ]);
    expect(await readChanges(world, REPO, "main")).toEqual([
      { number: 2, reported: ["tests", "review"], red: ["tests"] },
      { number: 1, reported: [], red: [] },
    ]);
  });

  it("puts a red of the merge queue on its change", async () => {
    const { world } = github({
      ...queue([
        apiRun(7, { head_branch: "gh-readonly-queue/main/pr-2-abc" }),
        apiRun(8, { head_branch: "gh-readonly-queue/main/pr-99-abc" }),
      ]),
      "runs/7/jobs": {
        jobs: [apiJob("tests", "failure"), apiJob("lint", "success")],
      },
    }, [page(null, { number: 2, commits: { nodes: [] } })]);
    const [change] = await readChanges(world, REPO, "main");
    expect(change.red).toEqual(["tests"]);
  });

  const settings = parseSettings({
    stops_merges: true,
    borrowed: { max_wait_days: 14 },
    checks: { keep: {} },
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
      ["block-2-tracks", "block-5-map", "block-7-unused"],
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

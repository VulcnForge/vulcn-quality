import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseSettings } from "./judge.ts";
import { findings, type Get, readRuns, verdict } from "./run.ts";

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
function github(
  answers: Record<string, unknown>,
): { get: Get; read: string[] } {
  const read: string[] = [];
  return {
    read,
    get(at) {
      read.push(at);
      const key = Object.keys(answers).find((k) => at.includes(k));
      return key === undefined
        ? Promise.reject(new Error(`no answer for ${at}`))
        : Promise.resolve(answers[key]);
    },
  };
}

describe("reading GitHub's record", () => {
  it("reads the job and not the run: a green run that skipped its job is no success", async () => {
    const { get, read } = github({
      "release.yml/runs": { workflow_runs: [apiRun(3), apiRun(2), apiRun(1)] },
      "runs/3/jobs": {
        jobs: [apiJob("before", "success"), apiJob("release", "skipped")],
      },
      "runs/2/jobs": { jobs: [apiJob("release", "success")] },
    });
    const { runs } = await readRuns(get, REPO, "main", WHAT);
    expect(runs.map((r) => r.result)).toEqual(["skipped", "success"]);
    // It stops at the first success, so run 1 costs no call.
    expect(read.some((at) => at.includes("runs/1/"))).toBe(false);
  });

  it("leaves out runs of changes, whose branch may be called main too", async () => {
    const { get } = github({
      "release.yml/runs": {
        workflow_runs: [apiRun(2, { event: "pull_request" }), apiRun(1)],
      },
      "runs/1/jobs": { jobs: [apiJob("release", "success")] },
    });
    const { runs } = await readRuns(get, REPO, "main", WHAT);
    expect(runs.map((r) => r.url)).toEqual(["https://example.test/1"]);
  });

  it("orders by the last start, never by the time GitHub last touched a run", async () => {
    const { get } = github({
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
    const { runs, pushes } = await readRuns(get, REPO, "main", WHAT);
    expect(runs.map((r) => r.url.slice(-1))).toEqual(["2", "3"]);
    expect(pushes.map((p) => p.url.slice(-1))).toEqual(["3", "1", "2"]);
  });

  it("keeps the last finished attempt while a run is run again", async () => {
    const { get } = github({
      "release.yml/runs": { workflow_runs: [apiRun(1, { conclusion: null })] },
      "runs/1/jobs": {
        jobs: [
          apiJob("release", "success", "01:00"),
          apiJob("release", "failure", "02:00"),
          apiJob("release", null),
        ],
      },
    });
    const { runs: [run] } = await readRuns(get, REPO, "main", WHAT);
    expect(run.result).toBe("failure");
  });

  it("tells a job that has not started from one the run does not have", async () => {
    const { get } = github({
      "release.yml/runs": {
        workflow_runs: [apiRun(2, { conclusion: null }), apiRun(1)],
      },
      "runs/": { jobs: [apiJob("other", "success")] },
    });
    const { runs } = await readRuns(get, REPO, "main", WHAT);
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
  const world = github({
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
  const read = (command: string, get = world.get) =>
    findings(command, get, REPO, "main", settings, "2030-01-10T12:00:00Z");

  it("puts the named outside cause on the reading", async () => {
    const [found] = await read("answer");
    expect(found.red).toBe(true);
    expect(found.outsideCause?.cause).toBe("a feed");
  });

  it("reads the newest way back that ended in success", async () => {
    const [found] = await read("live");
    expect(found.text).toContain(
      "went back to 00000000 since 2030-01-10T05:10Z",
    );
  });

  it("raises the alarm on a record it cannot read, and fails only with its power", async () => {
    const none =
      github({ "/repos/owner/product": { default_branch: "main" } }).get;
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

describe("the shared workflow", () => {
  const workflow = fs.readFileSync(
    path.join(ROOT, ".github/workflows/blocks.yml"),
    "utf8",
  );

  it("names each block once and runs its own command", () => {
    const steps = [...workflow.matchAll(/^\s+id: (block-\d)-(\w+)$/gm)];
    expect(steps.map((m) => m[1])).toEqual(["block-1", "block-3"]);
    for (const [, , command] of steps) {
      expect(workflow).toContain(`run: node src/blocks/run.ts ${command}\n`);
    }
  });

  it("takes no secret and asks for no right to write", () => {
    expect(workflow).not.toMatch(/secrets\s*[.:[]/);
    expect(workflow).not.toMatch(/:\s*write\b/);
  });
});

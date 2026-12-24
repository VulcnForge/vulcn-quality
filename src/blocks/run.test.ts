import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  changeNumber,
  findings,
  type GitHub,
  readRuns,
  refresh,
  STOP_JOB,
} from "./run.ts";
import { type Finding, parseSettings } from "./stop.ts";

const REPO = "owner/product";
const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

const apiRun = (id: number, over = {}) => ({
  id,
  html_url: `https://example.test/${id}`,
  event: "push",
  head_sha: String(id).repeat(8),
  created_at: `2030-01-10T0${id}:00:00Z`,
  updated_at: `2030-01-10T0${id}:10:00Z`,
  conclusion: "success",
  ...over,
});
const apiJob = (name: string, conclusion: string | null, over = {}) => ({
  id: 1,
  name,
  status: conclusion === null ? "in_progress" : "completed",
  conclusion,
  completed_at: conclusion === null ? null : "2030-01-10T09:00:00Z",
  ...over,
});

/** Answers by the first key found in the path; a path with no answer throws. */
function github(answers: Record<string, unknown>, status = 201) {
  const posted: string[] = [];
  const read: string[] = [];
  const api: GitHub = {
    get(at) {
      read.push(at);
      const key = Object.keys(answers).find((k) => at.includes(k));
      return key === undefined
        ? Promise.reject(new Error(`no answer for ${at}`))
        : Promise.resolve(answers[key]);
    },
    post(at) {
      posted.push(at);
      return Promise.resolve(status);
    },
  };
  return { api, posted, read };
}

const WHAT = { workflow: "release.yml", job: "release" };

describe("reading GitHub's record", () => {
  it("reads the job and not the run: a green run that skipped its job is no success", async () => {
    const { api, read } = github({
      "release.yml/runs": { workflow_runs: [apiRun(3), apiRun(2), apiRun(1)] },
      "runs/3/jobs": {
        jobs: [apiJob("before", "success"), apiJob("release", "skipped")],
      },
      "runs/2/jobs": { jobs: [apiJob("release", "success")] },
    });
    const runs = await readRuns(api, REPO, "main", WHAT, "created_at");
    expect(runs.map((r) => r.result)).toEqual(["skipped", "success"]);
    // It stops at the first success, so run 1 costs no call.
    expect(read.some((at) => at.includes("runs/1/"))).toBe(false);
  });

  it("leaves out runs of changes, whose branch may be called main too", async () => {
    const { api } = github({
      "release.yml/runs": {
        workflow_runs: [apiRun(2, { event: "pull_request" }), apiRun(1)],
      },
      "runs/1/jobs": { jobs: [apiJob("release", "success")] },
    });
    const runs = await readRuns(api, REPO, "main", WHAT, "created_at");
    expect(runs.map((r) => r.url)).toEqual(["https://example.test/1"]);
  });

  it("keeps the last finished attempt while a run is run again", async () => {
    const { api } = github({
      "release.yml/runs": { workflow_runs: [apiRun(1, { conclusion: null })] },
      "runs/1/jobs": {
        jobs: [
          apiJob("release", "success", {
            completed_at: "2030-01-10T01:00:00Z",
          }),
          apiJob("release", "failure", {
            completed_at: "2030-01-10T02:00:00Z",
          }),
          apiJob("release", null),
        ],
      },
    });
    const [run] = await readRuns(api, REPO, "main", WHAT, "updated_at");
    expect(run.result).toBe("failure");
  });

  it("tells a job that has not started from one the run does not have", async () => {
    const { api } = github({
      "release.yml/runs": {
        workflow_runs: [apiRun(2, { conclusion: null }), apiRun(1)],
      },
      "runs/": { jobs: [apiJob("other", "success")] },
    });
    const runs = await readRuns(api, REPO, "main", WHAT, "created_at");
    expect(runs.map((r) => r.result)).toEqual(["running", "absent"]);
  });

  it("throws when GitHub gives no record, so the check cannot pass on it", async () => {
    const { api } = github({});
    const settings = parseSettings({
      answer: {
        readings: [{ ...WHAT, max_age_hours: 1 }],
        repair_label: "live-repair",
        refuses: true,
      },
    });
    await expect(
      findings("answer", api, REPO, "main", settings, "2030-01-10T10:00:00Z"),
    )
      .rejects.toThrow("no answer");
  });
});

describe("the change a run is about", () => {
  it("is the pull request, or the entry of the merge queue", () => {
    expect(changeNumber({ pull_request: { number: 7 } })).toBe(7);
    const head_ref = `refs/heads/gh-readonly-queue/main/pr-41-${
      "a".repeat(40)
    }`;
    expect(changeNumber({ merge_group: { head_ref } })).toBe(41);
    expect(changeNumber({ merge_group: { head_ref: "another shape" } }))
      .toBeNull();
    expect(changeNumber({})).toBeNull();
  });
});

describe("running the stop again on the open changes", () => {
  const red: Finding = {
    block: "block-1",
    workflow: "answer.yml",
    red: true,
    since: null,
    text: "answer.yml red",
  };
  const answer = {
    readings: [],
    repair_label: "live-repair",
    refuses: true,
    outside_causes: [],
  };
  const world = (
    conclusion: string | null,
    labels: string[] = [],
    status = 201,
  ) =>
    github({
      "/pulls?": [{
        number: 5,
        head: { sha: "abc" },
        labels: labels.map((name) => ({ name })),
      }],
      "calling.yml/runs?event=pull_request&head_sha=abc": {
        workflow_runs: [apiRun(9)],
      },
      "runs/9/jobs": {
        jobs: [
          apiJob("other", "failure"),
          apiJob(`blocks / ${STOP_JOB}`, conclusion, { id: 77 }),
        ],
      },
    }, status);
  const go = (w: ReturnType<typeof world>, found: Finding[], a = answer) =>
    refresh(w.api, REPO, "main", "calling.yml", found, a);

  it.each([
    ["a passed change when the answer turns red", "success", [red], [], true],
    [
      "a refused change when the answer is green again",
      "failure",
      [],
      [],
      true,
    ],
    ["a refused change that has the repair label", "failure", [red], [
      "live-repair",
    ], true],
    [
      "nothing when a refused change stays refused",
      "failure",
      [red],
      [],
      false,
    ],
    ["nothing when a passed change stays passed", "success", [], [], false],
    ["nothing while the stop is still running", null, [red], [], false],
  ])("runs again %s", async (_what, conclusion, found, labels, again) => {
    const w = world(conclusion, labels as string[]);
    await go(w, found as Finding[]);
    expect(w.posted).toEqual(
      again ? [`/repos/${REPO}/actions/jobs/77/rerun`] : [],
    );
  });

  it("asks for nothing while refusals are off", async () => {
    const w = world("success");
    await go(w, [red], { ...answer, refuses: false });
    expect(w.posted).toEqual([]);
  });

  it("prints it when GitHub refuses, and goes on", async () => {
    const w = world("success", [], 403);
    expect(await go(w, [red])).toEqual([
      "#5 read success, now failure: GitHub refused to run the stop again (403)",
    ]);
  });
});

describe("the shared workflow", () => {
  const workflow = fs.readFileSync(
    path.join(ROOT, ".github/workflows/blocks.yml"),
    "utf8",
  );

  it("names each block once, and the job the reader looks for", () => {
    const ids = [...workflow.matchAll(/^\s+id: (block-\d-\w+)$/gm)].map((m) =>
      m[1]
    );
    expect(ids).toEqual(["block-1-answer", "block-3-live"]);
    expect(workflow).toContain(`    name: ${STOP_JOB}\n`);
  });

  it("takes no secret", () => {
    expect(workflow).not.toMatch(/secrets\s*[.:[]/);
  });
});

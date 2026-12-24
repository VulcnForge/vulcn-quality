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
        jobs: [
          apiJob("before", "success", at(3, 5)),
          apiJob("release", "skipped", at(3, 5)),
        ],
      },
      "runs/2/jobs": { jobs: [apiJob("release", "success", at(2, 5))] },
    });
    const { runs } = await readRuns(get, REPO, "main", WHAT);
    expect(runs.map((r) => r.result)).toEqual(["skipped", "success"]);
    // Run 1 was over before that success ended, so it costs no call.
    expect(read.some((at) => at.includes("runs/1/"))).toBe(false);
  });

  it("leaves out runs of changes, whose branch may be called main too", async () => {
    const { get } = github({
      "release.yml/runs": {
        workflow_runs: [apiRun(2, { event: "pull_request" }), apiRun(1)],
      },
      "runs/1/jobs": { jobs: [apiJob("release", "success", at(1, 5))] },
    });
    const { runs } = await readRuns(get, REPO, "main", WHAT);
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
          const { get } = github({
            "release.yml/runs": { workflow_runs: runs },
            "runs/1/jobs": { jobs: jobs[1] },
            "runs/2/jobs": { jobs: jobs[2] },
            "runs/3/jobs": { jobs: jobs[3] },
          });
          const read = (await readRuns(get, REPO, "main", WHAT)).runs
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
    const { get } = github({
      "release.yml/runs": {
        workflow_runs: [apiRun(1, { updated_at: at(9) }), apiRun(3), apiRun(2)],
      },
      "runs/": { jobs: [apiJob("release", "failure", at(1, 5))] },
    });
    const { pushes } = await readRuns(get, REPO, "main", WHAT);
    expect(pushes.map((p) => p.url.slice(-1))).toEqual(["3", "2", "1"]);
  });

  it("keeps the last finished attempt while a run is run again", async () => {
    const { get } = github({
      "release.yml/runs": { workflow_runs: [apiRun(1, { conclusion: null })] },
      "runs/1/jobs": {
        jobs: [
          apiJob("release", "success", at(1, 0)),
          apiJob("release", "failure", at(2, 0)),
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
      "runs/": { jobs: [apiJob("other", "success", at(1, 5))] },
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
      "went back to 00000000 since 2030-01-10T05:05Z",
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

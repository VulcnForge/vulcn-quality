/**
 * Reads GitHub's own record of a product for blocks 1 and 3 and prints the
 * verdict of ./judge.ts. Two commands, one for each step of
 * .github/workflows/blocks.yml: `answer` (block 1) and `live` (block 3).
 * It takes only the job's own GitHub token, and it only reads.
 */
import fs from "node:fs";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import {
  applyOutsideCauses,
  type Finding,
  judgeReading,
  judgeRelease,
  parseSettings,
  type Push,
  report,
  type Run,
  type Settings,
} from "./judge.ts";

const RUNS_READ = 100;

export type Get = (path: string) => Promise<unknown>;

const newestBy = <T>(time: (one: T) => string) => (a: T, b: T) =>
  Date.parse(time(b)) - Date.parse(time(a));

interface ApiRun {
  id: number;
  html_url: string;
  display_title: string;
  event: string;
  head_sha: string;
  created_at: string;
  /** GitHub moves it on runs that ended months ago, so it is only a bound. */
  updated_at: string;
  conclusion: string | null;
}

interface ApiJob {
  name: string;
  status: string;
  conclusion: string | null;
  completed_at: string | null;
}

/** Each end of the named job in one run: a re-run of the job adds one. */
function atJob(run: ApiRun, jobs: ApiJob[], name: string): Run[] {
  const named = jobs.filter((j) => j.name === name);
  const row = (result: string, completedAt: string | null): Run => ({
    url: run.html_url,
    name: run.display_title,
    sha: run.head_sha,
    createdAt: run.created_at,
    result,
    completedAt,
  });
  // A re-run of the other jobs copies this one, with its old end.
  const ends = new Map(
    named.filter((j) => j.status === "completed" && j.completed_at !== null)
      .map((j) => [j.completed_at, row(j.conclusion!, j.completed_at)]),
  );
  if (ends.size > 0) return [...ends.values()];
  const onItsWay = run.conclusion === null || named.length > 0;
  return [onItsWay ? row("running", null) : row("absent", run.created_at)];
}

/**
 * The runs of one workflow on main at the named job, back to its success that
 * ended last, and the workflow's pushes. Both newest first.
 *
 * The order is the end of the JOB itself. No time of the run gives it: a re-run
 * of the failed jobs moves the run's last start and leaves the end of a job
 * that had passed.
 */
export async function readRuns(
  get: Get,
  repo: string,
  main: string,
  what: { workflow: string; job: string },
): Promise<{ runs: Run[]; pushes: Push[] }> {
  const page = await get(
    `/repos/${repo}/actions/workflows/${
      encodeURIComponent(what.workflow)
    }/runs?branch=${encodeURIComponent(main)}&per_page=${RUNS_READ}`,
  ) as { workflow_runs: ApiRun[] };
  const onMain = page.workflow_runs
    // A change's own branch may be called main too.
    .filter((r) => !r.event.startsWith("pull_request"))
    .sort(newestBy((r) => r.created_at));
  const runs: Run[] = [];
  let lastSuccess = 0;
  for (const run of onMain) {
    // No job of a finished run ended after GitHub last touched that run.
    const over = run.conclusion !== null;
    if (over && Date.parse(run.updated_at) <= lastSuccess) continue;
    const { jobs } = await get(
      `/repos/${repo}/actions/runs/${run.id}/jobs?filter=all&per_page=100`,
    ) as { jobs: ApiJob[] };
    for (const one of atJob(run, jobs, what.job)) {
      runs.push(one);
      if (one.result === "success") {
        lastSuccess = Math.max(lastSuccess, Date.parse(one.completedAt!));
      }
    }
  }
  const pushes = onMain.filter((r) => r.event === "push")
    .map((r) => ({
      url: r.html_url,
      sha: r.head_sha,
      createdAt: r.created_at,
    }));
  // A job on its way has no end yet, so it stands before every other.
  const end = (r: Run) => r.completedAt ?? "9999-12-31T00:00:00Z";
  return { runs: runs.sort(newestBy(end)), pushes };
}

export async function findings(
  command: string,
  get: Get,
  repo: string,
  main: string,
  settings: Settings,
  now: string,
): Promise<Finding[]> {
  const found: Finding[] = [];
  if (command === "answer") {
    for (const reading of settings.answer.readings) {
      const { runs } = await readRuns(get, repo, main, reading);
      found.push(judgeReading(reading, runs, now));
    }
  } else if (command === "live") {
    for (const release of settings.live?.releases ?? []) {
      const { runs, pushes } = await readRuns(get, repo, main, release);
      const back = release.way_back &&
        (await readRuns(get, repo, main, release.way_back)).runs
          .find((r) => r.result === "success");
      found.push(judgeRelease(release, runs, pushes, now, back));
    }
  } else {
    throw new Error(`unknown command: ${command}`);
  }
  return found.map((f) => applyOutsideCauses(f, settings.outside_causes, now));
}

function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/** One block's lines; a record that cannot be read is red, not green. */
export async function verdict(
  command: string,
  get: Get,
  repo: string,
  settings: Settings,
  now: string,
): Promise<{ lines: string[]; failed: boolean }> {
  try {
    const { default_branch: main } = await get(`/repos/${repo}`) as {
      default_branch: string;
    };
    return report(
      await findings(command, get, repo, main, settings, now),
      settings,
    );
  } catch (error) {
    const text = `not read: ${(error as Error).message}`;
    const block = command === "live" ? "block-3" : "block-1";
    return report([{ block, workflow: "", red: true, text }], settings);
  }
}

async function main(command: string): Promise<boolean> {
  const url = need("GITHUB_API_URL");
  const headers = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${need("GITHUB_TOKEN")}`,
    "user-agent": "blocks",
    "x-github-api-version": "2022-11-28",
  };
  const get: Get = async (at) => {
    // A short fault of GitHub is not a red product.
    for (let wait = 5;; wait *= 4) {
      const answer = await fetch(`${url}${at}`, { headers }).catch(() => null);
      if (answer?.ok) return await answer.json();
      if (wait > 20 || (answer && answer.status < 500)) {
        throw new Error(
          `GitHub answered ${answer?.status ?? "nothing"} to ${at}`,
        );
      }
      await setTimeout(wait * 1000);
    }
  };
  const settings = parseSettings(JSON.parse(
    fs.readFileSync(path.join(need("RUNNER_TEMP"), "settings.json"), "utf8"),
  ));
  const { lines, failed } = await verdict(
    command,
    get,
    need("GITHUB_REPOSITORY"),
    settings,
    new Date().toISOString(),
  );
  lines.forEach((line) => console.log(line));
  return failed;
}

if (
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main(process.argv[2] ?? "").then(
    (failed) => {
      process.exitCode = failed ? 1 : 0;
    },
    (error: Error) => {
      // Without its settings a block cannot tell what it may let pass.
      console.log(`::error::not read: ${error.message}`);
      process.exitCode = 1;
    },
  );
}

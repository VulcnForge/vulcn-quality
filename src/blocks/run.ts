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

interface ApiRun {
  id: number;
  html_url: string;
  display_title: string;
  event: string;
  head_sha: string;
  created_at: string;
  /** The start of the run's last attempt: a re-run moves it and nothing else. */
  run_started_at: string;
  conclusion: string | null;
}

interface ApiJob {
  name: string;
  status: string;
  conclusion: string | null;
  completed_at: string | null;
}

/** The last finished attempt of the named job in one run. */
function lastFinished(jobs: ApiJob[], name: string): ApiJob | undefined {
  return jobs
    .filter((j) =>
      j.name === name && j.status === "completed" && j.completed_at !== null
    )
    .sort((a, b) =>
      Date.parse(b.completed_at!) - Date.parse(a.completed_at!)
    )[0];
}

function atJob(run: ApiRun, jobs: ApiJob[], name: string): Run {
  const job = lastFinished(jobs, name);
  const onItsWay = run.conclusion === null || jobs.some((j) => j.name === name);
  return {
    url: run.html_url,
    name: run.display_title,
    sha: run.head_sha,
    createdAt: run.created_at,
    result: job?.conclusion ?? (onItsWay ? "running" : "absent"),
    completedAt: job?.completed_at ?? (onItsWay ? null : run.run_started_at),
  };
}

/**
 * The runs of one workflow on main at the named job, newest start first, back
 * to the first success; and its pushes, newest first. The order is never by
 * `updated_at`, which GitHub moves on runs that ended months ago.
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
  const newestBy = (time: "run_started_at" | "created_at") =>
    page.workflow_runs
      // A change's own branch may be called main too.
      .filter((r) => !r.event.startsWith("pull_request"))
      .sort((a, b) => Date.parse(b[time]) - Date.parse(a[time]));
  const runs: Run[] = [];
  for (const run of newestBy("run_started_at")) {
    const { jobs } = await get(
      `/repos/${repo}/actions/runs/${run.id}/jobs?filter=all&per_page=100`,
    ) as { jobs: ApiJob[] };
    const one = atJob(run, jobs, what.job);
    runs.push(one);
    if (one.result === "success") break;
  }
  const pushes = newestBy("created_at").filter((r) => r.event === "push")
    .map((r) => ({
      url: r.html_url,
      sha: r.head_sha,
      createdAt: r.created_at,
    }));
  return { runs, pushes };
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

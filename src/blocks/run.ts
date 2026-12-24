/**
 * The stop's reader: GitHub's own record in, one verdict out. Three commands,
 * one for each step of .github/workflows/blocks.yml:
 *
 *   answer   block 1, the product's live readings
 *   live     block 3, the product's release job
 *   refresh  on main: asks GitHub to run the stop again on each open change
 *            whose recorded verdict is no longer the right one
 *
 * It takes only the job's own GitHub token. The settings are read from the
 * product's main branch, so a change cannot switch off the stop for itself.
 */
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  applyOutsideCauses,
  type Finding,
  isRefused,
  judgeReading,
  judgeRelease,
  onChange,
  onMain,
  parseSettings,
  type Run,
  type Settings,
} from "./stop.ts";

/** The called job's name in blocks.yml; GitHub shows `<caller's job> / the-stop`. */
export const STOP_JOB = "the-stop";
const RUNS_READ = 100;

export interface GitHub {
  get(path: string): Promise<unknown>;
  post(path: string): Promise<number>;
}

interface ApiRun {
  id: number;
  html_url: string;
  event: string;
  head_sha: string;
  created_at: string;
  updated_at: string;
  conclusion: string | null;
}

interface ApiJob {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  completed_at: string | null;
}

interface ApiChange {
  number: number;
  head: { sha: string };
  labels: { name: string }[];
}

/** One run's result at the named job, over all its attempts: the last finished one. */
function atJob(run: ApiRun, jobs: ApiJob[], name: string): Run {
  const base = {
    url: run.html_url,
    event: run.event,
    sha: run.head_sha,
    createdAt: run.created_at,
  };
  const named = jobs.filter((j) => j.name === name);
  const finished = named
    .filter((j) => j.status === "completed" && j.completed_at !== null)
    .sort((a, b) => Date.parse(b.completed_at!) - Date.parse(a.completed_at!));
  if (finished[0]) {
    return {
      ...base,
      result: finished[0].conclusion ?? "unknown",
      completedAt: finished[0].completed_at,
    };
  }
  if (named.length > 0 || run.conclusion === null) {
    return { ...base, result: "running", completedAt: null };
  }
  return { ...base, result: "absent", completedAt: run.updated_at };
}

/** The runs on main at the named job, newest first, back to the first success. */
export async function readRuns(
  github: GitHub,
  repo: string,
  main: string,
  what: { workflow: string; job: string },
  newestBy: "created_at" | "updated_at",
): Promise<Run[]> {
  const page = await github.get(
    `/repos/${repo}/actions/workflows/${
      encodeURIComponent(what.workflow)
    }/runs?branch=${encodeURIComponent(main)}&per_page=${RUNS_READ}`,
  ) as { workflow_runs: ApiRun[] };
  const runs = page.workflow_runs
    .filter((r) => !r.event.startsWith("pull_request"))
    .sort((a, b) => Date.parse(b[newestBy]) - Date.parse(a[newestBy]));
  const read: Run[] = [];
  for (const run of runs) {
    const { jobs } = await github.get(
      `/repos/${repo}/actions/runs/${run.id}/jobs?filter=all&per_page=100`,
    ) as { jobs: ApiJob[] };
    read.push(atJob(run, jobs, what.job));
    if (read[read.length - 1].result === "success") break;
  }
  return read;
}

export async function findings(
  command: "answer" | "live",
  github: GitHub,
  repo: string,
  main: string,
  settings: Settings,
  now: string,
): Promise<Finding[]> {
  const found: Finding[] = [];
  if (command === "answer") {
    for (const reading of settings.answer.readings) {
      const runs = await readRuns(github, repo, main, reading, "updated_at");
      found.push(judgeReading(reading, runs, now));
    }
  } else if (settings.live) {
    for (const release of settings.live.releases) {
      const runs = await readRuns(github, repo, main, release, "created_at");
      found.push(judgeRelease(release, runs, now));
    }
  }
  return found.map((f) =>
    applyOutsideCauses(f, settings.answer.outside_causes, now)
  );
}

/** The change a run is about: a pull request, or its entry in a merge queue. */
export function changeNumber(event: Record<string, unknown>): number | null {
  const change = event.pull_request as { number?: number } | undefined;
  if (change?.number) return change.number;
  const group = event.merge_group as { head_ref?: string } | undefined;
  const entry = /\/pr-(\d+)-[0-9a-f]+$/.exec(group?.head_ref ?? "");
  return entry ? Number(entry[1]) : null;
}

/** Runs the stop again on each open change whose recorded verdict is out of date. */
export async function refresh(
  github: GitHub,
  repo: string,
  main: string,
  caller: string,
  found: Finding[],
  answer: Settings["answer"],
): Promise<string[]> {
  const lines: string[] = [];
  const changes = await github.get(
    `/repos/${repo}/pulls?state=open&base=${
      encodeURIComponent(main)
    }&per_page=100`,
  ) as ApiChange[];
  for (const change of changes) {
    const labels = change.labels.map((l) => l.name);
    const right = answer.refuses &&
        isRefused(found, labels, answer.repair_label)
      ? "failure"
      : "success";
    const { workflow_runs: runs } = await github.get(
      `/repos/${repo}/actions/workflows/${
        encodeURIComponent(caller)
      }/runs?event=pull_request&head_sha=${change.head.sha}&per_page=1`,
    ) as { workflow_runs: ApiRun[] };
    if (!runs[0]) {
      lines.push(`#${change.number} has no run of ${caller} at its head yet`);
      continue;
    }
    const { jobs } = await github.get(
      `/repos/${repo}/actions/runs/${runs[0].id}/jobs?per_page=100`,
    ) as { jobs: ApiJob[] };
    const stop = jobs.find((j) => j.name.endsWith(`/ ${STOP_JOB}`));
    if (!stop || stop.status !== "completed" || stop.conclusion === right) {
      continue;
    }
    const status = await github.post(
      `/repos/${repo}/actions/jobs/${stop.id}/rerun`,
    );
    lines.push(
      `#${change.number} read ${stop.conclusion}, now ${right}: ` +
        (status < 300
          ? "asked GitHub to run the stop again"
          : `GitHub refused to run the stop again (${status})`),
    );
  }
  return lines;
}

function fromApi(url: string, token: string): GitHub {
  const call = (method: string, at: string): Promise<Response> =>
    fetch(`${url}${at}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": "blocks",
        "x-github-api-version": "2022-11-28",
      },
    });
  return {
    async get(at) {
      const answer = await call("GET", at);
      if (!answer.ok) {
        throw new Error(`GitHub answered ${answer.status} to ${at}`);
      }
      return await answer.json();
    },
    async post(at) {
      return (await call("POST", at)).status;
    },
  };
}

function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

async function main(command: string): Promise<number> {
  const github = fromApi(need("GITHUB_API_URL"), need("GITHUB_TOKEN"));
  const repo = need("GITHUB_REPOSITORY");
  const work = need("RUNNER_TEMP");
  const settings = parseSettings(
    JSON.parse(fs.readFileSync(path.join(work, "settings.json"), "utf8")),
  );
  const { default_branch: branch } = await github.get(`/repos/${repo}`) as {
    default_branch: string;
  };
  const kept = (block: string): string => path.join(work, `${block}.json`);

  if (command === "refresh") {
    const found = ["answer", "live"].flatMap((block) =>
      JSON.parse(fs.readFileSync(kept(block), "utf8")) as Finding[]
    );
    // <owner>/<repo>/.github/workflows/<file>@<ref>: the product's calling file.
    const caller = path.basename(need("GITHUB_WORKFLOW_REF").split("@")[0]);
    const lines = await refresh(
      github,
      repo,
      branch,
      caller,
      found,
      settings.answer,
    );
    lines.forEach((line) => console.log(line));
    return 0;
  }
  if (command !== "answer" && command !== "live") {
    throw new Error(`unknown command: ${command}`);
  }

  const now = new Date().toISOString();
  const found = await findings(command, github, repo, branch, settings, now);
  fs.writeFileSync(kept(command), JSON.stringify(found));
  const event = JSON.parse(fs.readFileSync(need("GITHUB_EVENT_PATH"), "utf8"));
  if (event.pull_request === undefined && event.merge_group === undefined) {
    // A run on main refuses nothing, so it stays green; ALARM is its result.
    onMain(found, settings.live?.back).forEach((line) => console.log(line));
    return 0;
  }
  const number = changeNumber(event);
  const labels = number === null
    ? []
    : (await github.get(`/repos/${repo}/pulls/${number}`) as ApiChange)
      .labels.map((l) => l.name);
  const verdict = onChange(found, labels, settings.answer);
  verdict.lines.forEach((line) => console.log(line));
  return verdict.refused ? 1 : 0;
}

if (
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main(process.argv[2] ?? "").then(
    (code) => {
      process.exitCode = code;
    },
    (error: Error) => {
      // What cannot be read is not green: a check that cannot judge refuses.
      console.log(`::error::the stop could not read: ${error.message}`);
      process.exitCode = 1;
    },
  );
}

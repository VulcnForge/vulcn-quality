/**
 * Reads GitHub's own record of a product and prints the verdict of one block.
 * One command for each step of the shared workflows: `answer` (block 1) and
 * `live` (block 3) of .github/workflows/blocks.yml, `borrowed` (block 4) and
 * `checks` (block 6) of blocks-week.yml, `tracks` (block 2) and `unused`
 * (block 7) of blocks-change.yml.
 * It takes only the job's own GitHub token, and it only reads.
 */
import fs from "node:fs";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { type Beside, judgeAdded, judgeTracks } from "./change.ts";
import { judgeReading, judgeRelease, type Push, type Run } from "./judge.ts";
import { applyOutsideCauses, type Finding, report } from "./report.ts";
import { parseSettings, type Settings } from "./settings.ts";
import { collisions, copiedBlocks, git, unusedNames } from "./tree.ts";
import {
  type Change,
  CHANGES_READ,
  type Check,
  judgeBorrowed,
  judgeChecks,
} from "./week.ts";

const RUNS_READ = 100;

export interface GitHub {
  get(path: string): Promise<unknown>;
  ask(query: string, variables: Record<string, unknown>): Promise<unknown>;
}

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
  { get }: GitHub,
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

/** The required checks of the main branch, as GitHub holds them. */
async function readRequired(
  { get }: GitHub,
  repo: string,
  main: string,
): Promise<string[]> {
  const { protection } = await get(
    `/repos/${repo}/branches/${encodeURIComponent(main)}`,
  ) as {
    protection?: { required_status_checks?: { contexts?: string[] } };
  };
  const required = protection?.required_status_checks?.contexts ?? [];
  if (required.length === 0) throw new Error(`${main} requires no check`);
  return required;
}

const FINISHED_CHANGES =
  `query($owner: String!, $name: String!, $main: String!, $after: String) {
  repository(owner: $owner, name: $name) {
    pullRequests(first: 10, after: $after, baseRefName: $main,
      states: [MERGED, CLOSED], orderBy: {field: CREATED_AT, direction: DESC}) {
      pageInfo { endCursor hasNextPage }
      nodes { number commits(last: 30) { nodes { commit { statusCheckRollup {
        contexts(first: 100) { nodes {
          ... on CheckRun { name conclusion startedAt completedAt }
          ... on StatusContext { context state }
        } } } } } } }
    }
  }
}`;

/** A job (`name`) or a status that a reviewer posted (`context`). */
interface ApiContext {
  name?: string;
  conclusion?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  context?: string;
  state?: string;
}

interface ApiChanges {
  repository: {
    pullRequests: {
      pageInfo: { endCursor: string | null; hasNextPage: boolean };
      nodes: {
        number: number;
        commits: {
          nodes: {
            commit: {
              statusCheckRollup: { contexts: { nodes: ApiContext[] } } | null;
            };
          }[];
        };
      }[];
    };
  };
}

const RED = ["FAILURE", "ERROR", "TIMED_OUT"];

/** What one check said, or nothing while it has no result. */
function atCheck(one: ApiContext): Check[] {
  const result = one.conclusion ?? one.state;
  if (!result) return [];
  const { startedAt, completedAt } = one;
  // One that was skipped or cancelled does not say how long it takes.
  const ran = ["SUCCESS", "FAILURE", "TIMED_OUT"].includes(result);
  return [{
    name: one.name ?? one.context ?? "",
    red: RED.includes(result),
    ...(ran && startedAt && completedAt
      ? {
        minutes: (Date.parse(completedAt) - Date.parse(startedAt)) / 60_000,
      }
      : {}),
  }];
}

/** The newest finished changes, merged or closed, newest first. */
export async function readChanges(
  github: GitHub,
  repo: string,
  main: string,
): Promise<Change[]> {
  const [owner, name] = repo.split("/");
  const changes: Change[] = [];
  for (let after: string | null = null; changes.length < CHANGES_READ;) {
    const answer = await github.ask(FINISHED_CHANGES, {
      owner,
      name,
      main,
      after,
    }) as ApiChanges;
    const { nodes, pageInfo } = answer.repository.pullRequests;
    changes.push(...nodes.map(({ number, commits }) => ({
      number,
      commits: commits.nodes.map(({ commit }) =>
        (commit.statusCheckRollup?.contexts.nodes ?? []).flatMap(atCheck)
      ),
    })));
    if (!pageInfo.hasNextPage) break;
    after = pageInfo.endCursor;
  }
  await addQueueReds(github, repo, changes);
  return changes;
}

/** A merge queue tests a commit of its own, so its reds stand on no change. */
async function addQueueReds(
  { get }: GitHub,
  repo: string,
  changes: Change[],
): Promise<void> {
  const { workflow_runs } = await get(
    `/repos/${repo}/actions/runs?event=merge_group&status=failure&per_page=${RUNS_READ}`,
  ) as { workflow_runs: (ApiRun & { head_branch: string })[] };
  const tested: Record<string, Check[]> = {};
  for (const run of workflow_runs) {
    const number = Number(/\/pr-(\d+)-/.exec(run.head_branch)?.[1]);
    const change = changes.find((c) => c.number === number);
    if (!change) continue;
    const { jobs } = await get(
      `/repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`,
    ) as { jobs: ApiJob[] };
    // One commit has several workflows, and so several runs.
    if (!tested[run.head_sha]) {
      change.commits.push(tested[run.head_sha] = []);
    }
    tested[run.head_sha].push(
      ...jobs.filter((j) => RED.includes(j.conclusion?.toUpperCase() ?? ""))
        .map((j) => ({ name: j.name, red: true })),
    );
  }
}

/** An open change as GitHub lists it. */
interface Pull {
  number: number;
  title: string;
  draft: boolean;
  created_at: string;
  user: { login: string };
}
const byDependabot = (p: Pull) => p.user.login === "dependabot[bot]";

/** The open changes of Dependabot, oldest first. */
async function readUpdates({ get }: GitHub, repo: string) {
  // Without its settings file it opens no change, and none waiting reads green.
  await get(`/repos/${repo}/contents/.github/dependabot.yml`);
  const open = await get(
    `/repos/${repo}/pulls?state=open&sort=created&direction=asc&per_page=100`,
  ) as Pull[];
  return open.filter(byDependabot)
    .map(({ number, title, created_at }) => ({
      number,
      title,
      createdAt: created_at,
    }));
}

/** The product's files at one change, merged on main. */
export interface Checkout {
  /** The product's own folder; its HEAD is the change, HEAD^1 is main. */
  change: string;
  /** Main's files. */
  main: string;
  /** A folder to write in. */
  work: string;
  /** The change's number; none in a merge queue. */
  number?: number;
}

async function readBeside(
  { get }: GitHub,
  repo: string,
  main: string,
  { change, number }: Checkout,
): Promise<Beside[]> {
  const open = await get(
    `/repos/${repo}/pulls?state=open&base=${
      encodeURIComponent(main)
    }&per_page=100`,
  ) as Pull[];
  // Dependabot makes its own change anew when it no longer merges, and a draft
  // is not offered for a merge yet.
  const beside = open.filter((p) =>
    p.number !== number && !p.draft && !byDependabot(p)
  );
  if (beside.length > 0) {
    git(
      change,
      "fetch",
      "--quiet",
      "origin",
      ...beside.map((p) =>
        `+refs/pull/${p.number}/head:refs/beside/${p.number}`
      ),
    );
  }
  return beside.map((p) => {
    const theirs = `refs/beside/${p.number}`;
    // What that change does not merge with main already is not this one's.
    const before = collisions(change, "HEAD^1", theirs);
    return {
      number: p.number,
      title: p.title,
      collides: collisions(change, "HEAD", theirs)
        .filter((file) => !before.includes(file)),
    };
  });
}

/** What one block finds; undefined when the settings leave the block out. */
export async function findings(
  command: string,
  github: GitHub,
  repo: string,
  main: string,
  settings: Settings,
  now: string,
  at?: Checkout,
): Promise<Finding[] | undefined> {
  const { answer, live, tracks, borrowed, checks, unused } = settings;
  const found: Finding[] = [];
  switch (command) {
    case "answer":
      if (!answer) return undefined;
      for (const reading of answer.readings) {
        const { runs } = await readRuns(github, repo, main, reading);
        found.push(judgeReading(reading, runs, now));
      }
      break;
    case "live":
      if (!live) return undefined;
      for (const release of live.releases) {
        const { runs, pushes } = await readRuns(github, repo, main, release);
        const back = release.way_back &&
          (await readRuns(github, repo, main, release.way_back)).runs
            .find((r) => r.result === "success");
        found.push(judgeRelease(release, runs, pushes, now, back));
      }
      break;
    case "tracks":
      if (!tracks) return undefined;
      return [
        at!.number === undefined
          ? {
            block: "block-2",
            red: false,
            text: "the merge queue tests each change on the one before it",
          }
          : judgeTracks(at!.number, await readBeside(github, repo, main, at!)),
      ];
    case "unused": {
      if (!unused) return undefined;
      const names = path.join(at!.change, unused.names);
      const copies = path.join(at!.change, unused.copies);
      return [
        judgeAdded("block-7", "unused names", {
          main: unusedNames(at!.main, names, at!.work),
          change: unusedNames(at!.change, names, at!.work),
        }),
        judgeAdded(
          "block-7",
          "copied blocks",
          copiedBlocks(at!.change, "HEAD^1", copies, unused, at!.work),
        ),
      ];
    }
    case "borrowed":
      return borrowed &&
        [judgeBorrowed(borrowed, await readUpdates(github, repo), now)];
    case "checks":
      return checks && judgeChecks(
        checks,
        await readRequired(github, repo, main),
        await readChanges(github, repo, main),
      );
    default:
      throw new Error(`unknown command: ${command}`);
  }
  return found.map((f) => applyOutsideCauses(f, settings.outside_causes, now));
}

function need(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const BLOCKS: Record<string, Finding["block"]> = {
  answer: "block-1",
  tracks: "block-2",
  live: "block-3",
  borrowed: "block-4",
  checks: "block-6",
  unused: "block-7",
};

/** One block's lines; a record that cannot be read is red, not green. */
export async function verdict(
  command: string,
  github: GitHub,
  repo: string,
  settings: Settings,
  now: string,
  at?: Checkout,
): Promise<{ lines: string[]; failed: boolean }> {
  const block = BLOCKS[command];
  try {
    const { default_branch: main } = await github.get(`/repos/${repo}`) as {
      default_branch: string;
    };
    const found = await findings(
      command,
      github,
      repo,
      main,
      settings,
      now,
      at,
    );
    return found
      ? report(found, settings)
      : { lines: [`OFF ${block}: not in the settings`], failed: false };
  } catch (error) {
    const text = `not read: ${(error as Error).message}`;
    return report([{ block, red: true, text }], settings);
  }
}

async function main(command: string): Promise<boolean> {
  const headers = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${need("GITHUB_TOKEN")}`,
    "user-agent": "blocks",
    "x-github-api-version": "2022-11-28",
  };
  const read = async (url: string, init: RequestInit = {}) => {
    // A short fault of GitHub is not a red product.
    for (let wait = 5;; wait *= 4) {
      const answer = await fetch(url, { ...init, headers }).catch(() => null);
      if (answer?.ok) return await answer.json();
      if (wait > 20 || (answer && answer.status < 500)) {
        throw new Error(
          `GitHub answered ${answer?.status ?? "nothing"} to ${url}`,
        );
      }
      await setTimeout(wait * 1000);
    }
  };
  const github: GitHub = {
    get: (at) => read(`${need("GITHUB_API_URL")}${at}`),
    ask: async (query, variables) => {
      const { data, errors } = await read(need("GITHUB_GRAPHQL_URL"), {
        method: "POST",
        body: JSON.stringify({ query, variables }),
      });
      if (errors) throw new Error(`GitHub answered ${JSON.stringify(errors)}`);
      return data;
    },
  };
  const work = need("RUNNER_TEMP");
  const settings = parseSettings(JSON.parse(
    fs.readFileSync(path.join(work, "settings.json"), "utf8"),
  ));
  const { PRODUCT, CHANGE } = process.env;
  const at = PRODUCT === undefined ? undefined : {
    change: path.resolve(PRODUCT),
    main: path.join(work, "main"),
    work,
    number: CHANGE ? Number(CHANGE) : undefined,
  };
  const { lines, failed } = await verdict(
    command,
    github,
    need("GITHUB_REPOSITORY"),
    settings,
    new Date().toISOString(),
    at,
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

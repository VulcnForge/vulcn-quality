/**
 * Blocks 1 and 3 of the shared set, as pure logic: is the product's live
 * answer right and fresh, and is what is live what main holds?
 *
 * It judges the JOB's result and never the whole run's: GitHub shows a run
 * green when its job was skipped. No network here; ./run.ts reads GitHub.
 */

import type { Finding } from "./report.ts";
import type { Reading, Release } from "./settings.ts";

/** One end of the one job named, in a run of a product's workflow. */
export interface Run {
  url: string;
  /** The run's own name, as GitHub shows it. */
  name: string;
  sha: string;
  createdAt: string;
  /** The job's conclusion, "running", or "absent" when the run has no such job. */
  result: string;
  completedAt: string | null;
}

/** A commit that main's push gave to a release workflow. */
export interface Push {
  url: string;
  sha: string;
  createdAt: string;
}

const minute = (iso: string): string => `${iso.slice(0, 16)}Z`;
const short = (sha: string): string => sha.slice(0, 8);

/** `runs`: the job that ended last first, back to the first success or the end. */
export function judgeReading(
  reading: Reading,
  runs: Run[],
  now: string,
): Finding {
  const { workflow, job, max_age_hours } = reading;
  const say = (red: boolean, what: string): Finding => ({
    block: "block-1",
    workflow,
    red,
    text: `${workflow} ${what}`,
  });
  const finished = runs.filter((r) => r.completedAt !== null);
  const newest = finished[0];
  if (!newest) return say(true, "has no finished run");
  if (newest.result !== "success") {
    const lastSuccess = finished.findIndex((r) => r.result === "success");
    const inARow = lastSuccess < 0 ? finished.length : lastSuccess;
    return say(
      true,
      `red since ${minute(finished[inARow - 1].completedAt!)}, runs in a ` +
        `row: ${inARow}; job "${job}" reads ${newest.result}: ${newest.url}`,
    );
  }
  const due = Date.parse(newest.completedAt!) + max_age_hours * 3600_000;
  if (Date.parse(now) > due) {
    return say(
      true,
      `late since ${minute(new Date(due).toISOString())}: its last success ` +
        `is older than ${max_age_hours} hours: ${newest.url}`,
    );
  }
  return say(false, `right at ${minute(newest.completedAt!)}`);
}

/**
 * `runs` as above: a release workflow runs one release at a time, so the
 * success that ended last is what is live, a re-run of an old one included.
 * `pushes`: every commit that owes a release, newest first. The live release
 * delivers its own commit and every one before it, so a failed, skipped,
 * cancelled or never-started release is one case: still owed.
 * `back`: the newest way back that ended in success, if the product has one. It
 * is live from then on, and red unless it brought main's newest commit back.
 */
export function judgeRelease(
  release: Release,
  runs: Run[],
  pushes: Push[],
  now: string,
  back?: Run,
): Finding {
  const { workflow, job, max_wait_minutes } = release;
  const say = (red: boolean, what: string): Finding => ({
    block: "block-3",
    workflow,
    red,
    text: `${workflow}: ${what}`,
  });
  const at = runs.findIndex((r) => r.result === "success");
  let live: Push = runs[at];
  if (!live) {
    return say(true, `no release ended in success, runs read: ${runs.length}`);
  }
  if (
    back && Date.parse(back.completedAt!) > Date.parse(runs[at].completedAt!)
  ) {
    const to = /\b[0-9a-f]{40}\b/.exec(back.name)?.[0];
    // What main held when it ended: a push after it has the usual wait.
    const main = pushes.find((p) =>
      Date.parse(p.createdAt) <= Date.parse(back.completedAt!)
    ) ?? live;
    if (!to || to !== main.sha) {
      return say(
        true,
        `live went back to ${
          to ? short(to) : "a commit its run does not name"
        } ` +
          `since ${minute(back.completedAt!)}: ${back.url}`,
      );
    }
    live = { ...main, url: back.url };
  }
  const owed = pushes.filter((p) =>
    p.sha !== live.sha && Date.parse(p.createdAt) > Date.parse(live.createdAt)
  );
  if (owed.length === 0) return say(false, `live runs ${short(live.sha)}`);
  const first = owed[owed.length - 1];
  const newest = runs.slice(0, at).find((r) => r.url === owed[0].url);
  if (
    Date.parse(now) - Date.parse(first.createdAt) > max_wait_minutes * 60_000
  ) {
    return say(
      true,
      `live is behind main since ${minute(first.createdAt)}, releases owed: ` +
        `${owed.length}; ` +
        (newest
          ? `job "${job}" of the newest one reads ${newest.result}: ${newest.url}`
          : `an older one came live after it: ${live.url}`),
    );
  }
  return say(
    false,
    `live runs ${short(live.sha)}; releases on their way: ${owed.length}`,
  );
}

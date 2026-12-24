/**
 * Blocks 4 and 6 of the shared set, as pure logic, read once a week: are the
 * borrowed parts kept current, and does each required check earn its place and
 * answer in time? No network here; ./run.ts reads GitHub.
 */
import type { Finding } from "./report.ts";
import type { Settings } from "./settings.ts";

/** An open change that brings a borrowed part up to date. */
export interface Update {
  number: number;
  title: string;
  createdAt: string;
}

export function judgeBorrowed(
  { max_wait_days }: NonNullable<Settings["borrowed"]>,
  updates: Update[],
  now: string,
): Finding {
  const latest = Date.parse(now) - max_wait_days * 86_400_000;
  const late = updates.filter((u) => Date.parse(u.createdAt) < latest);
  const red = late.length > 0;
  return {
    block: "block-4",
    red,
    text: red
      ? `updates waiting more than ${max_wait_days} days: ${late.length}: ` +
        late.map((u) => `#${u.number} ${u.title}`).join(", ")
      : `updates open: ${updates.length}, none older than ${max_wait_days} days`,
  };
}

/** What one check said on one commit. */
export interface Check {
  name: string;
  red: boolean;
  /** How long it ran; none for one that did not run, or that is no job. */
  minutes?: number;
}

/** One finished change: what its checks said on each of its commits. */
export interface Change {
  number: number;
  commits: Check[][];
}

/** How many changes are read. */
export const CHANGES_READ = 100;
/** How many a check must have seen: the oldest ones may hold no check at all. */
const CHANGES_JUDGED = 90;
/** The newest changes that say how long a check takes today. */
const CHANGES_TIMED = 20;

/**
 * A required check earns its place when it was the only red required one on a
 * commit: without it, that commit could have merged. One that never was is red,
 * until it is dropped or its risk stands in the settings. One that is slower
 * than the settings allow is red whatever it finds. `changes`: newest first.
 */
export function judgeChecks(
  { keep, max_minutes }: NonNullable<Settings["checks"]>,
  required: string[],
  changes: Change[],
): Finding[] {
  const say = (red: boolean, text: string): Finding => ({
    block: "block-6",
    red,
    text,
  });
  const reported = (change: Change, name: string) =>
    change.commits.some((checks) => checks.some((c) => c.name === name));
  const judge = (name: string): Finding => {
    // The changes before its first day say nothing on it.
    const seen = changes.map((c) => reported(c, name)).lastIndexOf(true) + 1;
    const reds = changes.map(({ commits }) =>
      commits.map((checks) =>
        checks.filter((c) => c.red && required.includes(c.name))
          .map((c) => c.name)
      ).filter((names) => names.includes(name))
    ).filter((commits) => commits.length > 0);
    const alone =
      reds.filter((commits) =>
        commits.some((names) => names.every((n) => n === name))
      ).length;
    const minutes = changes.filter((c) => reported(c, name))
      .slice(0, CHANGES_TIMED).flatMap(({ commits }) => commits.flat())
      .flatMap((c) => c.name === name ? c.minutes ?? [] : [])
      .sort((a, b) => a - b);
    // Not the middle one: a check that mostly has nothing to do reads fast.
    const time = minutes[Math.ceil(minutes.length * 0.9) - 1] ?? 0;
    const read =
      `${name}: red on ${reds.length} of ${seen} changes, the only ` +
      `red one on ${alone}` +
      (time > 0 ? `; 9 of 10 runs end in ${time.toFixed(1)} minutes` : "");
    if (time > max_minutes) {
      return say(true, `${read}, more than ${max_minutes}`);
    }
    if (alone > 0) return say(false, read);
    if (Object.hasOwn(keep, name)) {
      return say(false, `${read}; kept for: ${keep[name]}`);
    }
    return seen < CHANGES_JUDGED
      ? say(false, `${read}; judged at ${CHANGES_JUDGED} changes`)
      : say(true, `${read}; drop it, or write its risk in checks.keep`);
  };
  return Object.keys(keep).filter((name) => !required.includes(name))
    .map((name) =>
      say(true, `${name}: kept in the settings, but no required check`)
    )
    .concat(required.map(judge));
}

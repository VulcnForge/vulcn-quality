/**
 * Blocks 4 and 6 of the shared set, as pure logic, read once a week: are the
 * borrowed parts kept current, and does each required check still earn its
 * place? No network here; ./run.ts reads GitHub.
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

/** One finished change, and the checks that reported on it. */
export interface Change {
  number: number;
  reported: string[];
  /** Its red checks, for each of its commits that had one. */
  reds: string[][];
}

/** How many changes a check is judged on. */
export const CHANGES_READ = 100;

/**
 * A required check earns its place when it was the only red one on a commit of a
 * change: without it, that commit could have merged. One that never was is red, until it is
 * dropped or its risk stands in the settings. `changes`: newest first.
 */
export function judgeChecks(
  { keep }: NonNullable<Settings["checks"]>,
  required: string[],
  changes: Change[],
): Finding[] {
  const say = (red: boolean, text: string): Finding => ({
    block: "block-6",
    red,
    text,
  });
  const notRequired = Object.keys(keep)
    .filter((name) => !required.includes(name))
    .map((name) => {
      const n = changes.filter((c) => c.reported.includes(name)).length;
      return say(
        true,
        `${name}: kept in the settings, but it is not a required check and ` +
          `reported on ${n} of ${changes.length} changes`,
      );
    });
  return notRequired.concat(required.map((name) => {
    const first = changes.map((c) => c.reported.includes(name))
      .lastIndexOf(true);
    const red = changes.filter((c) => c.reds.flat().includes(name)).length;
    const alone = changes.filter((c) =>
      c.reds.some((reds) =>
        reds.includes(name) &&
        reds.every((r) =>
          r === name || !required.includes(r)
        )
      )
    ).length;
    const read = `${name}: red on ${red} of ${first + 1} changes, the only ` +
      `red one on ${alone}`;
    if (alone > 0) return say(false, read);
    if (name in keep) return say(false, `${read}; kept for: ${keep[name]}`);
    if (first + 1 < CHANGES_READ) {
      return say(false, `${read}; judged at ${CHANGES_READ} changes`);
    }
    return say(true, `${read}; drop it, or write its risk in checks.keep`);
  }));
}

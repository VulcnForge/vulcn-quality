/**
 * Block 4 of the shared set, as pure logic, read once a week: are the borrowed
 * parts kept current? No network here; ./run.ts reads GitHub.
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

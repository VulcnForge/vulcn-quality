/**
 * Blocks 2 and 7 of the shared set, as pure logic, read on each change:
 * what does it add that main does not have? An old fault of the product stays
 * out of a change's way; ./tree.ts reads both trees with the open tools.
 */
import type { Finding } from "./report.ts";

/** Each entry names one fault: where it stands and what it is. */
export interface Faults {
  main: string[];
  change: string[];
}

export function judgeAdded(
  block: Finding["block"],
  what: string,
  { main, change }: Faults,
): Finding {
  const added = change.filter((fault) => !main.includes(fault));
  const removed = main.filter((fault) => !change.includes(fault));
  const red = added.length > 0;
  return {
    block,
    red,
    text: red
      ? `${what} added: ${added.length}: ${added.join(", ")}`
      : `${what}: ${change.length}, none added, ${removed.length} removed`,
  };
}

/** Another open change, and the files in which it and this one collide. */
export interface Beside {
  number: number;
  title: string;
  collides: string[];
}

/** Of two changes that collide the newer one is red, so that one can merge. */
export function judgeTracks(change: number, beside: Beside[]): Finding {
  const hit = beside.filter((b) => b.collides.length > 0);
  const older = hit.filter((b) => b.number < change);
  const named = (pairs: Beside[]) =>
    pairs.map((b) => `#${b.number} (${b.title}) in ${b.collides.join(", ")}`)
      .join("; ");
  const red = older.length > 0;
  return {
    block: "block-2",
    red,
    text: red
      ? `#${change} collides with an older open change: ${named(older)}`
      : `open changes beside #${change}: ${beside.length}, ` +
        (hit.length > 0
          ? `and it goes before the newer ones that collide: ${named(hit)}`
          : "each merges with it"),
  };
}

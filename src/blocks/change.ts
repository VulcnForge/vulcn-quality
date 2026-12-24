/**
 * Blocks 2, 5 and 7 of the shared set, as pure logic, read on each change:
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

export function judgeTracks(change: number, beside: Beside[]): Finding {
  const hit = beside.filter((b) => b.collides.length > 0);
  const red = hit.length > 0;
  return {
    block: "block-2",
    red,
    text: red
      ? hit.map((b) =>
        `#${change} and #${b.number} (${b.title}) both edit ` +
        `${b.collides.join(", ")}, and only one of them merges as it stands`
      ).join("; ")
      : `open changes beside #${change}: ${beside.length}, each merges with it`,
  };
}

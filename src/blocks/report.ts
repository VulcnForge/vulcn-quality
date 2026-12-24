/**
 * What a block says: one line for each thing it read, and exactly one ALARM
 * line when it is red. The run's log on GitHub is the alarm log.
 */
import type { OutsideCause, Settings } from "./settings.ts";

export interface Finding {
  block: "block-1" | "block-3" | "block-4" | "block-6";
  /** The workflow read, for blocks 1 and 3: an outside cause names it. */
  workflow?: string;
  red: boolean;
  text: string;
  outsideCause?: OutsideCause;
}

/** Puts the product's named outside cause on a red, until its end hour. */
export function applyOutsideCauses(
  finding: Finding,
  causes: OutsideCause[],
  now: string,
): Finding {
  const cause = causes.find((c) =>
    c.workflow === finding.workflow && Date.parse(now) < Date.parse(c.until)
  );
  return finding.red && cause ? { ...finding, outsideCause: cause } : finding;
}

/** One block's lines, and whether they end the run in failure. */
export function report(
  findings: Finding[],
  settings: Settings,
): { lines: string[]; failed: boolean } {
  const reds = findings.filter((f) => f.red && !f.outsideCause);
  const lines = findings.flatMap((f) => {
    if (f.outsideCause) {
      const { cause, until } = f.outsideCause;
      return [`OUTSIDE ${f.block} ${f.text}; "${cause}" until ${until}`];
    }
    return f.red ? [] : [`GREEN ${f.block} ${f.text}`];
  });
  if (reds.length === 0) return { lines, failed: false };
  const { block } = reds[0];
  const holds = block === "block-1" || block === "block-3";
  const quiet = holds && !settings.stops_merges;
  const back = block === "block-3" ? settings.live?.back : undefined;
  lines.push(
    `ALARM ${block} ${reds.map((f) => f.text).join("; ")}` +
      (back ? `; the way back: ${back}` : "") +
      (quiet ? "; stops_merges is off" : ""),
  );
  return { lines, failed: !quiet };
}

/**
 * The stop — blocks 1 and 3 of the shared set, as pure logic.
 *
 * While a product's live answer is red, late or missing, or its live version is
 * behind its main branch for too long, no change merges there but its repair.
 * It judges the JOB's result and never the whole run's: GitHub shows a run
 * green when its job was skipped. No network here; ./run.ts reads GitHub.
 */

export interface Reading {
  workflow: string;
  job: string;
  max_age_hours: number;
}

export interface Release {
  workflow: string;
  job: string;
  max_wait_minutes: number;
}

/** A red with a cause outside the product: it stops nothing before `until`. */
export interface OutsideCause {
  workflow: string;
  cause: string;
  until: string;
}

export interface Settings {
  answer: {
    readings: Reading[];
    repair_label: string;
    /** false: the check prints what it would refuse and refuses nothing. */
    refuses: boolean;
    outside_causes: OutsideCause[];
  };
  live?: { releases: Release[]; back?: string };
}

/** One run of a product's workflow, with the result of the one job named. */
export interface Run {
  url: string;
  event: string;
  sha: string;
  createdAt: string;
  /** The job's conclusion, "running", or "absent" when the run has no such job. */
  result: string;
  completedAt: string | null;
}

export type Block = "block-1" | "block-3";

export interface Finding {
  block: Block;
  workflow: string;
  red: boolean;
  since: string | null;
  text: string;
  outsideCause?: OutsideCause;
}

const minute = (iso: string): string => `${iso.slice(0, 16)}Z`;
const plus = (iso: string, ms: number): string =>
  new Date(Date.parse(iso) + ms).toISOString();

// ---------------------------------------------------------------- settings

type Row = Record<string, unknown>;

function row(value: unknown, at: string, allowed: string[]): Row {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`settings: ${at} must be a list of names and values`);
  }
  const unknown = Object.keys(value).filter((k) => !allowed.includes(k));
  if (unknown.length > 0) {
    throw new Error(`settings: ${at} has unknown names: ${unknown.join(", ")}`);
  }
  return value as Row;
}

function text(r: Row, name: string, at: string): string {
  const value = r[name];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`settings: ${at}.${name} must be a text`);
  }
  return value;
}

function positive(r: Row, name: string, at: string): number {
  const value = r[name];
  if (typeof value !== "number" || !(value > 0)) {
    throw new Error(`settings: ${at}.${name} must be a number above 0`);
  }
  return value;
}

function list(value: unknown, at: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`settings: ${at} must be a list`);
  return value;
}

/** Reads `answer` and `live`; the other blocks' settings are theirs to read. */
export function parseSettings(raw: unknown): Settings {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("settings: the file must hold names and values");
  }
  const file = raw as Row;
  const answer = row(file.answer, "answer", [
    "readings",
    "repair_label",
    "refuses",
    "outside_causes",
  ]);
  const readings = list(answer.readings, "answer.readings").map((r, i) => {
    const at = `answer.readings[${i}]`;
    const fields = row(r, at, ["workflow", "job", "max_age_hours"]);
    return {
      workflow: text(fields, "workflow", at),
      job: text(fields, "job", at),
      max_age_hours: positive(fields, "max_age_hours", at),
    };
  });
  if (readings.length === 0) {
    throw new Error("settings: answer.readings names no reading");
  }
  if (typeof answer.refuses !== "boolean") {
    throw new Error("settings: answer.refuses must be true or false");
  }
  const outside = list(answer.outside_causes ?? [], "answer.outside_causes")
    .map((c, i) => {
      const at = `answer.outside_causes[${i}]`;
      const fields = row(c, at, ["workflow", "cause", "until"]);
      const until = text(fields, "until", at);
      if (
        !/T\d\d:\d\d.*(Z|[+-]\d\d:\d\d)$/.test(until) ||
        Number.isNaN(Date.parse(until))
      ) {
        throw new Error(
          `settings: ${at}.until must be a date and hour with its zone, such as 2030-01-31T18:00:00Z`,
        );
      }
      return {
        workflow: text(fields, "workflow", at),
        cause: text(fields, "cause", at),
        until,
      };
    });
  const settings: Settings = {
    answer: {
      readings,
      repair_label: text(answer, "repair_label", "answer"),
      refuses: answer.refuses,
      outside_causes: outside,
    },
  };
  if (file.live !== undefined) {
    const live = row(file.live, "live", ["releases", "back"]);
    const releases = list(live.releases, "live.releases").map((r, i) => {
      const at = `live.releases[${i}]`;
      const fields = row(r, at, ["workflow", "job", "max_wait_minutes"]);
      return {
        workflow: text(fields, "workflow", at),
        job: text(fields, "job", at),
        max_wait_minutes: positive(fields, "max_wait_minutes", at),
      };
    });
    if (releases.length === 0) {
      throw new Error("settings: live.releases names no release");
    }
    settings.live = {
      releases,
      ...(live.back === undefined ? {} : { back: text(live, "back", "live") }),
    };
  }
  return settings;
}

// ---------------------------------------------------------------- judging

/** `runs`: newest finish first, read back to the first success or the end. */
export function judgeReading(
  reading: Reading,
  runs: Run[],
  now: string,
): Finding {
  const base = { block: "block-1" as const, workflow: reading.workflow };
  const finished = runs.filter((r) => r.completedAt !== null);
  const newest = finished[0];
  if (!newest) {
    return {
      ...base,
      red: true,
      since: null,
      text: `${reading.workflow} has no finished run`,
    };
  }
  if (newest.result !== "success") {
    const firstSuccess = finished.findIndex((r) => r.result === "success");
    const red = firstSuccess < 0 ? finished : finished.slice(0, firstSuccess);
    const since = red[red.length - 1].completedAt!;
    return {
      ...base,
      red: true,
      since,
      text:
        `${reading.workflow} red since ${minute(since)}, runs red in a row: ` +
        `${red.length}; job "${reading.job}" ended ${newest.result}: ${newest.url}`,
    };
  }
  const lateFrom = plus(newest.completedAt!, reading.max_age_hours * 3600_000);
  if (Date.parse(now) > Date.parse(lateFrom)) {
    return {
      ...base,
      red: true,
      since: lateFrom,
      text: `${reading.workflow} late since ${minute(lateFrom)}: ` +
        `its last success is older than ${reading.max_age_hours} hours: ${newest.url}`,
    };
  }
  return {
    ...base,
    red: false,
    since: null,
    text: `${reading.workflow} ended success at ${minute(newest.completedAt!)}`,
  };
}

/**
 * `runs`: newest creation first, read back to the first success or the end.
 * Each push run is a commit that owes a release; the newest success delivered
 * every commit before it. So failed, skipped, cancelled and never-started
 * releases are one case: still owed.
 */
export function judgeRelease(
  release: Release,
  runs: Run[],
  now: string,
): Finding {
  const base = { block: "block-3" as const, workflow: release.workflow };
  const delivered = runs.findIndex((r) => r.result === "success");
  if (delivered < 0) {
    return {
      ...base,
      red: true,
      since: null,
      text: `${release.workflow}: no release ended success in its last ` +
        `${runs.length} runs`,
    };
  }
  const live = runs[delivered];
  const owed = runs
    .slice(0, delivered)
    .filter((r) => r.event === "push" && r.sha !== live.sha);
  const first = owed[owed.length - 1];
  const waited = first ? Date.parse(now) - Date.parse(first.createdAt) : 0;
  if (first && waited > release.max_wait_minutes * 60_000) {
    return {
      ...base,
      red: true,
      since: first.createdAt,
      text:
        `${release.workflow}: live is behind main since ${
          minute(first.createdAt)
        }, releases owed: ${owed.length}; job "${release.job}" of the newest one reads ` +
        `${owed[0].result}: ${owed[0].url}`,
    };
  }
  return {
    ...base,
    red: false,
    since: null,
    text: `${release.workflow}: live runs ${
      live.sha.slice(0, 8)
    }, released at ${minute(live.completedAt ?? live.createdAt)}${
      first ? `; releases on their way: ${owed.length}` : ""
    }`,
  };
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

// ---------------------------------------------------------------- the verdict

export const stops = (findings: Finding[]): Finding[] =>
  findings.filter((f) => f.red && !f.outsideCause);

/** Whether a change with these labels is refused, before `refuses` is read. */
export const isRefused = (
  findings: Finding[],
  labels: string[],
  repairLabel: string,
): boolean => stops(findings).length > 0 && !labels.includes(repairLabel);

function describe(findings: Finding[]): string {
  return findings.map((f) => f.text).join("; ");
}

function quiet(findings: Finding[]): string[] {
  return findings.flatMap((f) =>
    f.outsideCause
      ? [
        `OUTSIDE ${f.block} ${f.text}; cause named by the product: ` +
        `${f.outsideCause.cause}; it stops nothing before ` +
        `${f.outsideCause.until}`,
      ]
      : f.red
      ? []
      : [`GREEN ${f.block} ${f.text}`]
  );
}

/** What one block prints on a change, and whether that change is refused. */
export function onChange(
  findings: Finding[],
  labels: string[],
  answer: Settings["answer"],
): { lines: string[]; refused: boolean } {
  const reds = stops(findings);
  const lines = quiet(findings);
  if (reds.length === 0) return { lines, refused: false };
  const what = `${reds[0].block} ${describe(reds)}`;
  if (!isRefused(findings, labels, answer.repair_label)) {
    lines.push(`REPAIR ${what}; let through by "${answer.repair_label}"`);
    return { lines, refused: false };
  }
  lines.push(
    answer.refuses
      ? `REFUSED ${what}; only a change labelled "${answer.repair_label}" merges`
      : `WOULD REFUSE ${what}; refusals are off in the settings`,
  );
  return { lines, refused: answer.refuses };
}

/** What one block prints on main: one ALARM line when it is red. */
export function onMain(findings: Finding[], back?: string): string[] {
  const reds = stops(findings);
  const lines = quiet(findings);
  if (reds.length > 0) {
    lines.push(
      `ALARM ${reds[0].block} ${describe(reds)}${
        reds[0].block === "block-3" && back ? `; the way back: ${back}` : ""
      }`,
    );
  }
  return lines;
}

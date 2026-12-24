/**
 * Blocks 1 and 3 of the shared set, as pure logic: is the product's live
 * answer right and fresh, and is what is live what main holds?
 *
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
  /** Puts an earlier commit back; its run's name holds that commit whole. */
  way_back?: { workflow: string; job: string };
}

/** A red whose cause is outside the product: it stops nothing before `until`. */
export interface OutsideCause {
  workflow: string;
  cause: string;
  until: string;
}

export interface Settings {
  /** false: a red block prints its ALARM and the run stays green. */
  stops_merges: boolean;
  outside_causes: OutsideCause[];
  answer: { readings: Reading[] };
  live?: { releases: Release[]; back?: string };
}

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

export type Block = "block-1" | "block-3";

export interface Finding {
  block: Block;
  workflow: string;
  red: boolean;
  text: string;
  outsideCause?: OutsideCause;
}

const minute = (iso: string): string => `${iso.slice(0, 16)}Z`;
const short = (sha: string): string => sha.slice(0, 8);

// ---------------------------------------------------------------- settings

type Row = Record<string, unknown>;

function row(value: unknown, at: string, allowed: string[]): Row {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`settings: ${at} must hold names and values`);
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

/** Each entry of a list, read as a row of the names allowed. */
function rows<T>(
  value: unknown,
  at: string,
  allowed: string[],
  read: (r: Row, at: string) => T,
): T[] {
  if (!Array.isArray(value)) throw new Error(`settings: ${at} must be a list`);
  return value.map((entry, i) =>
    read(row(entry, `${at}[${i}]`, allowed), `${at}[${i}]`)
  );
}

function hour(r: Row, name: string, at: string): string {
  const value = text(r, name, at);
  if (
    !/T\d\d:\d\d.*(Z|[+-]\d\d:\d\d)$/.test(value) ||
    Number.isNaN(Date.parse(value))
  ) {
    throw new Error(
      `settings: ${at}.${name} must be a date and hour with its zone, such as 2030-01-31T18:00:00Z`,
    );
  }
  return value;
}

function wayBack(
  value: unknown,
  at: string,
): { workflow: string; job: string } {
  const r = row(value, at, ["workflow", "job"]);
  return { workflow: text(r, "workflow", at), job: text(r, "job", at) };
}

export function parseSettings(raw: unknown): Settings {
  const file = row(raw, "the file", [
    "stops_merges",
    "outside_causes",
    "answer",
    "live",
  ]);
  if (typeof file.stops_merges !== "boolean") {
    throw new Error("settings: stops_merges must be true or false");
  }
  const answer = row(file.answer, "answer", ["readings"]);
  const readings = rows(
    answer.readings,
    "answer.readings",
    ["workflow", "job", "max_age_hours"],
    (r, at) => ({
      workflow: text(r, "workflow", at),
      job: text(r, "job", at),
      max_age_hours: positive(r, "max_age_hours", at),
    }),
  );
  if (readings.length === 0) {
    throw new Error("settings: answer.readings names no reading");
  }
  const settings: Settings = {
    stops_merges: file.stops_merges,
    outside_causes: rows(
      file.outside_causes ?? [],
      "outside_causes",
      ["workflow", "cause", "until"],
      (r, at) => ({
        workflow: text(r, "workflow", at),
        cause: text(r, "cause", at),
        until: hour(r, "until", at),
      }),
    ),
    answer: { readings },
  };
  if (file.live !== undefined) {
    const live = row(file.live, "live", ["releases", "back"]);
    const releases = rows(
      live.releases,
      "live.releases",
      ["workflow", "job", "max_wait_minutes", "way_back"],
      (r, at) => ({
        workflow: text(r, "workflow", at),
        job: text(r, "job", at),
        max_wait_minutes: positive(r, "max_wait_minutes", at),
        ...(r.way_back === undefined
          ? {}
          : { way_back: wayBack(r.way_back, `${at}.way_back`) }),
      }),
    );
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
 * `back`: the newest way back that ended in success, if the product has one.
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
  const live = runs[at];
  if (!live) {
    return say(true, `no release ended in success, runs read: ${runs.length}`);
  }
  if (
    back && Date.parse(back.completedAt!) > Date.parse(live.completedAt!)
  ) {
    const to = /\b[0-9a-f]{40}\b/.exec(back.name)?.[0];
    if (!to || to !== (pushes[0]?.sha ?? live.sha)) {
      return say(
        true,
        `live went back to ${
          to ? short(to) : "a commit its run does not name"
        } ` +
          `since ${minute(back.completedAt!)}: ${back.url}`,
      );
    }
    return say(false, `live runs ${short(to)}, main's newest release commit`);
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
          : `an older release was run again after it: ${live.url}`),
    );
  }
  return say(
    false,
    `live runs ${short(live.sha)}; releases on their way: ${owed.length}`,
  );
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

/** One block's lines, with exactly one ALARM line when it is red. */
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
  const back = reds[0].block === "block-3" ? settings.live?.back : undefined;
  lines.push(
    `ALARM ${reds[0].block} ${reds.map((f) => f.text).join("; ")}` +
      (back ? `; the way back: ${back}` : "") +
      (settings.stops_merges ? "" : "; stops_merges is off"),
  );
  return { lines, failed: settings.stops_merges };
}

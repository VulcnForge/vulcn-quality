/**
 * The settings file of a product, `blocks.settings.yml`: its shape, and a
 * reading of it that refuses a name it does not know. A block that the file
 * leaves out is off. Contract: docs/contracts/blocks.md.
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
  /** false: a red block 1 or 3 prints its ALARM and the run stays green. */
  stops_merges: boolean;
  outside_causes: OutsideCause[];
  answer?: { readings: Reading[] };
  live?: { releases: Release[]; back?: string };
  /** true: a change is read against every other open change. */
  tracks?: boolean;
  /** `max_wait_days`: how long an update of a borrowed part may stay open. */
  borrowed?: { max_wait_days: number };
  /** `keep`: a required check, and the risk it is kept for. */
  checks?: { keep: Record<string, string> };
  /** `rules`: dependency-cruiser's own settings file; `paths`: what it reads. */
  map?: { rules: string; paths: string[] };
  /** Knip's and jscpd's own settings files; `paths`: where copies are sought. */
  unused?: { names: string; copies: string; paths: string[] };
}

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

function yes(value: unknown, at: string): boolean {
  if (typeof value !== "boolean") {
    throw new Error(`settings: ${at} must be true or false`);
  }
  return value;
}

/** A list of at least one text. */
function texts(r: Row, name: string, at: string): string[] {
  const value = r[name];
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`settings: ${at}.${name} must be a list of texts`);
  }
  return value.map((_, i) =>
    text(value as unknown as Row, `${i}`, `${at}.${name}`)
  );
}

function wayBack(
  value: unknown,
  at: string,
): { workflow: string; job: string } {
  const r = row(value, at, ["workflow", "job"]);
  return { workflow: text(r, "workflow", at), job: text(r, "job", at) };
}

function readAnswer(value: unknown): Settings["answer"] {
  const answer = row(value, "answer", ["readings"]);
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
  return { readings };
}

function readLive(value: unknown): Settings["live"] {
  const live = row(value, "live", ["releases", "back"]);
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
  return {
    releases,
    ...(live.back === undefined ? {} : { back: text(live, "back", "live") }),
  };
}

function readBorrowed(value: unknown): Settings["borrowed"] {
  const borrowed = row(value, "borrowed", ["max_wait_days"]);
  return { max_wait_days: positive(borrowed, "max_wait_days", "borrowed") };
}

function readChecks(value: unknown): Settings["checks"] {
  const { keep } = row(value, "checks", ["keep"]);
  if (typeof keep !== "object" || keep === null || Array.isArray(keep)) {
    throw new Error("settings: checks.keep must hold names and values");
  }
  const names = Object.keys(keep);
  return {
    keep: Object.fromEntries(
      names.map((name) => [name, text(keep as Row, name, "checks.keep")]),
    ),
  };
}

function readMap(value: unknown): Settings["map"] {
  const map = row(value, "map", ["rules", "paths"]);
  return {
    rules: text(map, "rules", "map"),
    paths: texts(map, "paths", "map"),
  };
}

function readUnused(value: unknown): Settings["unused"] {
  const unused = row(value, "unused", ["names", "copies", "paths"]);
  return {
    names: text(unused, "names", "unused"),
    copies: text(unused, "copies", "unused"),
    paths: texts(unused, "paths", "unused"),
  };
}

export function parseSettings(raw: unknown): Settings {
  const file = row(raw, "the file", [
    "stops_merges",
    "outside_causes",
    "answer",
    "live",
    "tracks",
    "borrowed",
    "map",
    "checks",
    "unused",
  ]);
  const taken = <T>(value: unknown, read: (value: unknown) => T) =>
    value === undefined ? undefined : read(value);
  return {
    stops_merges: yes(file.stops_merges, "stops_merges"),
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
    answer: taken(file.answer, readAnswer),
    live: taken(file.live, readLive),
    tracks: taken(file.tracks, (value) => yes(value, "tracks")),
    borrowed: taken(file.borrowed, readBorrowed),
    map: taken(file.map, readMap),
    checks: taken(file.checks, readChecks),
    unused: taken(file.unused, readUnused),
  };
}

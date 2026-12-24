import { describe, expect, it } from "vitest";
import { parseSettings } from "./settings.ts";

const READING = { workflow: "answer.yml", job: "answer", max_age_hours: 26 };
const RELEASE = {
  workflow: "release.yml",
  job: "release",
  max_wait_minutes: 60,
};

const file = (over = {}) => ({
  stops_merges: true,
  answer: { readings: [READING] },
  live: { releases: [RELEASE], back: "release the commit before" },
  ...over,
});

describe("the settings", () => {
  it("reads both blocks", () => {
    const way_back = { workflow: "back.yml", job: "back" };
    const read = parseSettings(
      file({ live: { releases: [{ ...RELEASE, way_back }] } }),
    );
    expect(read.answer?.readings).toEqual([READING]);
    expect(read.outside_causes).toEqual([]);
    expect(read.live?.releases).toEqual([{ ...RELEASE, way_back }]);
  });

  it("leaves out a block that the file does not name", () => {
    const read = parseSettings({ stops_merges: false });
    expect(Object.entries(read).filter(([, value]) => value !== undefined))
      .toEqual([["stops_merges", false], ["outside_causes", []]]);
  });

  it("reads the blocks of the week and of a change", () => {
    const change = {
      borrowed: { max_wait_days: 14 },
      checks: { max_minutes: 5, keep: { "a test": "money" } },
      tracks: true,
      unused: { names: "knip.json", copies: "copies.json", paths: ["src"] },
    };
    expect(parseSettings(file(change))).toMatchObject(change);
  });

  it.each([
    ["no file", null, "the file"],
    ["no reading", file({ answer: { readings: [] } }), "no reading"],
    [
      "a misspelt name",
      file({ outside_cause: [] }),
      "unknown names: outside_cause",
    ],
    ["no word on the stop", file({ stops_merges: undefined }), "stops_merges"],
    [
      "an age of zero",
      file({ answer: { readings: [{ ...READING, max_age_hours: 0 }] } }),
      "max_age_hours",
    ],
    [
      "a release with no wait",
      file({ live: { releases: [{ workflow: "r.yml", job: "r" }] } }),
      "max_wait_minutes",
    ],
    [
      "an empty list of releases",
      file({ live: { releases: [] } }),
      "no release",
    ],
    [
      "a way back with no job",
      file({
        live: { releases: [{ ...RELEASE, way_back: { workflow: "b.yml" } }] },
      }),
      "way_back.job",
    ],
    [
      "an outside cause with no end",
      file({ outside_causes: [{ workflow: "answer.yml", cause: "a feed" }] }),
      "until",
    ],
    [
      "an end with no hour",
      file({
        outside_causes: [{
          workflow: "answer.yml",
          cause: "a feed",
          until: "2030-01-10",
        }],
      }),
      "until",
    ],
    [
      "an end with no zone",
      file({
        outside_causes: [{
          workflow: "answer.yml",
          cause: "a feed",
          until: "2030-01-10T18:00:00",
        }],
      }),
      "until",
    ],
    [
      "a wait of no days",
      file({ borrowed: { max_wait_days: "14" } }),
      "max_wait_days",
    ],
    ["checks with no limit", file({ checks: { keep: {} } }), "max_minutes"],
    [
      "a check kept for no risk",
      file({ checks: { max_minutes: 5, keep: { "a test": "" } } }),
      "checks.keep.a test",
    ],
    [
      "a list of checks",
      file({ checks: { max_minutes: 5, keep: ["a test"] } }),
      "checks.keep",
    ],
    ["a word for the open changes", file({ tracks: "yes" }), "tracks"],
    [
      "copies of no folder",
      file({
        unused: { names: "knip.json", copies: "copies.json", paths: [] },
      }),
      "unused.paths",
    ],
    [
      "copies with no settings",
      file({ unused: { names: "knip.json", paths: ["src"] } }),
      "unused.copies",
    ],
  ])("refuses %s", (_what, raw, why) => {
    expect(() => parseSettings(raw)).toThrow(why);
  });
});

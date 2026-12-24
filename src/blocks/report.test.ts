import { describe, expect, it } from "vitest";
import { applyOutsideCauses, type Finding, report } from "./report.ts";
import { parseSettings } from "./settings.ts";

const NOW = "2030-01-10T12:00:00Z";
const RELEASE = {
  workflow: "release.yml",
  job: "release",
  max_wait_minutes: 60,
};

describe("what a block says", () => {
  const settings = parseSettings({
    stops_merges: true,
    live: { releases: [RELEASE], back: "release the commit before" },
  });
  const red: Finding = {
    block: "block-1",
    workflow: "answer.yml",
    red: true,
    text: "answer.yml red",
  };
  const green: Finding = { ...red, red: false, text: "answer.yml right" };
  const outside = {
    workflow: "answer.yml",
    cause: "the feed of another company is down",
    until: "2030-01-10T18:00:00Z",
  };
  const said = (at: string) =>
    report([applyOutsideCauses(red, [outside], at)], settings);

  it("passes on green, with no alarm", () => {
    expect(report([green], settings)).toEqual({
      lines: ["GREEN block-1 answer.yml right"],
      failed: false,
    });
  });

  it("fails on red, with exactly one ALARM line for the block", () => {
    const two = { ...red, workflow: "two.yml", text: "two.yml red" };
    const { lines, failed } = report([red, green, two], settings);
    expect(failed).toBe(true);
    expect(lines.filter((l) => l.startsWith("ALARM"))).toEqual([
      "ALARM block-1 answer.yml red; two.yml red",
    ]);
  });

  it("names the way back on block 3", () => {
    const behind: Finding = {
      ...red,
      block: "block-3",
      text: "live is behind",
    };
    expect(report([behind], settings).lines).toEqual([
      "ALARM block-3 live is behind; the way back: release the commit before",
    ]);
  });

  it("raises the same alarm and stays green while stops_merges is off", () => {
    const { lines, failed } = report([red], {
      ...settings,
      stops_merges: false,
    });
    expect(failed).toBe(false);
    expect(lines).toEqual([
      "ALARM block-1 answer.yml red; stops_merges is off",
    ]);
  });

  it("lets a named outside cause stop nothing before its hour, and stops after it", () => {
    expect(said(NOW).failed).toBe(false);
    expect(said(NOW).lines).toEqual([
      'OUTSIDE block-1 answer.yml red; "the feed of another company is down" until 2030-01-10T18:00:00Z',
    ]);
    expect(said("2030-01-10T18:00:00Z").failed).toBe(true);
    const other = { ...outside, workflow: "release.yml" };
    expect(report([applyOutsideCauses(red, [other], NOW)], settings).failed)
      .toBe(true);
  });

  it("fails on a red of the week, which stops no merge", () => {
    const off = { ...settings, stops_merges: false };
    const late: Finding = {
      block: "block-4",
      red: true,
      text: "updates waiting",
    };
    expect(report([late], off)).toEqual({
      lines: ["ALARM block-4 updates waiting"],
      failed: true,
    });
  });
});

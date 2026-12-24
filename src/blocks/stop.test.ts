import { describe, expect, it } from "vitest";
import {
  applyOutsideCauses,
  type Finding,
  judgeReading,
  judgeRelease,
  onChange,
  onMain,
  parseSettings,
  type Run,
} from "./stop.ts";

const NOW = "2030-01-10T12:00:00Z";
const READING = { workflow: "answer.yml", job: "answer", max_age_hours: 26 };
const RELEASE = {
  workflow: "release.yml",
  job: "release",
  max_wait_minutes: 60,
};

const run = (over: Partial<Run>): Run => ({
  url: "https://example.test/run",
  event: "schedule",
  sha: "a".repeat(40),
  createdAt: "2030-01-10T06:00:00Z",
  result: "success",
  completedAt: "2030-01-10T06:05:00Z",
  ...over,
});
const settings = (answer = {}, rest = {}) => ({
  answer: {
    readings: [READING],
    repair_label: "live-repair",
    refuses: true,
    ...answer,
  },
  ...rest,
});

describe("a live reading", () => {
  it("is green only on success inside its age", () => {
    expect(judgeReading(READING, [run({})], NOW).red).toBe(false);
  });

  it.each([
    "failure",
    "skipped",
    "cancelled",
    "timed_out",
    "absent",
    "neutral",
  ])(
    "is red when the job ended %s, whatever its run says",
    (result) => {
      const found = judgeReading(READING, [run({ result }), run({})], NOW);
      expect(found.red).toBe(true);
      expect(found.text).toContain(`ended ${result}`);
    },
  );

  it("is red since the first red run after the last success", () => {
    const found = judgeReading(READING, [
      run({ result: "failure", completedAt: "2030-01-10T11:00:00Z" }),
      run({ result: "skipped", completedAt: "2030-01-10T09:30:00Z" }),
      run({ completedAt: "2030-01-10T08:00:00Z" }),
    ], NOW);
    expect(found.since).toBe("2030-01-10T09:30:00Z");
    expect(found.text).toContain(
      "red since 2030-01-10T09:30Z, runs red in a row: 2",
    );
  });

  it("is red when late, since the hour it was due", () => {
    const found = judgeReading(
      READING,
      [run({ completedAt: "2030-01-09T09:00:00Z" })],
      NOW,
    );
    expect(found.red).toBe(true);
    expect(found.since).toBe("2030-01-10T11:00:00.000Z");
    expect(found.text).toContain("late since 2030-01-10T11:00Z");
  });

  it("is red when it never ran, and a run on its way does not count", () => {
    expect(judgeReading(READING, [], NOW).red).toBe(true);
    const onItsWay = run({ result: "running", completedAt: null });
    expect(judgeReading(READING, [onItsWay], NOW).red).toBe(true);
    const red = run({ result: "failure" });
    expect(judgeReading(READING, [onItsWay, red], NOW).red).toBe(true);
  });
});

describe("the live release", () => {
  const push = (over: Partial<Run>): Run =>
    run({ event: "push", sha: "b".repeat(40), ...over });

  it("is green when the newest success delivered the newest release commit", () => {
    expect(judgeRelease(RELEASE, [run({})], NOW).red).toBe(false);
  });

  it.each(["failure", "skipped", "cancelled", "running", "absent"])(
    "is red when an owed release reads %s past the wait",
    (result) => {
      const owed = push({ result, createdAt: "2030-01-10T10:59:00Z" });
      const found = judgeRelease(RELEASE, [owed, run({})], NOW);
      expect(found.red).toBe(true);
      expect(found.since).toBe("2030-01-10T10:59:00Z");
      expect(found.text).toContain(
        "live is behind main since 2030-01-10T10:59Z",
      );
      expect(found.text).toContain(`reads ${result}`);
    },
  );

  it("waits for a release on its way", () => {
    const owed = push({ result: "running", createdAt: "2030-01-10T11:30:00Z" });
    const found = judgeRelease(RELEASE, [owed, run({})], NOW);
    expect(found.red).toBe(false);
    expect(found.text).toContain("releases on their way: 1");
  });

  it("counts from the oldest commit still owed, not the newest", () => {
    const found = judgeRelease(RELEASE, [
      push({
        sha: "c".repeat(40),
        result: "failure",
        createdAt: "2030-01-10T11:50:00Z",
      }),
      push({ result: "failure", createdAt: "2030-01-10T08:00:00Z" }),
      run({}),
    ], NOW);
    expect(found.since).toBe("2030-01-10T08:00:00Z");
    expect(found.text).toContain("releases owed: 2");
  });

  it("does not read a run that skipped its job as a release", () => {
    const skipped = run({
      event: "workflow_run",
      sha: "b".repeat(40),
      result: "skipped",
    });
    const owed = push({ result: "failure", createdAt: "2030-01-10T08:00:00Z" });
    expect(judgeRelease(RELEASE, [skipped, owed, run({})], NOW).red).toBe(true);
  });

  it("owes nothing for a commit that is live already", () => {
    const again = push({
      sha: "a".repeat(40),
      result: "cancelled",
      createdAt: "2030-01-10T07:00:00Z",
    });
    expect(judgeRelease(RELEASE, [again, run({})], NOW).red).toBe(false);
  });

  it("is red when no release ever ended success", () => {
    expect(judgeRelease(RELEASE, [push({ result: "failure" })], NOW).red).toBe(
      true,
    );
    expect(judgeRelease(RELEASE, [], NOW).red).toBe(true);
  });
});

describe("what a change is told", () => {
  const { answer } = parseSettings(settings());
  const red: Finding = {
    block: "block-1",
    workflow: "answer.yml",
    red: true,
    since: null,
    text: "answer.yml red",
  };
  const green: Finding = {
    ...red,
    red: false,
    text: "answer.yml ended success",
  };
  const outside = {
    workflow: "answer.yml",
    cause: "the feed of another company is down",
    until: "2030-01-10T18:00:00Z",
  };

  it("passes on green", () => {
    expect(onChange([green], [], answer)).toEqual({
      lines: ["GREEN block-1 answer.yml ended success"],
      refused: false,
    });
  });

  it("is refused while red, and only the repair passes", () => {
    const refused = onChange([red, green], ["other"], answer);
    expect(refused.refused).toBe(true);
    expect(refused.lines.at(-1)).toMatch(/^REFUSED block-1 answer\.yml red/);
    const repair = onChange([red], ["live-repair"], answer);
    expect(repair.refused).toBe(false);
    expect(repair.lines).toEqual([
      'REPAIR block-1 answer.yml red; let through by "live-repair"',
    ]);
  });

  it("with refusals off, says what it would refuse and refuses nothing", () => {
    const told = onChange([red], [], { ...answer, refuses: false });
    expect(told.refused).toBe(false);
    expect(told.lines[0]).toMatch(/^WOULD REFUSE block-1/);
  });

  it("an outside cause stops nothing before its end hour, and again after it", () => {
    const before = applyOutsideCauses(red, [outside], NOW);
    expect(onChange([before], [], answer)).toEqual({
      lines: [
        expect.stringMatching(/^OUTSIDE block-1 .*feed of another company/),
      ],
      refused: false,
    });
    const after = applyOutsideCauses(red, [outside], "2030-01-10T18:00:01Z");
    expect(onChange([after], [], answer).refused).toBe(true);
    const another = { ...outside, workflow: "release.yml" };
    expect(
      onChange([applyOutsideCauses(red, [another], NOW)], [], answer).refused,
    )
      .toBe(true);
  });

  it("main prints exactly one ALARM line for a red block, and none for a green one", () => {
    const alarms = onMain([red, {
      ...red,
      workflow: "two.yml",
      text: "two.yml red",
    }])
      .filter((l) => l.startsWith("ALARM"));
    expect(alarms).toEqual(["ALARM block-1 answer.yml red; two.yml red"]);
    expect(onMain([green]).join("\n")).not.toContain("ALARM");
    const release: Finding = {
      ...red,
      block: "block-3",
      text: "live is behind",
    };
    expect(onMain([release], "release the commit before")).toEqual([
      "ALARM block-3 live is behind; the way back: release the commit before",
    ]);
  });
});

describe("the settings", () => {
  it("reads both blocks and leaves the others' names alone", () => {
    const read = parseSettings(settings({}, {
      live: { releases: [RELEASE], back: "release the commit before" },
      unused: { copies_max_percent: 1 },
    }));
    expect(read.answer.readings).toEqual([READING]);
    expect(read.answer.outside_causes).toEqual([]);
    expect(read.live?.releases).toEqual([RELEASE]);
  });

  it.each([
    ["no file", null],
    ["no answer", {}],
    ["no reading", settings({ readings: [] })],
    ["a misspelt name", settings({ refuse: false })],
    ["no word on refusals", settings({ refuses: undefined })],
    [
      "an age of zero",
      settings({ readings: [{ ...READING, max_age_hours: 0 }] }),
    ],
    [
      "an outside cause with no end",
      settings({
        outside_causes: [{ workflow: "answer.yml", cause: "a feed" }],
      }),
    ],
    [
      "an end with no hour",
      settings({
        outside_causes: [{
          workflow: "answer.yml",
          cause: "a feed",
          until: "2030-01-10",
        }],
      }),
    ],
    [
      "an end with no zone",
      settings({
        outside_causes: [{
          workflow: "answer.yml",
          cause: "a feed",
          until: "2030-01-10T18:00:00",
        }],
      }),
    ],
    [
      "a release with no wait",
      settings({}, {
        live: { releases: [{ workflow: "release.yml", job: "release" }] },
      }),
    ],
  ])("refuses %s", (_what, raw) => {
    expect(() => parseSettings(raw)).toThrow(/^settings: /);
  });
});

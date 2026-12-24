import { describe, expect, it } from "vitest";
import { judgeReading, judgeRelease, type Run } from "./judge.ts";

const NOW = "2030-01-10T12:00:00Z";
const READING = { workflow: "answer.yml", job: "answer", max_age_hours: 26 };
const RELEASE = {
  workflow: "release.yml",
  job: "release",
  max_wait_minutes: 60,
};
const LIVE = "a".repeat(40);
const NEXT = "b".repeat(40);

/** A run as the reader gives it, with the event that tells a push. */
const run = (over: Partial<Run & { event: string }> = {}) => ({
  url: "https://example.test/live",
  name: "a run",
  event: "schedule",
  sha: LIVE,
  createdAt: "2030-01-10T06:00:00Z",
  result: "success",
  completedAt: "2030-01-10T06:05:00Z",
  ...over,
});
const push = (over: Partial<Run> = {}) =>
  run({ url: "https://example.test/next", event: "push", sha: NEXT, ...over });

/** The verdict on `runs`, newest start first, all of them read. */
const live = (runs: ReturnType<typeof run>[], back?: Run) =>
  judgeRelease(
    RELEASE,
    runs,
    runs.filter((r) => r.event === "push")
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)),
    NOW,
    back,
  );

describe("a live reading", () => {
  it("is green only on success inside its age", () => {
    expect(judgeReading(READING, [run()], NOW).red).toBe(false);
  });

  it.each([
    "failure",
    "skipped",
    "cancelled",
    "timed_out",
    "absent",
    "neutral",
  ])(
    "is red when the job reads %s, whatever its run says",
    (result) => {
      const found = judgeReading(READING, [run({ result }), run()], NOW);
      expect(found.red).toBe(true);
      expect(found.text).toContain(`reads ${result}`);
    },
  );

  it("is red since the first red run after the last success", () => {
    const found = judgeReading(READING, [
      run({ result: "failure", completedAt: "2030-01-10T11:00:00Z" }),
      run({ result: "skipped", completedAt: "2030-01-10T09:30:00Z" }),
      run({ completedAt: "2030-01-10T08:00:00Z" }),
    ], NOW);
    expect(found.text).toContain(
      "red since 2030-01-10T09:30Z, runs in a row: 2",
    );
  });

  it("is red when late, since the minute it was due", () => {
    const old = run({ completedAt: "2030-01-09T09:00:00Z" });
    const found = judgeReading(READING, [old], NOW);
    expect(found.red).toBe(true);
    expect(found.text).toContain("late since 2030-01-10T11:00Z");
  });

  it("is red when it never ran, and a run on its way does not count", () => {
    const onItsWay = run({ result: "running", completedAt: null });
    expect(judgeReading(READING, [], NOW).red).toBe(true);
    expect(judgeReading(READING, [onItsWay], NOW).red).toBe(true);
    const failed = run({ result: "failure" });
    expect(judgeReading(READING, [onItsWay, failed], NOW).red).toBe(true);
    expect(judgeReading(READING, [onItsWay, run()], NOW).red).toBe(false);
  });
});

describe("the live release", () => {
  it("is green when the newest success delivered the newest release commit", () => {
    expect(live([run()]).red).toBe(false);
  });

  it.each(["failure", "skipped", "cancelled", "running", "absent"])(
    "is red when an owed release reads %s past the wait",
    (result) => {
      const owed = push({ result, createdAt: "2030-01-10T10:59:00Z" });
      const found = live([owed, run()]);
      expect(found.red).toBe(true);
      expect(found.text).toContain(
        "live is behind main since 2030-01-10T10:59Z",
      );
      expect(found.text).toContain(`reads ${result}`);
    },
  );

  it("waits for a release on its way", () => {
    const owed = push({ result: "running", createdAt: "2030-01-10T11:30:00Z" });
    const found = live([owed, run()]);
    expect(found.red).toBe(false);
    expect(found.text).toContain("releases on their way: 1");
  });

  it("counts from the oldest commit still owed, not the newest", () => {
    const found = live([
      push({
        sha: "c".repeat(40),
        result: "failure",
        createdAt: "2030-01-10T11:50:00Z",
      }),
      push({ result: "failure", createdAt: "2030-01-10T08:00:00Z" }),
      run(),
    ]);
    expect(found.text).toContain("since 2030-01-10T08:00Z, releases owed: 2");
  });

  it("does not take a run that skipped its job for a release", () => {
    const skipped = run({
      event: "workflow_run",
      sha: NEXT,
      result: "skipped",
    });
    const owed = push({ result: "failure", createdAt: "2030-01-10T08:00:00Z" });
    expect(live([skipped, owed, run()]).red).toBe(true);
  });

  it("owes nothing for a commit that is live already", () => {
    const again = push({
      sha: LIVE,
      result: "cancelled",
      createdAt: "2030-01-10T07:00:00Z",
    });
    expect(live([again, run()]).red).toBe(false);
  });

  it("is red when an older release was run again after the newest one", () => {
    const again = run({
      createdAt: "2030-01-10T05:00:00Z",
      completedAt: "2030-01-10T08:05:00Z",
    });
    const next = push({ createdAt: "2030-01-10T06:00:00Z" });
    // The reader stops at the older one, which started last.
    const found = judgeRelease(RELEASE, [again], [next], NOW);
    expect(found.red).toBe(true);
    expect(found.text).toBe(
      "release.yml: live is behind main since 2030-01-10T06:00Z, releases " +
        "owed: 1; an older one came live after it: " +
        "https://example.test/live",
    );
  });

  it("is red when no release ever ended in success", () => {
    expect(live([push({ result: "failure" })]).red).toBe(
      true,
    );
    expect(live([]).red).toBe(true);
  });
});

describe("the way back", () => {
  const released = push({ completedAt: "2030-01-10T09:00:00Z" });
  const back = (to: string, completedAt = "2030-01-10T11:00:00Z") =>
    run({ event: "workflow_dispatch", name: `way back to ${to}`, completedAt });

  it("is red at once, with the commit that is live again and its minute", () => {
    const found = live([released], back(LIVE));
    expect(found.red).toBe(true);
    expect(found.text).toContain(
      "live went back to aaaaaaaa since 2030-01-10T11:00Z",
    );
  });

  it("is green again when it returns to main's newest release commit", () => {
    expect(live([released], back(NEXT)).red).toBe(false);
  });

  it("knows the newest commit when no push is in the record", () => {
    const byHand = run({ event: "workflow_dispatch", sha: NEXT });
    expect(live([byHand], back(NEXT)).red).toBe(false);
  });

  it("is red when a newer commit still owes its release", () => {
    const newer = push({ sha: "c".repeat(40), result: "failure" });
    expect(live([newer, released], back(NEXT)).red).toBe(
      true,
    );
  });

  it("gives a push that comes after it the usual wait", () => {
    const newer = (createdAt: string) =>
      push({
        sha: "c".repeat(40),
        createdAt,
        result: "running",
        completedAt: null,
      });
    const again = back(NEXT);
    expect(live([newer("2030-01-10T11:55:00Z"), released], again))
      .toMatchObject({
        red: false,
        text: "release.yml: live runs bbbbbbbb; releases on their way: 1",
      });
    expect(live([newer("2030-01-10T11:55:00Z"), released], back(LIVE)).red)
      .toBe(true);
    const late = live(
      [newer("2030-01-10T10:55:00Z"), released],
      back(NEXT, "2030-01-10T10:50:00Z"),
    );
    expect(late.red).toBe(true);
    expect(late.text).toContain("releases owed: 1");
  });

  it("is over when a release ends in success after it", () => {
    const before = back(LIVE, "2030-01-10T08:00:00Z");
    expect(live([released], before).red).toBe(false);
  });

  it("is red when its run does not name the commit whole", () => {
    expect(live([released], back("bbbbbbbb")).red).toBe(
      true,
    );
  });
});

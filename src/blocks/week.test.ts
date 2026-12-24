import { describe, expect, it } from "vitest";
import {
  type Change,
  CHANGES_READ,
  judgeBorrowed,
  judgeChecks,
} from "./week.ts";

describe("the borrowed parts", () => {
  const update = (number: number, createdAt: string) => ({
    number,
    title: "a part",
    createdAt,
  });
  const read = (days: string[]) =>
    judgeBorrowed(
      { max_wait_days: 14 },
      days.map((day, i) => update(i + 1, `${day}T12:00:00Z`)),
      "2030-01-31T12:00:00Z",
    );

  it("are green while no update waits longer than the limit", () => {
    expect(read([]).red).toBe(false);
    expect(read(["2030-01-17", "2030-01-30"])).toMatchObject({
      red: false,
      text: "updates open: 2, none older than 14 days",
    });
  });

  it("are red with each update that waits longer", () => {
    expect(read(["2030-01-16", "2030-01-30"])).toMatchObject({
      red: true,
      text: "updates waiting more than 14 days: 1: #1 a part",
    });
  });
});

describe("the required checks", () => {
  /** The newest 100 changes; `reds`: the red checks of the newest ones, by commit. */
  const changes = (reds: string[][][], minutes = 1): Change[] =>
    Array.from({ length: CHANGES_READ }, (_, i) => ({
      number: CHANGES_READ - i,
      commits: (reds[i] ?? [[]]).map((names) =>
        ["a", "b", "not required"].map((name) => ({
          name,
          red: names.includes(name),
          minutes,
        }))
      ),
    }));
  const judge = (read: Change[], keep = {}, required = ["a", "b"]) =>
    judgeChecks({ max_minutes: 5, keep }, required, read);

  it("earn their place on a change where no other required check was red", () => {
    expect(judge(changes([[["a"]], [["a", "b"]]]))).toMatchObject([
      {
        red: false,
        text: "a: red on 2 of 100 changes, the only red one on 1; " +
          "9 of 10 runs end in 1.0 minutes",
      },
      {
        red: true,
        text: "b: red on 1 of 100 changes, the only red one on 0; " +
          "9 of 10 runs end in 1.0 minutes; drop it, or write its risk in checks.keep",
      },
    ]);
  });

  it("earn it on one commit, whatever was red on the next one", () => {
    expect(judge(changes([[["a"], ["b"]]])).map((f) => f.red))
      .toEqual([false, false]);
  });

  it("earn it beside a red check that nobody requires", () => {
    expect(judge(changes([[["a", "not required"]]]))[0].red).toBe(false);
  });

  it("may be kept for a risk, in the settings' own words", () => {
    const [a] = judge(changes([]), { a: "money" }, ["a"]);
    expect(a.red).toBe(false);
    expect(a.text).toMatch(/; kept for: money$/);
    expect(judge(changes([]), {}, ["constructor"])[0].text)
      .not.toMatch(/kept for/);
  });

  it("are red when they take longer than allowed, whatever they are kept for", () => {
    const slow = changes([[["a"]]], 6);
    expect(judge(slow, { a: "money" }, ["a"])).toMatchObject([{
      red: true,
      text: "a: red on 1 of 100 changes, the only red one on 1; " +
        "9 of 10 runs end in 6.0 minutes, more than 5",
    }]);
    // Of the newest 20 changes 2 were slow, and so were all the older ones.
    const faster = slow.map((c, i) =>
      i > 1 && i < 20 ? changes([[["a"]]])[i] : c
    );
    expect(judge(faster, {}, ["a"])[0].red).toBe(false);
  });

  it("are not judged on their use before they have seen 90 changes", () => {
    const since = (day: number) =>
      judge(
        changes([]).map((c, i) => i < day ? c : { ...c, commits: [] }),
        {},
        ["a"],
      )[0];
    expect(since(89).red).toBe(false);
    expect(since(89).text)
      .toMatch(/^a: red on 0 of 89 .*; judged at 90 changes$/);
    // The oldest changes read may hold no check at all.
    expect(since(90)).toMatchObject({ red: true });
  });

  it("are red when the settings keep one that is not required", () => {
    expect(judge(changes([[["a"]]]), { gone: "money" }, ["a"])).toMatchObject([
      { red: true, text: "gone: kept in the settings, but no required check" },
      { red: false },
    ]);
  });
});

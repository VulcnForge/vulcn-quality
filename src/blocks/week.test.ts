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
  const changes = (reds: string[][][], reported = ["a", "b"]): Change[] =>
    Array.from({ length: CHANGES_READ }, (_, i) => ({
      number: CHANGES_READ - i,
      reported,
      reds: reds[i] ?? [],
    }));
  const judge = (read: Change[], keep = {}, required = ["a", "b"]) =>
    judgeChecks({ keep }, required, read);

  it("earn their place on a change where no other required check was red", () => {
    const [a, b] = judge(changes([[["a"]], [["a", "b"]]]));
    expect(a).toMatchObject({
      red: false,
      text: "a: red on 2 of 100 changes, the only red one on 1",
    });
    expect(b.red).toBe(true);
    expect(b.text).toContain(
      "red on 1 of 100 changes, the only red one on 0; drop it",
    );
  });

  it("earn it on one commit, whatever was red on the next one", () => {
    const [a, b] = judge(changes([[["a"], ["b"]]]));
    expect([a.red, b.red]).toEqual([false, false]);
  });

  it("are not judged beside a check that nobody requires", () => {
    const [a] = judge(changes([[["a", "not required"]]]));
    expect(a.red).toBe(false);
  });

  it("may be kept for a risk, in the settings' own words", () => {
    const [a] = judge(changes([]), { a: "money" }, ["a"]);
    expect(a).toMatchObject({
      red: false,
      text:
        "a: red on 0 of 100 changes, the only red one on 0; kept for: money",
    });
  });

  it("are not judged before they have seen 100 changes", () => {
    const read = changes([]).map((c, i) =>
      i < 40 ? c : { ...c, reported: ["b"] }
    );
    const [a] = judge(read, {}, ["a"]);
    expect(a).toMatchObject({
      red: false,
      text:
        "a: red on 0 of 40 changes, the only red one on 0; judged at 100 changes",
    });
  });

  it("are red when the settings keep one that is not required", () => {
    const [gone, a] = judge(changes([[["a"]]]), { gone: "money" }, ["a"]);
    expect(gone.red).toBe(true);
    expect(gone.text).toContain(
      "not a required check and reported on 0 of 100 changes",
    );
    expect(a.red).toBe(false);
  });
});

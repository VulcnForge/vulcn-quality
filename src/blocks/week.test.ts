import { describe, expect, it } from "vitest";
import { judgeBorrowed } from "./week.ts";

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

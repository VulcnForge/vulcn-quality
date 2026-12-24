import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Checkout, type GitHub, verdict } from "./run.ts";
import { parseSettings } from "./settings.ts";
import { git } from "./tree.ts";

/** A block of code long enough to count as a copy, under two names. */
const block = (name: string) =>
  `export function ${name}(rows: number[]) {\n` +
  Array.from({ length: 12 }, (_, i) => `  rows[${i}] = rows[${i}] * ${i} + 1;`)
    .join("\n") +
  "\n  return rows;\n}\n";

const MAIN = {
  // A word that a settings file holds by chance is no use of a name.
  "deno.json": '{ "old": 1 }',
  "knip.json": JSON.stringify({
    entry: ["src/*_test.ts"],
    project: ["src/*.ts"],
    include: ["files", "exports"],
    ignoreExportsUsedInFile: true,
  }),
  "copies.json": JSON.stringify({ minTokens: 60, minLines: 5 }),
  // A script starts the program, and calls one name of it.
  "bin/start": '#!/bin/sh\nexec deno run "$ROOT/src/page.ts" --with byScript\n',
  "src/page.ts":
    'import { load } from "./a.ts";\nload([]);\nexport const byScript = 1;\n',
  "src/a.ts": 'import { b } from "./b.ts";\nexport const a = b;\n' +
    block("load"),
  "src/b.ts": 'import type { a } from "./a.ts";\nexport const b = 1;\n' +
    "export type OfA = typeof a;\n",
  "src/store.ts": "export const old = 1;\n",
  "src/a_test.ts":
    'import { a } from "./a.ts";\nimport "./store.ts";\nconsole.log(a);\n',
};

const settings = parseSettings({
  stops_merges: false,
  tracks: true,
  unused: { names: "knip.json", copies: "copies.json", paths: ["src"] },
});

let origin = "";
const folders: string[] = [];
const folder = () => {
  folders.push(fs.mkdtempSync(path.join(os.tmpdir(), "blocks-")));
  return folders.at(-1)!;
};

function commit(at: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(at, name)), { recursive: true });
    fs.writeFileSync(path.join(at, name), text);
  }
  git(at, "add", "-A");
  git(
    at,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.test",
    "commit",
    "-qm",
    "c",
  );
}

/** An open change of the product, as GitHub keeps it. */
function open(number: number, files: Record<string, string>) {
  git(origin, "checkout", "-q", "--detach", "main");
  commit(origin, files);
  git(origin, "update-ref", `refs/pull/${number}/head`, "HEAD");
}

/** What the job sees: the change merged on main, and main beside it. */
function checkout(number?: number): Checkout {
  const work = folder();
  const change = path.join(work, "product");
  git(work, "clone", "-q", origin, change);
  git(change, "fetch", "-q", "origin", `refs/pull/${number ?? 1}/head`);
  git(change, "checkout", "-q", "--detach", "FETCH_HEAD");
  const main = path.join(work, "main");
  git(change, "worktree", "add", "-q", "--detach", main, "HEAD^1");
  return { change, main, work, number };
}

const github: GitHub = {
  ask: () => Promise.reject(new Error("not asked")),
  get: (at) =>
    Promise.resolve(
      at.includes("/pulls?")
        ? [1, 2, 3, 4, 5].map((number) => ({
          number,
          title: `change ${number}`,
          draft: number === 5,
          user: { login: number === 4 ? "dependabot[bot]" : "a-person" },
        }))
        : { default_branch: "main" },
    ),
};
const say = async (command: string, at: Checkout) =>
  await verdict(
    command,
    github,
    "owner/product",
    settings,
    "2030-01-10T12:00:00Z",
    at,
  );

beforeAll(() => {
  origin = folder();
  git(origin, "init", "-q", "-b", "main");
  commit(origin, MAIN);
  open(1, { "src/page.ts": `// a word\n${MAIN["src/page.ts"]}` });
  open(2, { "src/page.ts": `// another word\n${MAIN["src/page.ts"]}` });
  open(4, { "src/page.ts": `// a new version\n${MAIN["src/page.ts"]}` });
  open(5, { "src/page.ts": `// not ready\n${MAIN["src/page.ts"]}` });
  open(3, {
    "src/b.ts":
      'import { a } from "./a.ts";\nexport const b = 1;\nconsole.log(a);\n',
    "src/c.ts": block("again"),
    "src/page.ts": `${
      MAIN["src/page.ts"]
    }import "./store.ts";\nimport "./c.ts";\n`,
    "src/d.ts": "export const d = 1;\n",
  });
});
afterAll(() => folders.forEach((at) => fs.rmSync(at, { recursive: true })));

describe("the blocks of a change, on real trees with the real tools", () => {
  it("block 2 is red on the newer of two that collide, no draft and none of Dependabot's named", async () => {
    expect(await say("tracks", checkout(2))).toEqual({
      lines: [
        "ALARM block-2 #2 collides with an older open change: " +
        "#1 (change 1) in src/page.ts",
      ],
      failed: true,
    });
    expect(await say("tracks", checkout(1))).toEqual({
      lines: [
        "GREEN block-2 open changes beside #1: 2, and it goes before the " +
        "newer ones that collide: #2 (change 2) in src/page.ts",
      ],
      failed: false,
    });
  });

  it("block 2 is green for a change that every other one merges with", async () => {
    const { lines, failed } = await say("tracks", checkout(3));
    expect(failed).toBe(false);
    expect(lines).toEqual([
      "GREEN block-2 open changes beside #3: 2, each merges with it",
    ]);
  });

  it("block 2 leaves a change in the merge queue to the queue", async () => {
    expect((await say("tracks", checkout())).failed).toBe(false);
  });

  it("block 7 names the unused file and the copied block, and no old fault", async () => {
    const { lines, failed } = await say("unused", checkout(3));
    expect(failed).toBe(true);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("src/d.ts (whole file)");
    expect(lines[0]).toMatch(/src\/a\.ts:\d+-\d+ = src\/c\.ts:\d+-\d+/);
    expect(lines[0]).not.toContain("old");
    expect(lines[0]).not.toContain("byScript");
  });

  it("block 7 passes a change that adds no fault", async () => {
    expect(await say("unused", checkout(1))).toEqual({
      lines: [
        "GREEN block-7 unused names: 1, none added, 0 removed",
        "GREEN block-7 copied blocks: 0, none added, 0 removed",
      ],
      failed: false,
    });
  });

  it("a tool that does not run is an alarm, never a pass", async () => {
    const at = checkout(1);
    fs.writeFileSync(
      path.join(at.change, "knip.json"),
      '{"entry": [], "nothing": 1}',
    );
    const { lines, failed } = await say("unused", at);
    expect(failed).toBe(true);
    expect(lines[0]).toMatch(/^ALARM block-7 not read: knip ended with /);
  });
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { judgeAdded } from "./change.ts";
import { type Checkout, type GitHub, verdict } from "./run.ts";
import { parseSettings } from "./settings.ts";
import { brokenLinks, git } from "./tree.ts";

/** A block of code long enough to count as a copy, under two names. */
const block = (name: string) =>
  `export function ${name}(rows: number[]) {\n` +
  Array.from({ length: 12 }, (_, i) => `  rows[${i}] = rows[${i}] * ${i} + 1;`)
    .join("\n") +
  "\n  return rows;\n}\n";

const MAIN = {
  "deno.json": "{}",
  "rules.json": JSON.stringify({
    forbidden: [
      { name: "ring", severity: "error", from: {}, to: { circular: true } },
      {
        name: "page-reads-no-store",
        severity: "error",
        from: { path: "^src/page" },
        to: { path: "^src/store" },
      },
    ],
  }),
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
  map: { rules: "rules.json", paths: ["src"] },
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
  get: (at) =>
    Promise.resolve(
      at.includes("/pulls?")
        ? [1, 2, 3].map((number) => ({ number, title: `change ${number}` }))
        : { default_branch: "main" },
    ),
  ask: () => Promise.reject(new Error("not asked")),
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
  it("block 2 names the other change and the file they both edit", async () => {
    const { lines, failed } = await say("tracks", checkout(1));
    expect(failed).toBe(true);
    expect(lines).toEqual([
      "ALARM block-2 #1 and #2 (change 2) both edit src/page.ts, " +
      "and only one of them merges as it stands",
    ]);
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

  it("block 5 names a new ring and a crossed boundary", async () => {
    const { lines, failed } = await say("map", checkout(3));
    expect(failed).toBe(true);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(
      /^ALARM block-5 links that break a rule added: 3: /,
    );
    for (
      const link of [
        "src/a.ts → src/b.ts (ring)",
        "src/b.ts → src/a.ts (ring)",
        "src/page.ts → src/store.ts (page-reads-no-store)",
      ]
    ) expect(lines[0]).toContain(link);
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

  it("blocks 5 and 7 pass a change that adds no fault", async () => {
    const at = checkout(1);
    expect(await say("map", at)).toEqual({
      lines: [
        "GREEN block-5 links that break a rule: 0, none added, 0 removed",
      ],
      failed: false,
    });
    expect(await say("unused", at)).toEqual({
      lines: [
        "GREEN block-7 unused names: 1, none added, 0 removed",
        "GREEN block-7 copied blocks: 0, none added, 0 removed",
      ],
      failed: false,
    });
  });

  it("block 5 keeps the name of an old ring when a change opens the ring beside it", () => {
    const links = (a: string) => {
      const at = folder();
      const files = {
        "rules.json": MAIN["rules.json"],
        "src/a.ts": a,
        "src/b.ts": 'import "./c.ts";\n',
        "src/c.ts": 'import "./a.ts";\nimport "./d.ts";\n',
        "src/d.ts": 'import "./e.ts";\n',
        "src/e.ts": 'import "./b.ts";\n',
      };
      fs.mkdirSync(path.join(at, "src"));
      for (const [name, text] of Object.entries(files)) {
        fs.writeFileSync(path.join(at, name), text);
      }
      return brokenLinks(at, "rules.json", { rules: "", paths: ["src"] });
    };
    const main = links('import "./b.ts";\n');
    const change = links("export {};\n");
    expect(judgeAdded("block-5", "links", { main, change }).text).toBe(
      "links: 4, none added, 2 removed",
    );
  });

  it("a tool that does not run is an alarm, never a pass", async () => {
    const at = checkout(1);
    fs.rmSync(path.join(at.change, "rules.json"));
    const { lines, failed } = await say("map", at);
    expect(failed).toBe(true);
    expect(lines[0]).toMatch(/^ALARM block-5 not read: depcruise ended with /);
  });
});

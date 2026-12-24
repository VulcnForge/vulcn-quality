/**
 * Reads a product's trees with git and the open tools of ./tools. A fault has
 * the same name in main's tree and in the change's, so that ./change.ts can
 * tell which one the change adds.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Faults } from "./change.ts";
import type { Settings } from "./settings.ts";

const TOOLS = path.join(import.meta.dirname, "tools", "node_modules", ".bin");

function run(
  tool: string,
  args: string[],
  cwd: string,
  passes: number[] = [0],
): { status: number; out: string } {
  const { status, stdout, stderr, error } = spawnSync(tool, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 1 << 30,
  });
  if (error || status === null || !passes.includes(status)) {
    const why = error?.message ?? (stderr || stdout).trim().slice(0, 500);
    throw new Error(`${path.basename(tool)} ended with ${status}: ${why}`);
  }
  return { status, out: stdout };
}

export const git = (cwd: string, ...args: string[]) =>
  run("git", args, cwd).out.trim();

/** The files in which two commits do not merge. */
export function collisions(repo: string, ours: string, theirs: string) {
  const { status, out } = run(
    "git",
    [
      "merge-tree",
      "--write-tree",
      "--name-only",
      "--no-messages",
      ours,
      theirs,
    ],
    repo,
    [0, 1],
  );
  return status === 0 ? [] : out.trim().split("\n").slice(1);
}

interface Broken {
  rules?: { name: string; severity: string }[];
}

interface Module extends Broken {
  source: string;
  dependencies: (Broken & { resolved: string })[];
}

/**
 * Each link that breaks a rule of the product: a ring, or a crossed boundary.
 * A rule on a file alone names the file on both sides. The tool's own summary
 * is not used: it names one link of a ring, and another one after a change
 * beside it.
 */
export function brokenLinks(
  tree: string,
  config: string,
  { paths }: NonNullable<Settings["map"]>,
): string[] {
  const { out } = run(
    path.join(TOOLS, "depcruise"),
    ["--config", config, "--output-type", "json", ...paths],
    tree,
  );
  const { modules } = JSON.parse(out) as { modules: Module[] };
  return [
    ...new Set(
      modules.flatMap(({ source, rules, dependencies }) =>
        [{ resolved: source, rules }, ...dependencies].flatMap((
          { resolved, rules = [] },
        ) =>
          rules.filter(({ severity }) => severity === "error")
            .map(({ name }) => `${source} → ${resolved} (${name})`)
        )
      ),
    ),
  ];
}

const CODE = ["ts", "tsx", "mts", "js", "jsx", "mjs", "cjs"];

/**
 * What the scripts, workflows and images of a product name: Knip does not read
 * them. A code file they name is started from there, and may stand behind a
 * variable: `$ROOT/src/a.ts`.
 */
function namedByScripts(tree: string) {
  const { out } = run(
    "git",
    ["grep", "-hI", "", "--", ...[...CODE, "md", "sql"].map((e) => `:!*.${e}`)],
    tree,
    [0, 1],
  );
  const code = new Set(
    git(tree, "ls-files", ...CODE.map((end) => `*.${end}`)).split("\n"),
  );
  const paths = out.match(/[\w@./-]+\.[cm]?[jt]sx?\b/g) ?? [];
  const files = [...new Set(paths)].flatMap((name) => {
    const parts = path.normalize(name).split("/");
    const ends = parts.map((_, i) => parts.slice(i).join("/"));
    return ends.find((end) => code.has(end)) ?? [];
  });
  return { files, words: new Set(out.match(/[\w$]+/g)) };
}

interface KnipFile {
  file: string;
  [kind: string]: string | { name: string }[];
}

/**
 * Each file and each name that nothing uses. The names of the product's own
 * entries are used from outside, by a host or a test runner.
 */
export function unusedNames(
  tree: string,
  config: string,
  work: string,
): string[] {
  const own = JSON.parse(fs.readFileSync(config, "utf8"));
  const entry = own.entry as string[];
  const scripts = namedByScripts(tree);
  const whole = path.join(work, "knip.json");
  fs.writeFileSync(
    whole,
    JSON.stringify({ ...own, entry: entry.concat(scripts.files) }),
  );
  const manifest = path.join(tree, "package.json");
  // Knip needs one; a product that runs on Deno has none.
  if (!fs.existsSync(manifest)) fs.writeFileSync(manifest, "{}");
  const { out } = run(
    path.join(TOOLS, "knip"),
    [
      "--config",
      whole,
      "--include-entry-exports",
      "--reporter",
      "json",
      "--no-exit-code",
      "--no-progress",
    ],
    tree,
  );
  const { issues } = JSON.parse(out) as { issues: KnipFile[] };
  const outside = (file: string) =>
    entry.some((glob) => path.matchesGlob(file, glob));
  return issues.filter(({ file }) => !outside(file))
    .flatMap(({ file, ...kinds }) =>
      Object.entries(kinds).flatMap(([kind, names]) =>
        (names as { name: string }[])
          .filter(({ name }) => !scripts.words.has(name))
          .map(({ name }) =>
            kind === "files" ? `${file} (whole file)` : `${file} ${name}`
          )
      )
    );
}

interface Clone {
  isNew: boolean;
  firstFile: { name: string; start: number; end: number };
  secondFile: { name: string; start: number; end: number };
}

/** Each copied block of the change's tree, and those that main has too. */
export function copiedBlocks(
  tree: string,
  main: string,
  config: string,
  { paths }: NonNullable<Settings["unused"]>,
  work: string,
): Faults {
  run(
    path.join(TOOLS, "jscpd"),
    [
      "--config",
      config,
      "--baseline-from-ref",
      main,
      "--absolute",
      "--reporters",
      "json",
      "--output",
      work,
      "--silent",
      ...paths,
    ],
    tree,
  );
  const { duplicates } = JSON.parse(
    fs.readFileSync(path.join(work, "jscpd-report.json"), "utf8"),
  ) as { duplicates: Clone[] };
  const at = ({ name, start, end }: Clone["firstFile"]) =>
    `${path.relative(fs.realpathSync(tree), name)}:${start}-${end}`;
  const named = (clones: Clone[]) =>
    clones.map((c) => `${at(c.firstFile)} = ${at(c.secondFile)}`);
  return {
    main: named(duplicates.filter((c) => !c.isNew)),
    change: named(duplicates),
  };
}

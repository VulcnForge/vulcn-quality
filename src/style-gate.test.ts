/**
 * The source-style gate (VLCN-3626, pick 824): ESLint runs at the presets'
 * defaults, and the manifold-eval job runs Deno's formatter at defaults on the
 * TypeScript and JavaScript files a change adds or edits. Both files are read
 * as text with node built-ins (no yaml dependency); the format step's body is
 * extracted and executed with bash against a stub `deno` (the workflow-floor
 * pattern).
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SRC_DIR, "..");
const WORKFLOW = fs.readFileSync(
  path.join(REPO_ROOT, ".github/workflows/manifold-eval.yml"),
  "utf8",
);
const ESLINT_CONFIG = fs.readFileSync(
  path.join(REPO_ROOT, "eslint.config.js"),
  "utf8",
);
const LINES = WORKFLOW.split("\n");
const FORMAT_STEP = "Format check (deno fmt";

const indentOf = (line: string): number =>
  line.length - line.trimStart().length;

/** The text of the step whose `name:` starts with `prefix` (up to the next step). */
function stepText(prefix: string): string {
  const start = LINES.findIndex((l) =>
    l.trimStart().startsWith(`- name: ${prefix}`)
  );
  if (start < 0) return "";
  const stepIndent = indentOf(LINES[start]);
  const out = [LINES[start]];
  for (const line of LINES.slice(start + 1)) {
    if (line.trim() !== "" && indentOf(line) <= stepIndent) break;
    out.push(line);
  }
  return out.join("\n");
}

/** The `run:` block body of one step, dedented. */
function stepRunBody(prefix: string): string {
  const text = stepText(prefix).split("\n");
  const at = text.findIndex((l) => /^\s*run:\s*\|/.test(l));
  if (at < 0) return "";
  const keyIndent = indentOf(text[at]);
  const block: string[] = [];
  for (const line of text.slice(at + 1)) {
    if (line.trim() !== "" && indentOf(line) <= keyIndent) break;
    block.push(line);
  }
  const nonEmpty = block.filter((l) => l.trim() !== "");
  const strip = nonEmpty.length ? Math.min(...nonEmpty.map(indentOf)) : 0;
  return block.map((l) => l.slice(strip)).join("\n").trimEnd();
}

describe("manifold-eval format step (text)", () => {
  it("has a step that runs `deno fmt --check --no-config` on the added or edited files", () => {
    const body = stepRunBody(FORMAT_STEP);
    expect(body).toContain("deno fmt --check --no-config");
    expect(body).toContain("--diff-filter=AM");
    expect(stepText(FORMAT_STEP)).toMatch(/^\s+shell: bash\s*$/m);
  });

  it("reads the base ref through env, never inline", () => {
    expect(stepText(FORMAT_STEP)).toMatch(
      /^\s+BASE_REF: \$\{\{ github\.base_ref \}\}\s*$/m,
    );
    expect(stepRunBody(FORMAT_STEP)).not.toContain("${{");
  });

  it("pins setup-deno by commit SHA and Deno by an exact version", () => {
    expect(WORKFLOW).toMatch(/^\s+uses: denoland\/setup-deno@[0-9a-f]{40}\b/m);
    expect(WORKFLOW).toMatch(/^\s+deno-version: "2\.8\.2"\s*$/m);
    const versions = [...WORKFLOW.matchAll(/deno-version:\s*(\S+)/g)];
    expect(versions.map((m) => m[1])).toEqual(['"2.8.2"']);
  });
});

describe("eslint.config.js at the presets' defaults", () => {
  it("sets no rule option", () => {
    expect(ESLINT_CONFIG).not.toContain("argsIgnorePattern");
    expect(ESLINT_CONFIG).not.toMatch(/\brules\b/);
  });
});

// Each case builds real clones, which a loaded machine takes seconds over.
describe("manifold-eval format step (executed)", { timeout: 30_000 }, () => {
  const body = stepRunBody(FORMAT_STEP);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "style-gate-"));
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  const git = (cwd: string, ...args: string[]) => {
    const r = spawnSync("git", args, { cwd, env: gitEnv, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  };
  const write = (dir: string, files: Record<string, string>) => {
    for (const [name, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), text);
    }
  };

  // A stub `deno` that logs each argument on its own line, prints nothing
  // (or, with STUB_ECHO set, its arguments, as the real one prints a name), and
  // exits 1 when any file it is handed contains UNFORMATTED.
  const stubDir = path.join(tmp, "bin");
  fs.mkdirSync(stubDir);
  fs.writeFileSync(
    path.join(stubDir, "deno"),
    [
      "#!/usr/bin/env bash",
      'printf "%s\\n" "$@" >> "$STUB_LOG"',
      'if [ -n "${STUB_ECHO:-}" ]; then printf "%s\\n" "$@"; fi',
      'for a in "$@"; do',
      '  if [ -f "$a" ] && grep -q UNFORMATTED "$a"; then exit 1; fi',
      "done",
      "exit 0",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );

  let n = 0;
  /** A clone whose origin/main holds `base`. */
  function cloneOf(base: Record<string, string>) {
    const dir = path.join(tmp, `case-${n++}`);
    const origin = `${dir}-origin`;
    fs.mkdirSync(origin, { recursive: true });
    git(origin, "init", "-q", "-b", "main");
    write(origin, { "README.md": "base\n", ...base });
    git(origin, "add", "-A");
    git(origin, "commit", "-q", "-m", "base");
    git(tmp, "clone", "-q", origin, dir);
    return { dir, origin };
  }

  /** The step body run in `dir`. */
  function execute(dir: string, baseRef = "main", stubEcho = "") {
    const log = path.join(dir, ".stub-log");
    fs.writeFileSync(log, "");
    const r = spawnSync("bash", ["-c", body], {
      cwd: dir,
      env: {
        PATH: `${stubDir}:${process.env.PATH ?? ""}`,
        BASE_REF: baseRef,
        STUB_LOG: log,
        STUB_ECHO: stubEcho,
      },
      encoding: "utf8",
    });
    return {
      status: r.status,
      output: `${r.stdout}${r.stderr}`,
      args: fs.readFileSync(log, "utf8").split("\n").filter(Boolean),
    };
  }

  /** The step run on a clone of `base` whose HEAD adds `head`. */
  function run(
    base: Record<string, string>,
    head: Record<string, string>,
    baseRef = "main",
    stubEcho = "",
  ) {
    const { dir } = cloneOf(base);
    write(dir, head);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "head");
    return execute(dir, baseRef, stubEcho);
  }

  /** A clone of `base` whose HEAD merges a branch that adds `head`. */
  function mergeOf(base: Record<string, string>, head: Record<string, string>) {
    const { dir, origin } = cloneOf(base);
    git(dir, "checkout", "-q", "-b", "change");
    write(dir, head);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "head");
    git(dir, "checkout", "-q", "main");
    git(dir, "merge", "-q", "--no-ff", "-m", "merge", "change");
    return { dir, origin };
  }

  /** A clone of `dir`'s HEAD that holds only `depth` levels of history. */
  function shallow(dir: string, depth: number) {
    const to = `${dir}-depth-${depth}`;
    git(tmp, "clone", "-q", `--depth=${depth}`, `file://${dir}`, to);
    return to;
  }

  /** The lines the runner would read as a workflow command. */
  const commands = (output: string) =>
    output.split(/[\r\n]+/).filter((l) => /^\s*::|##\[/.test(l));

  it("the step body is extracted", () => {
    expect(body.length).toBeGreaterThan(0);
  });

  it("(i) an added unformatted .ts file fails and is named by the step", () => {
    const r = run({}, { "src/bad.ts": "// UNFORMATTED\n" });
    expect(r.status).not.toBe(0);
    expect(r.args).toContain("src/bad.ts");
    expect(r.output).toContain("::error file=src/bad.ts::");
  });

  it("(ii) a head that edits only a .md file exits 0 without calling deno", () => {
    const r = run({}, { "README.md": "edited\n" });
    expect(r.status).toBe(0);
    expect(r.args).toEqual([]);
  });

  it("(iii) an unformatted .ts file untouched by the head is not passed", () => {
    const r = run(
      { "src/old.ts": "// UNFORMATTED\n" },
      { "src/new.ts": "export {};\n" },
    );
    expect(r.status).toBe(0);
    expect(r.args).toContain("src/new.ts");
    expect(r.args).not.toContain("src/old.ts");
  });

  it("(iv) a file name holding a space is passed whole", () => {
    const r = run({}, { "src/my file.ts": "export {};\n" });
    expect(r.status).toBe(0);
    expect(r.args).toContain("src/my file.ts");
  });

  it("fails closed when the base ref cannot be fetched", () => {
    const r = run({}, { "src/new.ts": "export {};\n" }, "no-such-branch");
    expect(r.status).not.toBe(0);
    expect(r.args).toEqual([]);
  });

  it("a file the base edits after the merge commit was built is not passed", () => {
    const { dir, origin } = mergeOf(
      { "src/base-only.ts": "export {};\n" },
      { "src/new.ts": "export {};\n" },
    );
    write(origin, { "src/base-only.ts": "export const later = 1;\n" });
    git(origin, "commit", "-q", "-a", "-m", "base moves");
    const r = execute(dir);
    expect(r.status).toBe(0);
    expect(r.args).toContain("src/new.ts");
    expect(r.args).not.toContain("src/base-only.ts");
  });

  it("fails closed when a merge checkout is too shallow to show its first parent", () => {
    const { dir } = mergeOf({}, { "src/bad.ts": "// UNFORMATTED\n" });
    const r = execute(shallow(dir, 1));
    expect(r.status).not.toBe(0);
    expect(r.output).toContain("cannot read the merge commit's first parent");
  });

  it("names its base, and the workflow's own depth reaches the first parent", () => {
    const depth = Number(/^\s+fetch-depth: (\d+)$/m.exec(WORKFLOW)?.[1]);
    const { dir } = mergeOf({}, { "src/new.ts": "export {};\n" });
    const merged = execute(shallow(dir, depth));
    expect(merged.status).toBe(0);
    expect(merged.args).toContain("src/new.ts");
    expect(merged.output).toMatch(
      /base: [0-9a-f]{40} \(first parent of the merge commit\)/,
    );
    const plain = run({}, { "src/new.ts": "export {};\n" });
    expect(plain.output).toMatch(/base: [0-9a-f]{40} \(fetched tip of main\)/);
  });

  it("escapes a hostile file name in its annotation", () => {
    const r = run({}, {
      "src/a%b,c:d\n::add-mask::e.ts": "// UNFORMATTED\n",
    });
    expect(r.status).not.toBe(0);
    const lines = r.output.split("\n").filter((l) => l.startsWith("::"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(
      "::error file=src/a%25b%2Cc%3Ad%0A%3A%3Aadd-mask%3A%3Ae.ts::",
    );
  });

  it("prints no command for a formatted file with a hostile name", () => {
    const r = run({}, {
      "src/a\n::add-mask::b.ts": "export {};\n",
      "src/c##[add-mask]d.ts": "export {};\n",
    });
    expect(r.status).toBe(0);
    expect(r.output).toContain("ok: src/a%0A::add-mask::b.ts");
    expect(commands(r.output)).toEqual([]);
  });

  it("defuses a hostile name that deno itself prints", () => {
    const files = {
      "src/a\n::add-mask::b.ts": "export {};\n",
      "src/c\r::add-mask::d.ts": "export {};\n",
      "src/e##[add-mask]f.ts": "export {};\n",
    };
    const r = run({}, files, "main", "1");
    expect(r.status).toBe(0);
    expect(r.output).toContain("| ::add-mask::b.ts");
    expect(commands(r.output)).toEqual([]);
  });
});

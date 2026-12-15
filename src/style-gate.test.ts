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

describe("manifold-eval format step (executed)", () => {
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

  // A stub `deno` that logs each argument on its own line, prints nothing,
  // and exits 1 when any file it is handed contains UNFORMATTED.
  const stubDir = path.join(tmp, "bin");
  fs.mkdirSync(stubDir);
  fs.writeFileSync(
    path.join(stubDir, "deno"),
    [
      "#!/usr/bin/env bash",
      'printf "%s\\n" "$@" >> "$STUB_LOG"',
      "for a in \"$@\"; do",
      '  if [ -f "$a" ] && grep -q UNFORMATTED "$a"; then exit 1; fi',
      "done",
      "exit 0",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );

  let n = 0;
  /** A clone whose origin/main holds `base` and whose HEAD adds `head`. */
  function run(
    base: Record<string, string>,
    head: Record<string, string>,
    baseRef = "main",
  ) {
    const dir = path.join(tmp, `case-${n++}`);
    const origin = `${dir}-origin`;
    fs.mkdirSync(origin, { recursive: true });
    git(origin, "init", "-q", "-b", "main");
    write(origin, { "README.md": "base\n", ...base });
    git(origin, "add", "-A");
    git(origin, "commit", "-q", "-m", "base");
    git(tmp, "clone", "-q", origin, dir);
    write(dir, head);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "head");
    const log = path.join(dir, ".stub-log");
    fs.writeFileSync(log, "");
    const r = spawnSync("bash", ["-c", body], {
      cwd: dir,
      env: {
        PATH: `${stubDir}:${process.env.PATH ?? ""}`,
        BASE_REF: baseRef,
        STUB_LOG: log,
      },
      encoding: "utf8",
    });
    return {
      status: r.status,
      output: `${r.stdout}${r.stderr}`,
      args: fs.readFileSync(log, "utf8").split("\n").filter(Boolean),
    };
  }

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
});

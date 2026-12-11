/**
 * The floor's web-surface source (VLCN-3625) — the reusable quality workflow
 * runs the web surfaces against either a deployed address (`base_url`) or a
 * directory the caller builds and serves on the runner's loopback address
 * (`serve_dir`, optional `build`), exactly one of the two. Read as text with
 * node built-ins (the workflow-images pattern, no yaml dependency); the
 * validation step's body is extracted and executed with bash.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SRC_DIR, "..");
const WORKFLOW = fs.readFileSync(path.join(REPO_ROOT, ".github/workflows/quality.yml"), "utf8");
const LINES = WORKFLOW.split("\n");

const indentOf = (line: string): number => line.length - line.trimStart().length;

/** The lines of one `workflow_call` input's mapping, keyed by input name. */
function inputBlock(name: string): string {
  const start = LINES.findIndex((l) => new RegExp(`^ {6}${name}:\\s*$`).test(l));
  if (start < 0) return "";
  const out: string[] = [];
  for (const line of LINES.slice(start + 1)) {
    if (line.trim() !== "" && indentOf(line) <= 6) break;
    out.push(line);
  }
  return out.join("\n");
}

/** Every `run:` body in the file: inline values and block scalars, dedented. */
function runBodies(): string[] {
  const bodies: string[] = [];
  LINES.forEach((line, i) => {
    const m = /^(\s*)(-\s+)?run:\s*(.*)$/.exec(line);
    if (!m) return;
    const keyIndent = m[1].length + (m[2]?.length ?? 0);
    const rest = m[3].trim();
    if (!/^[|>][-+]?$/.test(rest)) {
      bodies.push(rest);
      return;
    }
    const block: string[] = [];
    for (const next of LINES.slice(i + 1)) {
      if (next.trim() !== "" && indentOf(next) <= keyIndent) break;
      block.push(next);
    }
    const nonEmpty = block.filter((l) => l.trim() !== "");
    const strip = nonEmpty.length ? Math.min(...nonEmpty.map(indentOf)) : 0;
    bodies.push(block.map((l) => l.slice(strip)).join("\n").trimEnd());
  });
  return bodies;
}

/** The text of the step whose `name:` starts with `prefix` (up to the next step). */
function stepText(prefix: string): string {
  const start = LINES.findIndex((l) => l.trimStart().startsWith(`- name: ${prefix}`));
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
  const strip = Math.min(...nonEmpty.map(indentOf));
  return block.map((l) => l.slice(strip)).join("\n").trimEnd();
}

const VALIDATE = "Validate web surface source";
const SERVE = "Build and serve serve_dir";

describe("quality.yml top-level keys", () => {
  // GitHub's workflow parser rejects a duplicated mapping key, so a repeated
  // top-level key breaks the workflow for every caller (PR #30 review).
  it("declares each top-level key exactly once", () => {
    const keys = LINES.map((l) => /^([A-Za-z_][\w-]*):/.exec(l)?.[1]).filter(
      (k): k is string => k !== undefined,
    );
    expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([]);
    expect(keys).toContain("name");
  });
});

describe("quality.yml inputs", () => {
  it("adds `build` as a string input defaulting to \"\"", () => {
    const block = inputBlock("build");
    expect(block).toMatch(/^\s+type: string\s*$/m);
    expect(block).toMatch(/^\s+default: ""\s*$/m);
  });

  it("adds `serve_dir` as a string input defaulting to \"\"", () => {
    const block = inputBlock("serve_dir");
    expect(block).toMatch(/^\s+type: string\s*$/m);
    expect(block).toMatch(/^\s+default: ""\s*$/m);
  });

  it("makes `base_url` optional with default \"\"", () => {
    const block = inputBlock("base_url");
    expect(block).toMatch(/^\s+type: string\s*$/m);
    expect(block).not.toMatch(/required:\s*true/);
    expect(block).toMatch(/^\s+required: false\s*$/m);
    expect(block).toMatch(/^\s+default: ""\s*$/m);
  });
});

describe("run bodies never interpolate inputs", () => {
  const bodies = runBodies();

  it("extracts at least one run body (a parse bug must not pass vacuously)", () => {
    expect(bodies.length).toBeGreaterThanOrEqual(1);
  });

  it("no run body contains `${{ inputs.`", () => {
    for (const body of bodies) expect(body).not.toContain("${{ inputs.");
  });
});

describe("exactly-one-source validation step", () => {
  it("comes before the serve step and before Run tier surfaces", () => {
    const at = (prefix: string) => LINES.findIndex((l) => l.trimStart().startsWith(`- name: ${prefix}`));
    expect(at(VALIDATE)).toBeGreaterThanOrEqual(0);
    expect(at(VALIDATE)).toBeLessThan(at(SERVE));
    expect(at(VALIDATE)).toBeLessThan(at("Run tier surfaces"));
  });

  it("reads both inputs through env", () => {
    const text = stepText(VALIDATE);
    expect(text).toMatch(/^\s+BASE_URL: \$\{\{ inputs\.base_url \}\}\s*$/m);
    expect(text).toMatch(/^\s+SERVE_DIR: \$\{\{ inputs\.serve_dir \}\}\s*$/m);
  });

  const body = stepRunBody(VALIDATE);
  const cases: Array<[string, Record<string, string>, number]> = [
    ["neither set", {}, 1],
    ["only BASE_URL", { BASE_URL: "https://preview.example.com" }, 0],
    ["only SERVE_DIR", { SERVE_DIR: "dist" }, 0],
    ["both set", { BASE_URL: "https://preview.example.com", SERVE_DIR: "dist" }, 1],
  ];

  it.each(cases)("%s (env %o) exits %i", (_label, env, expected) => {
    expect(body.length).toBeGreaterThan(0);
    const run = spawnSync("bash", ["-c", body], {
      env: { PATH: process.env.PATH ?? "", ...env },
      encoding: "utf8",
    });
    expect(run.status).toBe(expected);
    if (expected !== 0) {
      const output = `${run.stdout}${run.stderr}`;
      expect(output).toContain("base_url");
      expect(output).toContain("serve_dir");
    }
  });
});

describe("loopback serve step", () => {
  const text = stepText(SERVE);

  it("runs only when serve_dir is set", () => {
    expect(text).toMatch(/^\s+if: inputs\.serve_dir != ''\s*$/m);
  });

  it("runs from the repository root, not working_directory", () => {
    expect(text).toMatch(/^\s+working-directory: \$\{\{ github\.workspace \}\}\s*$/m);
    expect(text).not.toContain("inputs.working_directory");
  });

  it("reads build through env", () => {
    expect(text).toMatch(/^\s+BUILD_CMD: \$\{\{ inputs\.build \}\}\s*$/m);
    expect(stepRunBody(SERVE)).toMatch(/^\s*\$BUILD_CMD\s*$/m);
  });

  it("binds the static server to 127.0.0.1", () => {
    expect(text).toContain("--bind 127.0.0.1");
  });

  it("names no other bind address anywhere in the file", () => {
    expect(WORKFLOW).not.toContain("0.0.0.0");
    for (const m of WORKFLOW.matchAll(/--bind\s+(\S+)/g)) expect(m[1]).toBe("127.0.0.1");
    const servers = WORKFLOW.split("\n").filter((l) => l.includes("http.server"));
    expect(servers.length).toBeGreaterThanOrEqual(1);
    for (const line of servers) expect(line).toContain("--bind 127.0.0.1");
  });

  it("waits on the root with curl -sf in a bounded loop", () => {
    expect(text).toMatch(/for _ in \$\(seq 1 \d+\)/);
    expect(text).toMatch(/curl -sf [^\n]*http:\/\/127\.0\.0\.1:/);
  });

  it("writes a 127.0.0.1 BASE_URL to $GITHUB_ENV", () => {
    expect(text).toMatch(/echo "BASE_URL=http:\/\/127\.0\.0\.1:[^"]*" >> "\$GITHUB_ENV"/);
  });

  it("carries no secrets reference", () => {
    expect(text.length).toBeGreaterThan(0);
    expect(text).not.toMatch(/secrets/);
  });

  it("feeds Run tier surfaces the served address when serve_dir is set", () => {
    expect(stepText("Run tier surfaces")).toMatch(
      /^\s+BASE_URL: \$\{\{ inputs\.serve_dir != '' && env\.BASE_URL \|\| inputs\.base_url \}\}\s*$/m,
    );
  });
});

describe("workflow permissions", () => {
  it("is exactly `contents: read`", () => {
    const m = /^permissions:\s*\n((?:[ \t]+\S.*\n)+)/m.exec(WORKFLOW);
    expect(m).not.toBeNull();
    const entries = m![1].split("\n").map((l) => l.trim()).filter(Boolean);
    expect(entries).toEqual(["contents: read"]);
  });
});

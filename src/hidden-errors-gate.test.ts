/**
 * The step of the manifold-eval job that refuses a new place which hides a
 * failure, read as text. What the check itself refuses and passes is shown by
 * .github/hidden-errors/hidden-errors.test.sh, which the step runs first.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const read = (file: string) =>
  fs.readFileSync(path.join(REPO_ROOT, file), "utf8");
const WORKFLOW = read(".github/workflows/manifold-eval.yml");
const STEP = "No new place hides a failure";

/** Each step's text, from its `- name:` line to the next step's. */
const STEPS = WORKFLOW.split(/^(?= {6}- name: )/m).slice(1);
const indexOf = (name: string) =>
  STEPS.findIndex((s) => s.startsWith(`      - name: ${name}`));
const step = STEPS[indexOf(STEP)] ?? "";

describe("manifold-eval hidden-errors step (text)", () => {
  it("keeps the required check's job key and name, and the depth that holds the base", () => {
    expect(WORKFLOW).toMatch(/^ {2}manifold-eval:\n {4}name: manifold-eval$/m);
    expect(STEPS[indexOf("Checkout")]).toMatch(/^ {10}fetch-depth: 2$/m);
  });

  it("runs on a pull request, after the checkout and before the Node gate", () => {
    expect(step.split("\n")[0]).toBe(`      - name: ${STEP}`);
    expect(step).toMatch(/^ {8}if: github\.event_name == 'pull_request'$/m);
    expect(step).toMatch(/^ {8}shell: bash$/m);
    expect(indexOf("Checkout")).toBeGreaterThanOrEqual(0);
    expect(indexOf(STEP)).toBeGreaterThan(indexOf("Checkout"));
    expect(indexOf(STEP)).toBeLessThan(indexOf("Node gate"));
  });

  it("fails closed, and runs the self-test before the check", () => {
    expect(step).toContain("set -euo pipefail");
    expect(step.match(/::error /g)).toHaveLength(2);
    const selfTest = step.indexOf(
      "bash .github/hidden-errors/hidden-errors.test.sh",
    );
    const check = step.indexOf(
      'bash .github/hidden-errors/hidden-errors.sh --base "$base"',
    );
    expect(selfTest).toBeGreaterThan(0);
    expect(check).toBeGreaterThan(selfTest);
  });

  it("installs Semgrep from one exact pin", () => {
    const pins = read(".github/hidden-errors/semgrep.txt").split("\n");
    expect(pins.filter((l) => l.startsWith("semgrep"))).toEqual([
      "semgrep==1.190.0",
    ]);
    expect(WORKFLOW).not.toMatch(/semgrep[=@]/i);
    expect(read(".github/hidden-errors/hidden-errors.sh")).not.toMatch(
      /semgrep[=@]/i,
    );
  });
});

/**
 * Reusable-workflow runner images (VLCN-3625) — every `runs-on` in the
 * reusable workflows names a versioned Ubuntu image, never a floating
 * label. ubuntu-latest moved to Ubuntu 26.04, where Playwright could not
 * install chromium; a caller cannot set the runner of a job in a called
 * workflow, so the pin lives here and this gate keeps it.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SRC_DIR, "..");

const REUSABLE_WORKFLOWS = [
  ".github/workflows/blocks.yml",
  ".github/workflows/blocks-change.yml",
  ".github/workflows/blocks-week.yml",
  ".github/workflows/quality.yml",
] as const;

const PINNED_IMAGE = /^ubuntu-[0-9]{2}\.[0-9]{2}$/;

// A line regex, not a YAML parser. A list form (`runs-on:` then `- ubuntu-24.04`),
// an inline comment and a quoted value capture strings PINNED_IMAGE does not
// match, so these forms fail the gate rather than pass it; the tests below hold that.
function runsOnValues(text: string): string[] {
  return [...text.matchAll(/^\s*runs-on:(.*)$/gm)].map((m) => m[1].trim());
}

describe("pinned-image matcher", () => {
  it.each(["ubuntu-latest", "ubuntu-24.04-arm-latest", ""])(
    "rejects %j",
    (label) => {
      expect(PINNED_IMAGE.test(label)).toBe(false);
    },
  );

  it("accepts ubuntu-24.04", () => {
    expect(PINNED_IMAGE.test("ubuntu-24.04")).toBe(true);
  });
});

describe("runsOnValues fails closed on forms it does not parse", () => {
  it.each([
    ["a list form", "jobs:\n  a:\n    runs-on:\n      - ubuntu-24.04\n"],
    ["an inline comment", "jobs:\n  a:\n    runs-on: ubuntu-24.04 # note\n"],
    ["a quoted value", 'jobs:\n  a:\n    runs-on: "ubuntu-24.04"\n'],
  ])("%s yields values none of which pass", (_form, text) => {
    const values = runsOnValues(text);
    expect(values.length).toBeGreaterThanOrEqual(1);
    for (const value of values) {
      expect(PINNED_IMAGE.test(value)).toBe(false);
    }
  });

  it("reads the plain form exactly", () => {
    expect(runsOnValues("jobs:\n  a:\n    runs-on: ubuntu-24.04\n")).toEqual([
      "ubuntu-24.04",
    ]);
  });
});

describe("reusable workflow runner images", () => {
  for (const file of REUSABLE_WORKFLOWS) {
    describe(file, () => {
      const values = runsOnValues(
        fs.readFileSync(path.join(REPO_ROOT, file), "utf8"),
      );

      it("has at least one runs-on (a parse bug must not pass vacuously)", () => {
        expect(values.length).toBeGreaterThanOrEqual(1);
      });

      it("pins every runs-on to a versioned ubuntu image", () => {
        for (const value of values) {
          expect(value, `runs-on: ${value}`).toMatch(PINNED_IMAGE);
        }
      });
    });
  }
});

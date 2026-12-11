/**
 * Reusable-workflow runner images (VLCN-3625) — every `runs-on` in the two
 * reusable consumer workflows names a versioned Ubuntu image, never a floating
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
  ".github/workflows/quality.yml",
  ".github/workflows/quality-nightly.yml",
] as const;

const PINNED_IMAGE = /^ubuntu-[0-9]{2}\.[0-9]{2}$/;

function runsOnValues(text: string): string[] {
  return [...text.matchAll(/^\s*runs-on:(.*)$/gm)].map((m) => m[1].trim());
}

describe("pinned-image matcher", () => {
  it.each(["ubuntu-latest", "ubuntu-24.04-arm-latest", ""])("rejects %j", (label) => {
    expect(PINNED_IMAGE.test(label)).toBe(false);
  });

  it("accepts ubuntu-24.04", () => {
    expect(PINNED_IMAGE.test("ubuntu-24.04")).toBe(true);
  });
});

describe("reusable workflow runner images", () => {
  for (const file of REUSABLE_WORKFLOWS) {
    describe(file, () => {
      const values = runsOnValues(fs.readFileSync(path.join(REPO_ROOT, file), "utf8"));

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

/**
 * Surface parity — repo-wide structural gate (VLCN-631; build-fidelity
 * doctrine Forum 0db70efc).
 *
 * 1. Surface convention parity: every dir under src/surfaces/<name>/ ships
 *    checks.ts + index.ts + checks.test.ts AND is exported as
 *    "./surfaces/<name>" in package.json — both directions, no grandfathering.
 * 2. Consumer registry absence: this repository is public, so the consumer
 *    registry (doctrine P2.7) is kept outside it; surfaces.registry.json must
 *    not exist here. Registry coverage is read nightly outside this repository.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SRC_DIR, "..");
const SURFACES_DIR = path.join(SRC_DIR, "surfaces");

const REQUIRED_FILES = ["checks.ts", "index.ts", "checks.test.ts"] as const;

const surfaceDirs = fs
  .readdirSync(SURFACES_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();

const pkg = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"),
) as {
  exports?: Record<string, string>;
};
const exportEntries = pkg.exports ?? {};

describe("surface convention parity", () => {
  it("discovers the surface dirs (a glob bug must not pass vacuously)", () => {
    expect(surfaceDirs).toEqual(["hygiene", "web-smoke", "worker-contract"]);
  });

  for (const surface of surfaceDirs) {
    describe(`surfaces/${surface}`, () => {
      for (const file of REQUIRED_FILES) {
        it(`ships ${file}`, () => {
          expect(
            fs.existsSync(path.join(SURFACES_DIR, surface, file)),
            `src/surfaces/${surface}/${file} is required by the surface convention (CLAUDE.md "Naming")`,
          ).toBe(true);
        });
      }

      it(`is exported as "./surfaces/${surface}" in package.json`, () => {
        expect(
          exportEntries[`./surfaces/${surface}`],
          `package.json exports must map "./surfaces/${surface}" to the surface's index.ts`,
        ).toBe(`./src/surfaces/${surface}/index.ts`);
      });
    });
  }

  it("has no package.json surface export without a backing surface dir", () => {
    const exported = Object.keys(exportEntries)
      .filter((key) => key.startsWith("./surfaces/"))
      .map((key) => key.slice("./surfaces/".length))
      .sort();
    expect(exported).toEqual(surfaceDirs);
  });
});

describe("consumer registry absence", () => {
  it("does not ship surfaces.registry.json", () => {
    expect(
      fs.existsSync(path.join(REPO_ROOT, "surfaces.registry.json")),
      "surfaces.registry.json must not exist: the consumer registry is kept outside this public repository",
    ).toBe(false);
  });
});

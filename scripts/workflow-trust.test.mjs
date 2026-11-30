import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { validateCrowdmapConfig } from "./validation.mjs";

const workflow = readFileSync(new URL("../.github/workflows/json-diff.yml", import.meta.url), "utf8");
const overlayScript = new URL("./overlay-pr-map.sh", import.meta.url);

function run(command, args, cwd, expectedStatus = 0) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
    },
  });
  assert.equal(result.status, expectedStatus, `${command} ${args.join(" ")}: ${result.stderr}`);
  return result;
}

for (const candidateConfig of ["missing", "untrusted"]) {
  test(`JSON diff overlays only the map when PR configuration is ${candidateConfig}`, () => {
    const root = mkdtempSync(join(tmpdir(), "crowdmap-workflow-trust-"));
    const repository = join(root, "repository");
    const current = join(root, "current");
    const trustedConfig = { game: { id: "imperian", title: "The Imperian Map" }, map: { source: "Map/map" }, plugins: [] };
    try {
      mkdirSync(join(repository, "Map"), { recursive: true });
      writeFileSync(join(repository, "crowdmap.json"), JSON.stringify(trustedConfig));
      writeFileSync(join(repository, "Map/map"), "base map bytes");
      writeFileSync(join(repository, "package.json"), "trusted dependencies");
      run("git", ["init", "-b", "development"], repository);
      run("git", ["add", "."], repository);
      run("git", ["commit", "-m", "base"], repository);
      run("git", ["switch", "-c", "candidate"], repository);
      if (candidateConfig === "missing") rmSync(join(repository, "crowdmap.json"));
      else writeFileSync(join(repository, "crowdmap.json"), "invalid untrusted config");
      writeFileSync(join(repository, "Map/map"), "candidate map bytes");
      writeFileSync(join(repository, "package.json"), "untrusted dependencies");
      run("git", ["add", "-A"], repository);
      run("git", ["commit", "-m", "candidate"], repository);
      const eventHead = run("git", ["rev-parse", "HEAD"], repository).stdout.trim();
      writeFileSync(join(repository, "Map/map"), "newer map bytes");
      run("git", ["commit", "-am", "newer head"], repository);
      run("git", ["switch", "development"], repository);
      run("git", ["clone", repository, current], root);
      run("bash", [fileURLToPath(overlayScript), eventHead], current);
      const config = JSON.parse(readFileSync(join(current, "crowdmap.json"), "utf8"));
      assert.deepEqual(validateCrowdmapConfig(config), trustedConfig);
      assert.equal(readFileSync(join(current, "Map/map"), "utf8"), "candidate map bytes");
      assert.equal(readFileSync(join(current, "package.json"), "utf8"), "trusted dependencies");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

test("shared publication requires the development branch", () => {
  const publish = readFileSync(new URL("../.github/workflows/publish-map.yml", import.meta.url), "utf8");
  assert.match(publish, /jobs:\n  publish:\n    if: github\.ref == 'refs\/heads\/development'\n/);
});

test("JSON diff comments identify the exact PR head commit", () => {
  assert.match(workflow, /PR_HEAD_SHA: \$\{\{ github\.event\.pull_request\.head\.sha \}\}/);
  assert.match(workflow, /overlay-pr-map\.sh "\$PR_HEAD_SHA"/);
  assert.match(workflow, /<summary>Open to see the diff for commit \$PR_HEAD_SHA<\/summary>/);
});

test("map overlay rejects invalid entries and supports a mapless template", () => {
  const root = mkdtempSync(join(tmpdir(), "crowdmap-map-input-"));
  try {
    run("git", ["init", "-b", "development"], root);
    run("git", ["commit", "--allow-empty", "-m", "mapless template"], root);
    const template = run("git", ["rev-parse", "HEAD"], root).stdout.trim();
    run("git", ["remote", "add", "origin", root], root);
    const overlay = (sha, expectedStatus, ...options) =>
      run("bash", [fileURLToPath(overlayScript), sha, ...options], root, expectedStatus);

    overlay(template, 0, "--allow-missing");
    overlay(template, 1);
    mkdirSync(join(root, "Map"));
    const map = join(root, "Map/map");
    writeFileSync(map, "");
    run("git", ["add", "Map/map"], root);
    run("git", ["commit", "-m", "legacy empty template"], root);
    const placeholder = run("git", ["rev-parse", "HEAD"], root).stdout.trim();
    overlay(placeholder, 0, "--allow-missing");
    overlay(template, 0, "--allow-missing");
    overlay(placeholder, 1);

    writeFileSync(map, "trusted map");
    run("git", ["add", "Map/map"], root);
    run("git", ["commit", "-m", "base map"], root);
    const base = run("git", ["rev-parse", "HEAD"], root).stdout.trim();
    run("git", ["checkout", "--detach", placeholder], root);
    overlay(base, 0, "--allow-missing");
    assert.equal(readFileSync(map, "utf8"), "trusted map");
    run("git", ["checkout", "--detach", "-f", base], root);
    run("git", ["checkout", "--detach", template], root);
    overlay(placeholder, 1, "--allow-missing");
    overlay(base, 0, "--allow-missing");
    assert.equal(readFileSync(map, "utf8"), "trusted map");
    run("git", ["checkout", "--detach", "-f", base], root);

    for (const invalid of ["deleted", "empty", "symlink"]) {
      rmSync(map);
      if (invalid === "empty") writeFileSync(map, "");
      if (invalid === "symlink") symlinkSync("other-map", map);
      run("git", ["add", "-A"], root);
      run("git", ["commit", "-m", invalid], root);
      const candidate = run("git", ["rev-parse", "HEAD"], root).stdout.trim();
      run("git", ["checkout", "--detach", base], root);
      overlay(candidate, 1, "--allow-missing");
      assert.equal(readFileSync(map, "utf8"), "trusted map");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("JSON diff compares tuples in order and other arrays as sets", () => {
  const root = mkdtempSync(join(tmpdir(), "crowdmap-json-diff-"));
  const diffScript = fileURLToPath(new URL("./create-diff.sh", import.meta.url));
  try {
    writeFileSync(join(root, "old.json"), JSON.stringify({ coordinates: [1, 2, 3], size: [4, 5], neighbors: [3, 2] }));
    writeFileSync(join(root, "current.json"), JSON.stringify({ coordinates: [1, 2, 3], size: [4, 5], neighbors: [2, 3] }));
    assert.match(run("bash", [diffScript, "old.json", "current.json"], root).stdout, /No diff/);
    writeFileSync(join(root, "current.json"), JSON.stringify({ coordinates: [2, 1, 3], size: [4, 5], neighbors: [2, 3] }));
    assert.match(run("bash", [diffScript, "old.json", "current.json"], root, 1).stdout, /coordinates/);
    writeFileSync(join(root, "current.json"), JSON.stringify({ coordinates: [1, 2, 3], size: [5, 4], neighbors: [2, 3] }));
    assert.match(run("bash", [diffScript, "old.json", "current.json"], root, 1).stdout, /size/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("JSON normalization failure stops the workflow before comment publication", () => {
  const root = mkdtempSync(join(tmpdir(), "crowdmap-json-failure-"));
  try {
    for (const directory of ["old/Map", "current/Map", ".crowdmap-platform/scripts"]) {
      mkdirSync(join(root, directory), { recursive: true });
    }
    copyFileSync(new URL("./create-diff.sh", import.meta.url), join(root, ".crowdmap-platform/scripts/create-diff.sh"));
    writeFileSync(join(root, ".crowdmap-platform/scripts/generate-map.mjs"), "// Use the pre-generated fixtures.\n");
    writeFileSync(join(root, "old/Map/map.json"), "{}");
    writeFileSync(join(root, "current/Map/map.json"), "{");
    const generateStep = workflow.match(/      - name: Generate exports and comment\n[\s\S]*?        run: \|\n([\s\S]*?)(?=      - uses:)/)?.[1];
    assert.ok(generateStep, "The diff generation step must be present");
    const shell = generateStep.replace(/^ {10}/gm, "");
    const result = run("bash", ["-e", "-c", `PR_HEAD_SHA=test\n${shell}`], root, 1);
    assert.match(result.stderr, /error occurred while normalizing the JSON maps/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Danger and JSON diff skip feedback if the PR base changes without a new head", async () => {
  const danger = readFileSync(new URL("../.github/workflows/danger.yml", import.meta.url), "utf8");
  const event = { head: { sha: "head" }, base: { ref: "development", sha: "base" } };
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  for (const source of [danger, workflow]) {
    const script = source.match(/          script: \|\n((?: {12}[^\n]*\n)+)/)[1].replace(/^ {12}/gm, "");
    const check = new AsyncFunction("github", "context", "core", "require", script);
    for (const base of [{ ref: "another-branch", sha: "base" }, { ref: "development", sha: "new-base" }]) {
      const github = { rest: { pulls: { get: async () => ({ data: { ...event, state: "open", base } }) } } };
      const context = { repo: {}, issue: { number: 1 }, payload: { pull_request: event } };
      const notices = [];
      const result = await check(github, context, { notice: (message) => notices.push(message) }, () => {
        assert.fail("Stale JSON diff must stop before reading the comment body");
      });
      if (source === danger) assert.equal(result, false);
      assert.equal(notices.length, 1);
    }
  }
});

test("JSON diff skips a missing or empty baseline and only compares two maps", () => {
  const gate = workflow.match(/      - name: Check for comparable maps\n[\s\S]*?        run: \|\n([\s\S]*?)(?=      - uses:)/)?.[1];
  assert.ok(gate);
  assert.match(workflow, /name: Generate exports and comment\n        if: steps\.maps\.outputs\.ready == 'true'/);
  assert.match(workflow, /uses: actions\/github-script@v9\n        if: steps\.maps\.outputs\.ready == 'true'/);
  const root = mkdtempSync(join(tmpdir(), "crowdmap-diff-readiness-"));
  try {
    for (const directory of ["old/Map", "current/Map"]) mkdirSync(join(root, directory), { recursive: true });
    writeFileSync(join(root, "current/Map/map"), "first map");
    const output = join(root, "output");
    const check = () => {
      writeFileSync(output, "");
      run("bash", ["-e", "-c", `GITHUB_OUTPUT=output
${gate.replace(/^ {10}/gm, "")}`], root);
      return readFileSync(output, "utf8");
    };
    assert.equal(check(), "");
    writeFileSync(join(root, "old/Map/map"), "");
    assert.equal(check(), "");
    writeFileSync(join(root, "old/Map/map"), "base map");
    assert.equal(check(), "ready=true\n");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("map export tolerates uninitialized repositories only when requested", () => {
  const root = mkdtempSync(join(tmpdir(), "crowdmap-mapless-export-"));
  const generator = fileURLToPath(new URL("./generate-map.mjs", import.meta.url));
  try {
    writeFileSync(join(root, "crowdmap.json"), JSON.stringify({
      game: { id: "template", title: "Template Map" }, map: { source: "Map/map" },
    }));
    run("node", [generator, root, "--allow-missing"], root);
    run("node", [generator, root], root, 1);
    mkdirSync(join(root, "Map"));
    writeFileSync(join(root, "Map/map"), "");
    run("node", [generator, root, "--allow-missing"], root);
    run("node", [generator, root], root, 1);
    rmSync(join(root, "Map/map"));
    symlinkSync("missing-target", join(root, "Map/map"));
    run("node", [generator, root, "--allow-missing"], root, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

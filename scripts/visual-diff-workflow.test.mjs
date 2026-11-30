import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflow = readFileSync(new URL("../.github/workflows/show-map-diffs.yml", import.meta.url), "utf8");
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const [inspect, isCurrent, verifyPublication] = Array.from(
  workflow.matchAll(/          script: \|\n((?:(?: {12}[^\n]*)?\n)+)/g),
  ([, script]) => new AsyncFunction("github", "context", "core", script.replace(/^ {12}/gm, "")),
);

const base = { ref: "development", sha: "base-commit", repo: { owner: { login: "org" }, name: "map" } };
const head = { ref: "change", sha: "head-commit", repo: { owner: { login: "contributor" }, name: "map" } };
const context = {
  payload: { pull_request: { base, head } },
  repo: { owner: "org", repo: "map" },
  issue: { number: 1 },
};

function githubWithMaps(baseEntries, headEntries, ancestorEntries = baseEntries) {
  const ancestorSha = ancestorEntries === baseEntries ? base.sha : "ancestor-commit";
  const entries = { [base.sha]: baseEntries, [head.sha]: headEntries, [ancestorSha]: ancestorEntries };
  return { rest: {
    repos: {
      compareCommitsWithBasehead: async ({ owner, repo, basehead }) => {
        assert.equal(owner, "org");
        assert.equal(repo, "map");
        assert.equal(basehead, `${base.sha}...${head.sha}`);
        return { data: { merge_base_commit: { sha: ancestorSha, commit: { tree: { sha: ancestorSha } } } } };
      },
    },
    git: {
      getCommit: async ({ owner, commit_sha }) => {
        assert.equal(commit_sha, owner === "org" ? base.sha : head.sha);
        return { data: { tree: { sha: commit_sha } } };
      },
      getTree: async ({ tree_sha }) => ({
        data: { tree: tree_sha.startsWith("map:")
          ? entries[tree_sha.slice(4)]
          : [{ path: "Map", type: "tree", sha: `map:${tree_sha}` }] },
      }),
    },
  } };
}

const map = { path: "map", type: "blob", mode: "100644", size: 10, sha: "map-blob" };

test("visual diff skips identical maps and checks changed maps at the event commits", async () => {
  assert.equal(await inspect(githubWithMaps([], []), context), false);
  assert.equal(await inspect(githubWithMaps([map], [map]), context), false);
  assert.equal(await inspect(githubWithMaps([map], [{ ...map, sha: "changed-blob" }]), context), true);
});

test("visual diff ignores base-only map changes and still detects changes made by the PR", async () => {
  const ancestor = [map];
  const advancedBase = [{ ...map, sha: "advanced-base-map" }];
  const candidate = [{ ...map, sha: "candidate-map" }];
  assert.equal(await inspect(githubWithMaps(advancedBase, ancestor, ancestor), context), false);
  assert.equal(await inspect(githubWithMaps(advancedBase, candidate, ancestor), context), true);
  assert.equal(await inspect(githubWithMaps(advancedBase, advancedBase, ancestor), context), false);
});

test("visual diff skips initialization with a missing or empty base map", async () => {
  const placeholder = { ...map, size: 0, sha: "legacy-empty-map" };
  assert.equal(await inspect(githubWithMaps([], [map]), context), false);
  assert.equal(await inspect(githubWithMaps([placeholder], [map]), context), false);
  assert.equal(await inspect(githubWithMaps([placeholder], [placeholder]), context), false);
  assert.equal(await inspect(githubWithMaps([placeholder], []), context), false);
  await assert.rejects(inspect(githubWithMaps([], [placeholder]), context), /non-empty/);
});

test("visual diff rejects missing and non-regular candidate maps", async () => {
  await assert.rejects(inspect(githubWithMaps([map], []), context), /requires Map\/map/);
  await assert.rejects(inspect(githubWithMaps([map], [{ ...map, mode: "120000" }]), context), /regular file/);
  await assert.rejects(inspect(githubWithMaps([map], [{ ...map, size: 0 }]), context), /non-empty/);
});

test("visual diff runs only for the live PR revisions", async () => {
  const core = { notice() {} };
  const pull = { state: "open", base, head };
  const check = (data) => isCurrent({ rest: { pulls: { get: async () => ({ data }) } } }, context, core);
  assert.equal(await check(pull), true);
  assert.equal(await check({ ...pull, base: { ...base, sha: "advanced-base" } }), false);
  assert.equal(await check({ ...pull, head: { ...head, sha: "advanced-head" } }), false);
});

test("visual diff requires a bot report for the event head", async () => {
  const report = "## Mudlet Map Diff\n_Comparing `head-co` against base branch `development`._";
  const check = async (comments) => {
    const failures = [];
    const github = { rest: { issues: {} }, paginate: async () => comments };
    await verifyPublication(github, context, { setFailed: (message) => failures.push(message) });
    return failures;
  };
  assert.deepEqual(await check([{ user: { login: "github-actions[bot]" }, body: report }]), []);
  assert.equal((await check([{ user: { login: "contributor" }, body: report }])).length, 1);
  assert.equal((await check([{ user: { login: "github-actions[bot]" }, body: report.replace("head-co", "old-map") }])).length, 1);
});

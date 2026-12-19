import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PRODUCTION_REF, main } from "./advance-production-branch.mjs";

const TOKEN = "ghs_sentinelTokenValue0123456789";
const isolated = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, env: isolated, encoding: "utf8" }).trim();
}

// A bare "remote", a clone that stands for the workflow checkout, and a second clone that stands for
// another run moving the branch. History: a - b - c on main, d on a side branch off a.
let dir;
let remote;
let checkout;
let other;
let commits;

function commit(message) {
  git(
    other,
    ...["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false"],
    ...["commit", "--allow-empty", "--quiet", "-m", message],
  );
  return git(other, "rev-parse", "HEAD");
}

function remoteProduction() {
  const listed = git(remote, "for-each-ref", "--format=%(objectname)", PRODUCTION_REF);
  return listed || null;
}

function setProduction(sha) {
  git(remote, "update-ref", PRODUCTION_REF, sha);
}

function run(sha, options = {}) {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const code = main(
    { SHA: sha, REPO: "owner/repo", GH_TOKEN: TOKEN },
    { remoteFor: () => remote, cwd: checkout, ...options },
  );
  const output = [...log.mock.calls, ...error.mock.calls].flat().join("\n");
  log.mockRestore();
  error.mockRestore();
  return { code, output };
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "advance-production-"));
  remote = join(dir, "remote.git");
  checkout = join(dir, "checkout");
  other = join(dir, "other");
  execFileSync("git", ["init", "--quiet", "--bare", "-b", "main", remote], { env: isolated });
  execFileSync("git", ["init", "--quiet", "-b", "main", other], { env: isolated });
  const a = commit("a");
  const b = commit("b");
  const c = commit("c");
  git(other, "checkout", "--quiet", "-b", "side", a);
  const d = commit("d");
  git(other, "push", "--quiet", remote, "main", "side");
  execFileSync("git", ["clone", "--quiet", remote, checkout], { env: isolated });
  commits = { a, b, c, d };
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

// Runs once, between the moment the script reads the remote and the moment its push lands.
function moveProductionDuringThePush(sha) {
  const hook = join(checkout, ".git", "hooks", "pre-push");
  writeFileSync(
    hook,
    [
      "#!/bin/sh",
      "unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE",
      `git -C '${other}' push --quiet '${remote}' '${sha}:${PRODUCTION_REF}' >/dev/null 2>&1 || exit 1`,
      "",
    ].join("\n"),
  );
  chmodSync(hook, 0o755);
}

// Runs once, after the script has read the remote and before its push asks the remote for its refs:
// the push then sees the new commit, which only a forced push could replace.
function moveProductionBeforeThePush(sha) {
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  writeFileSync(
    join(bin, "git"),
    [
      "#!/bin/sh",
      `if [ "$1" = push ]; then '${realGit}' -C '${other}' push --quiet '${remote}' '${sha}:${PRODUCTION_REF}' >/dev/null 2>&1 || exit 1; fi`,
      `exec '${realGit}' "$@"`,
      "",
    ].join("\n"),
  );
  chmodSync(join(bin, "git"), 0o755);
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
}

describe("advance-production-branch", () => {
  it("creates the branch on the commit when it does not exist yet, and says so", () => {
    const { code, output } = run(commits.c);

    expect(code).toBe(0);
    expect(output).toContain(`production did not exist on the remote: created on ${commits.c}`);
    expect(remoteProduction()).toBe(commits.c);
  });

  it("moves the branch forward to a descendant", () => {
    setProduction(commits.a);

    const { code, output } = run(commits.c);

    expect(code).toBe(0);
    expect(output).toContain(`production advanced from ${commits.a} to ${commits.c}`);
    expect(remoteProduction()).toBe(commits.c);
  });

  it("succeeds without pushing when the branch already contains the commit, and never moves back", () => {
    setProduction(commits.c);

    for (const sha of [commits.c, commits.b, commits.a]) {
      const { code, output } = run(sha);
      expect(code).toBe(0);
      expect(output).toContain(`already contains ${sha}: nothing to do`);
    }
    expect(remoteProduction()).toBe(commits.c);
  });

  it("accepts a commit of main older than its head", () => {
    setProduction(commits.a);

    const { code, output } = run(commits.b);

    expect(code).toBe(0);
    expect(output).toContain(`production advanced from ${commits.a} to ${commits.b}`);
    expect(remoteProduction()).toBe(commits.b);
  });

  it("refuses a commit that is not on main, whether the branch exists or not", () => {
    const first = run(commits.d);
    expect(first.code).toBe(1);
    expect(first.output).toContain(`${commits.d} is not on main`);
    expect(remoteProduction()).toBeNull();

    setProduction(commits.a);
    const later = run(commits.d);
    expect(later.code).toBe(1);
    expect(later.output).toContain(`${commits.d} is not on main`);
    expect(remoteProduction()).toBe(commits.a);
  });

  it("refuses a commit that does not descend from the branch", () => {
    setProduction(commits.d);

    const { code, output } = run(commits.c);

    expect(code).toBe(1);
    expect(output).toContain(`${commits.c} does not descend from production`);
    expect(remoteProduction()).toBe(commits.d);
  });

  it("gives the reason of a push refused by the remote", () => {
    const hook = join(remote, "hooks", "pre-receive");
    writeFileSync(hook, "#!/bin/sh\necho 'updates of production are closed' >&2\nexit 1\n");
    chmodSync(hook, 0o755);

    const { code, output } = run(commits.c);

    expect(code).toBe(1);
    expect(output).toContain("[remote rejected]");
    expect(output).toContain("updates of production are closed");
    expect(remoteProduction()).toBeNull();
  });

  it("succeeds when the branch moved meanwhile to a commit that already contains this one", () => {
    setProduction(commits.a);
    moveProductionDuringThePush(commits.c);

    const { code, output } = run(commits.b);

    expect(code).toBe(0);
    expect(output).toContain(`production moved meanwhile to ${commits.c}, which already contains`);
    expect(remoteProduction()).toBe(commits.c);
  });

  it("fails without forcing when the branch moved meanwhile to a commit that does not contain this one", () => {
    setProduction(commits.a);
    moveProductionDuringThePush(commits.d);

    const { code, output } = run(commits.c);

    expect(code).toBe(1);
    expect(output).toContain("refused");
    expect(remoteProduction()).toBe(commits.d);
  });

  it("never forces the push when the branch moved aside just before it", () => {
    setProduction(commits.a);
    moveProductionBeforeThePush(commits.d);

    const { code, output } = run(commits.c);

    expect(code).toBe(1);
    expect(output).toContain("refused");
    expect(remoteProduction()).toBe(commits.d);
  });

  it("fails without forcing when another run created the branch elsewhere during the first push", () => {
    moveProductionDuringThePush(commits.d);

    const { code } = run(commits.c);

    expect(code).toBe(1);
    expect(remoteProduction()).toBe(commits.d);
  });

  it("fails, and does not take it for an absent branch, when the remote cannot be read", () => {
    // The unreadable path carries the token: the error message must not.
    const { code, output } = run(commits.c, { remoteFor: () => join(dir, TOKEN, "missing.git") });

    expect(code).toBe(1);
    expect(output).toContain("Cannot read refs/heads/main on the remote");
    expect(output).toContain("***");
    expect(output).not.toContain(TOKEN);
    expect(remoteProduction()).toBeNull();
  });

  it("fails when git cannot resolve a fetched branch, instead of taking it for an absent one", () => {
    const bin = join(dir, "bin");
    mkdirSync(bin);
    const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    writeFileSync(
      join(bin, "git"),
      `#!/bin/sh\nif [ "$1" = rev-parse ]; then exit 0; fi\nexec '${realGit}' "$@"\n`,
    );
    chmodSync(join(bin, "git"), 0o755);
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);

    const { code, output } = run(commits.c);

    expect(code).toBe(1);
    expect(output).toContain("Cannot resolve the fetched refs/heads/main");
    expect(remoteProduction()).toBeNull();
  });

  it("ignores the git variables of the calling environment", () => {
    vi.stubEnv("GIT_DIR", join(dir, "not-a-repository"));

    const { code, output } = run(commits.c);

    expect(code).toBe(0);
    expect(output).toContain(`created on ${commits.c}`);
    expect(remoteProduction()).toBe(commits.c);
  });

  it("fails when the commit is not in the checkout", () => {
    const { code, output } = run("0123456789abcdef0123456789abcdef01234567");

    expect(code).toBe(1);
    expect(output).toContain("is not in the checkout");
    expect(remoteProduction()).toBeNull();
  });

  it("validates its inputs before touching git, without echoing them or the token", () => {
    const remoteFor = vi.fn(() => remote);
    const valid = { SHA: commits.c, REPO: "owner/repo", GH_TOKEN: TOKEN };
    const invalid = [
      { SHA: commits.c.slice(0, 39) },
      { SHA: commits.c.toUpperCase() },
      { SHA: `${commits.c} --force` },
      { SHA: undefined },
      { REPO: "owner" },
      { REPO: "owner/repo/extra" },
      { REPO: "owner/.." },
      { REPO: "-owner/repo" },
      { REPO: "owner/repo --force" },
      { REPO: "https://example.test/owner/repo" },
      { GH_TOKEN: "" },
    ];
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const change of invalid) {
      expect(
        main({ ...valid, ...change }, { remoteFor, cwd: checkout }),
        JSON.stringify(change),
      ).toBe(1);
    }
    const output = error.mock.calls.flat().join("\n");
    error.mockRestore();

    expect(remoteFor).not.toHaveBeenCalled();
    expect(output).not.toContain(TOKEN);
    expect(output).not.toContain("--force");
    expect(remoteProduction()).toBeNull();
  });
});

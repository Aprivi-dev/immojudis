#!/usr/bin/env node

// Moves the `production` branch forward to the commit SHA, fast-forward only: never a forced push,
// never a move backwards. Creates the branch on the first run. SHA must be on main.
//
// Called by .github/workflows/release-production.yml (once no migration or index is pending in production)
// and by the last job of apply-supabase-migrations.yml (once the migrations are applied). Vercel
// publishes the `production` branch, its production branch since 19/12/2026 (docs/vercel_setup.md,
// « Activation »). Runs on the Node.js of the runner image (no setup-node): built-in modules only,
// nothing newer than Node.js 20.
//
// Inputs (environment): SHA, REPO (owner/name), GH_TOKEN (the workflow token, `contents: write`).
// The token reaches git through its environment (an HTTP header), never a command line or a URL,
// which other processes and git's own error messages could show.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const PRODUCTION_REF = "refs/heads/production";
const MAIN_REF = "refs/heads/main";
const SHA_PATTERN = /^[0-9a-f]{40}$/;
const REPO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]*\/(?!\.\.?$)[A-Za-z0-9_.-]+$/;

class ReleaseError extends Error {}

function gitRunner({ cwd, env, secrets }) {
  const hidden = secrets.filter(Boolean);
  const redact = (text) => hidden.reduce((value, secret) => value.split(secret).join("***"), text);
  return (args) => {
    const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
    return {
      status: result.status,
      stdout: redact(result.stdout ?? "").trim(),
      stderr: redact((result.stderr || result.error?.message) ?? "").trim(),
    };
  };
}

// The commit of `ref` on the remote, or null when the branch does not exist there.
function readRemote(git, remote, ref) {
  const listed = git(["ls-remote", remote, ref]);
  if (listed.status !== 0) {
    throw new ReleaseError(`Cannot read ${ref} on the remote: ${listed.stderr}`);
  }
  if (!listed.stdout.split("\n").some((line) => line.endsWith(`\t${ref}`))) return null;
  const fetched = git(["fetch", "--quiet", "--no-tags", remote, ref]);
  if (fetched.status !== 0) {
    throw new ReleaseError(`Cannot fetch ${ref}: ${fetched.stderr}`);
  }
  const head = git(["rev-parse", "--verify", "FETCH_HEAD^{commit}"]);
  if (head.status !== 0 || !SHA_PATTERN.test(head.stdout)) {
    throw new ReleaseError(`Cannot resolve the fetched ${ref}: ${head.stderr}`);
  }
  return head.stdout;
}

function isAncestor(git, ancestor, descendant) {
  const result = git(["merge-base", "--is-ancestor", ancestor, descendant]);
  if (result.status === 0) return true;
  if (result.status === 1) return false;
  throw new ReleaseError(`Cannot compare ${ancestor} with ${descendant}: ${result.stderr}`);
}

/**
 * @param {{ sha: string, remote: string, git: (args: string[]) => { status: number | null, stdout: string, stderr: string } }} options
 * @returns {string} what happened, for the run log
 */
function advanceProductionBranch({ sha, remote, git }) {
  if (git(["cat-file", "-e", `${sha}^{commit}`]).status !== 0) {
    throw new ReleaseError(`Commit ${sha} is not in the checkout.`);
  }
  const main = readRemote(git, remote, MAIN_REF);
  if (!main || !isAncestor(git, sha, main)) {
    throw new ReleaseError(`${sha} is not on main (${main ?? "absent"}): refusing to release it.`);
  }
  const current = readRemote(git, remote, PRODUCTION_REF);
  if (current && isAncestor(git, sha, current)) {
    return `production (${current}) already contains ${sha}: nothing to do.`;
  }
  if (current && !isAncestor(git, current, sha)) {
    throw new ReleaseError(
      `${sha} does not descend from production (${current}): refusing to move the branch back or aside.`,
    );
  }
  const pushed = git(["push", "--porcelain", remote, `${sha}:${PRODUCTION_REF}`]);
  if (pushed.status === 0) {
    return current
      ? `production advanced from ${current} to ${sha}.`
      : `production did not exist on the remote: created on ${sha}.`;
  }
  const now = readRemote(git, remote, PRODUCTION_REF);
  if (now && isAncestor(git, sha, now)) {
    return `production moved meanwhile to ${now}, which already contains ${sha}: nothing to do.`;
  }
  // With --porcelain, the reason of a refusal by the remote is on the standard output.
  throw new ReleaseError(
    `Push of ${sha} to production refused, and production (${now ?? "absent"}) does not contain it: ${pushed.stdout} ${pushed.stderr}`,
  );
}

const githubRemote = (repo) => `https://github.com/${repo}.git`;

// `remoteFor` and `cwd` let the tests use a local repository instead of GitHub.
export function main(env = process.env, { remoteFor = githubRemote, cwd = process.cwd() } = {}) {
  const { SHA: sha = "", REPO: repo = "", GH_TOKEN: token = "" } = env;
  if (!SHA_PATTERN.test(sha) || !REPO_PATTERN.test(repo) || !token) {
    console.error(
      "::error::SHA (40 lowercase hexadecimal characters), REPO (owner/name) and GH_TOKEN are required.",
    );
    return 1;
  }
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  // Only what git needs: no inherited variable, no system or user configuration. The checkout of the
  // workflow is trusted explicitly (safe.directory), as actions/checkout does in the configuration
  // left out here.
  const inherited = Object.fromEntries(
    ["PATH", "HOME"].filter((name) => process.env[name]).map((name) => [name, process.env[name]]),
  );
  const git = gitRunner({
    cwd,
    secrets: [token, basic],
    env: {
      ...inherited,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}`,
      GIT_CONFIG_KEY_1: "safe.directory",
      GIT_CONFIG_VALUE_1: cwd,
    },
  });
  try {
    console.log(advanceProductionBranch({ sha, remote: remoteFor(repo), git }));
    return 0;
  } catch (error) {
    if (!(error instanceof ReleaseError)) throw error;
    console.error(`::error title=Production branch not moved::${error.message}`);
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const settings = JSON.parse(readFileSync(resolve(root, ".claude/settings.json"), "utf8"));

const WRITE_TOOLS = [
  "apply_migration",
  "deploy_edge_function",
  "create_edge_function_secret",
  "create_branch",
  "delete_branch",
  "merge_branch",
  "reset_branch",
  "rebase_branch",
  "create_project",
  "pause_project",
  "restore_project",
].map((tool) => `mcp__Supabase__${tool}`);

const entry = settings.hooks.PreToolUse.find((hookEntry) =>
  hookEntry.hooks.some((hook) => hook.command.includes("bloquer-ecriture-supabase.mjs")),
);

describe("blocage des outils Supabase qui écrivent", () => {
  it("déclare un crochet PreToolUse dont le matcher couvre exactement ces outils", () => {
    expect(entry).toBeDefined();
    expect(entry.matcher.split("|").sort()).toEqual([...WRITE_TOOLS].sort());
  });

  it("n'autorise aucun de ces outils dans permissions.allow", () => {
    for (const tool of WRITE_TOOLS) expect(settings.permissions.allow).not.toContain(tool);
  });

  it("garde la confirmation pour le déclenchement de workflows et la fusion de PR", () => {
    expect(settings.permissions.allow).not.toContain("mcp__github__actions_run_trigger");
    expect(settings.permissions.allow).not.toContain("mcp__github__merge_pull_request");
  });

  const command = entry?.hooks[0].command ?? "";
  const run = (input, env = {}) =>
    spawnSync("/bin/sh", ["-c", command], {
      input,
      encoding: "utf8",
      cwd: "/",
      env: { CLAUDE_PROJECT_DIR: root, PATH: dirname(process.execPath), ...env },
    });

  it.each(WRITE_TOOLS)(
    "bloque %s sur la production, sur toute autre cible et sans cible",
    (tool) => {
      for (const toolInput of [
        { project_id: "sgpakxtyvenlpeihuucm", name: "x", query: "select 1" },
        { project_id: "autreprojet", name: "x", query: "select 1" },
        { branch_id: "00000000-0000-4000-8000-000000000001" },
        {},
        undefined,
      ]) {
        const result = run(JSON.stringify({ tool_name: tool, tool_input: toolInput }));
        expect(result.status, JSON.stringify(toolInput)).toBe(2);
        expect(result.stderr).toContain(
          "interdit : aucun agent n'écrit dans la base ; passez par une migration et la CI",
        );
      }
    },
  );

  it.each([
    ["vide", ""],
    ["illisible", "{pas du json"],
    ["nulle", "null"],
  ])("bloque une entrée %s", (_label, input) => {
    expect(run(input).status).toBe(2);
  });

  it("lit une grosse entrée jusqu'au bout : l'appelant n'a pas d'erreur d'écriture", () => {
    const query = "x".repeat(1024 * 1024);
    const result = run(JSON.stringify({ tool_name: WRITE_TOOLS[0], tool_input: { query } }));
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(2);
  });

  it("bloque aussi quand node est introuvable (`|| exit 2`)", () => {
    expect(command).toMatch(/\|\| exit 2$/);
    expect(run("", { PATH: "/nonexistent" }).status).toBe(2);
  });
});

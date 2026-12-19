import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const MIGRATIONS = resolve("supabase/migrations");

/**
 * La définition d'une contrainte telle que la base l'a : celle de la dernière migration qui l'ajoute
 * (`add constraint <name> …`, jusqu'au « ; »), sans les commentaires `--`. `undefined` si aucune ne l'ajoute.
 */
export function lastConstraintDefinition(name: string): string | undefined {
  const added = new RegExp(`add\\s+constraint\\s+${name}\\b[^;]*`, "i");
  return readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .map((file) => readFileSync(resolve(MIGRATIONS, file), "utf8").replace(/--[^\n]*/g, ""))
    .map((sql) => added.exec(sql)?.[0])
    .filter((definition) => definition !== undefined)
    .at(-1);
}

/**
 * Le corps d'une fonction tel que la base l'a : celui de la dernière définition (`create [or replace] function
 * <schéma>.<nom>(`, casse et espaces libres) de la dernière migration qui la définit, sans les commentaires SQL
 * (lignes `--` et blocs) : une ligne mise en commentaire ne compte pas. Erreur si aucune migration ne la définit.
 */
export function lastFunctionBody(qualifiedName: string): string {
  const [schema, name] = qualifiedName.split(".");
  const defined = new RegExp(
    `create\\s+(?:or\\s+replace\\s+)?function\\s+${schema}\\s*\\.\\s*${name}\\s*\\(`,
    "gi",
  );
  const latest = readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .map((file) =>
      readFileSync(resolve(MIGRATIONS, file), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/--[^\n]*/g, ""),
    )
    .filter((sql) => sql.match(defined))
    .at(-1);
  if (!latest) throw new Error(`No migration defines ${qualifiedName}.`);
  const header = latest.slice([...latest.matchAll(defined)].at(-1)!.index);
  const tag = /\$\w*\$/.exec(header)![0];
  const start = header.indexOf(tag) + tag.length;
  return header.slice(start, header.indexOf(tag, start));
}

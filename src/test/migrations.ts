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

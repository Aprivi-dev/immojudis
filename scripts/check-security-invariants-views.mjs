import { stripSql } from "./check-security-invariants-fact-registry.mjs";

// Ouvertures d'une vue du schéma public, dans toute migration qui suit `SINCE` :
//  1. une vue dit `security_invoker = true`, sauf les vues definer ci-dessous, qui disent `security_invoker = false,
//     security_barrier = true` ; une vue matérialisée, ou dont le nom ou les options sont calculés, est refusée ;
//  2. `alter view` (ou `alter table` sur une vue) ne fait que redire ces mêmes options ; une vue d'un autre schéma
//     n'entre pas dans le schéma public ;
//  3. un rôle du navigateur ne reçoit que `select`, et `anon` ou `public` que sur les vues anonymes ci-dessous ;
//     aucun droit sur toutes les tables du schéma public, ni par défaut sur les suivantes ; la table ou la vue
//     donnée, et le rôle qui reçoit une vue, sont écrits en toutes lettres.
// Une exception s'écrit ici, pas dans la migration.
const SINCE = "20270103200000";
const DEFINER_VIEWS = new Set([
  "v_auction_sales_app",
  "v_auction_sales_discovery",
  "v_auction_sales_discovery_search",
  "v_auction_sales_unlocked",
]);
const ANONYMOUS_VIEWS = new Set(["v_auction_sales_app_preview"]);

const CREATE_VIEW =
  /\bcreate\s+(?:or\s+replace\s+)?(?:recursive\s+)?(materialized\s+)?view\s+(?:if\s+not\s+exists\s+)?([^\s(;]*)\s*(?:\((?!\s*security_)[^)]*\)\s*)?(?:with\s*\(([^)]*)\))?/g;
const ALTER_VIEW =
  /\balter\s+(?:materialized\s+)?(view|table)\s+(?:if\s+exists\s+)?(?:only\s+)?([^\s(;]+)\s+([^;]*)/g;
const GRANT = /\bgrant\s+([^;]*?)\s+on\s+([^;]*?)\s+to\s+([^;]*)/g;
const BROWSER_ROLE = /\b(?:anon|authenticated|public)\b/;
const ANONYMOUS_ROLE = /\b(?:anon|public)\b/;

// Ce qu'un GRANT donne d'autre qu'une table ou une vue.
const OTHER_OBJECT =
  /^(?:all\s+)?(?:function|procedure|routine|sequence|schema|type|domain|language|database|foreign|large|parameter|tablespace)s?\b/;
// Un nom calculé (`%I`, ou une chaîne fermée pour y joindre une variable) dans la liste des rôles.
const COMPUTED_ROLE = /^(?:[a-z_][a-z0-9_$]*\s*,\s*)*[%']/;
// Entrée dans le schéma public, ou dans un schéma calculé.
const INTO_PUBLIC = /^set\s+schema\s+(?:public\b|[^a-z_\s])/;

/** `name` : sans son schéma s'il est public, avec lui sinon ; vide s'il est calculé. */
function readName(written) {
  const [, schema = "public", rest] = /^(?:([a-z_][a-z0-9_$]*)\.)?(.*)$/s.exec(written);
  const inPublic = schema === "public";
  if (!/^[a-z_][a-z0-9_$]*$/.test(rest)) return { inPublic, name: "" };
  return { inPublic, name: inPublic ? rest : `${schema}.${rest}` };
}

/** `{ security_invoker: true, … }` ; une option sans valeur vaut `true`, une valeur illisible `undefined`. */
function readOptions(text) {
  return Object.fromEntries(
    text.split(",").map((option) => {
      const [name, value = "true"] = option
        .split("=")
        .map((part) => part.replaceAll("'", "").trim());
      if (/^(?:true|on|yes|1)$/.test(value)) return [name, true];
      return [name, /^(?:false|off|no|0)$/.test(value) ? false : undefined];
    }),
  );
}

const closedOptions = (view, options) =>
  DEFINER_VIEWS.has(view)
    ? options.security_invoker === false && options.security_barrier === true
    : options.security_invoker === true;

/** `migrations` : paires nom de fichier et SQL, dans l'ordre. */
export function viewOpeningFailures(migrations) {
  const failures = [];
  const views = new Set();
  for (const [file, source] of migrations) {
    const sql = stripSql(source).toLowerCase();
    const recent = file > SINCE;
    const refuse = (reason) => recent && failures.push(`${file} ${reason}`);

    for (const [, materialized, written, options = ""] of sql.matchAll(CREATE_VIEW)) {
      const { inPublic, name } = readName(written);
      if (name) views.add(name);
      if (!inPublic) continue;
      if (!name || materialized || !closedOptions(name, readOptions(options))) {
        refuse(`creates the view ${name || "of a computed name"} without its security options`);
      }
    }
    for (const [, kind, written, change] of sql.matchAll(ALTER_VIEW)) {
      const { inPublic, name } = readName(written);
      const entersPublic = INTO_PUBLIC.test(change);
      const onView =
        kind === "view" || (name ? views.has(name) : entersPublic || /\bsecurity_/.test(change));
      if (!onView || (!inPublic && !entersPublic)) continue;
      const set = /^set\s*\(([^)]*)\)\s*'?\s*$/.exec(change);
      if (!name || !set || !closedOptions(name, readOptions(set[1]))) {
        refuse(
          `alters the view ${name || "of a computed name"} other than to its security options`,
        );
      }
    }
    for (const [, privileges, target, roles] of sql.matchAll(GRANT)) {
      const computedRole = COMPUTED_ROLE.test(roles);
      if (OTHER_OBJECT.test(target) || !(computedRole || BROWSER_ROLE.test(roles))) continue;
      if (
        /^all\s+tables\s+in\s+schema\b.*(?:\bpublic\b|[%'])/s.test(target) ||
        target === "tables"
      ) {
        refuse("grants every table and view of a schema to a browser role");
        continue;
      }
      for (const written of target.replace(/^table\s+/, "").split(",")) {
        const { inPublic, name } = readName(written.trim());
        if (inPublic && !name)
          refuse("grants a table or view of a computed name to a browser role");
        if (!inPublic || !views.has(name)) continue;
        if (computedRole) {
          refuse(`grants the view ${name} to a computed role`);
        } else if (!/^select(?:\s*\([^)]*\))?$/.test(privileges)) {
          refuse(`grants more than select on ${name} to a browser role`);
        } else if (ANONYMOUS_ROLE.test(roles) && !ANONYMOUS_VIEWS.has(name)) {
          refuse(`opens the view ${name} to anonymous visitors`);
        }
      }
    }
  }
  return failures;
}

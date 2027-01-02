import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { removeSandboxes, repo, runInvariants } from "./check-security-invariants-harness.mjs";

// Chaque test lance le script d'invariants sur un dépôt factice (un processus Node, 2,5 à 5,5 s à vide) : sous
// charge, le délai par défaut de 5 s est trop juste. 20 s pour tout le fichier.
vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });

// Le ménage des dépôts factices a pris 24 s pour 69 dépôts sur une machine chargée : délai propre au hook.
afterAll(removeSandboxes, 120_000);

const accessFunction = (condition) => `
create or replace function app_private.has_active_analysis_access(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path to ''
as $function$
  select app_private.launch_offer_active()${condition};
$function$;
`;

describe("invariants de sécurité : offre de lancement", () => {
  it("passe sur les migrations du dépôt", () => {
    const result = runInvariants();
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("refuse une fonction d'accès, postérieure à l'email confirmé, qui ignore l'éligibilité", () => {
    const result = runInvariants({
      "99990101000000_bad_access.sql": accessFunction(""),
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "99990101000000_bad_access.sql redefines has_active_analysis_access without launch_offer_account_eligible",
    );
  });

  it("accepte la même fonction quand elle appelle launch_offer_account_eligible(", () => {
    const result = runInvariants({
      "99990101000000_good_access.sql": accessFunction(
        "\n  and app_private.launch_offer_account_eligible(p_user_id)",
      ),
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });
});

const invokerCaller = `
create or replace function app_private.zz_invoker_helper(p numeric)
returns numeric
language sql
immutable
set search_path = ''
as $function$
  select p;
$function$;

create or replace function public.zz_invoker_caller(p numeric)
returns numeric
language sql
stable
set search_path = ''
as $function$
  select app_private.zz_invoker_helper(p);
$function$;

grant execute on function public.zz_invoker_caller(numeric) to service_role;
`;

describe("invariants de sécurité : fonctions appelées par une fonction non definer", () => {
  it("refuse une fonction app_private appelée par service_role sans droit d'exécution", () => {
    const result = runInvariants({ "99990101000000_invoker.sql": invokerCaller });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "public.zz_invoker_caller(numeric) -> app_private.zz_invoker_helper(numeric): the callee is not granted to service_role",
    );
  });

  it("accepte la même fonction une fois accordée à service_role", () => {
    const result = runInvariants({
      "99990101000000_invoker.sql": `${invokerCaller}
grant execute on function app_private.zz_invoker_helper(numeric) to service_role;
`,
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("échoue sans la migration qui accorde starting_price_band à service_role", () => {
    const result = runInvariants({}, ["20261031100600_grant_starting_price_band.sql"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("-> app_private.starting_price_band(numeric): the callee");
  });

  const overload = `
create or replace function app_private.zz_invoker_helper(p text)
returns text
language sql
immutable
set search_path = ''
as $function$
  select p;
$function$;
`;

  it("voit une surcharge non accordée quand l'autre l'est (clé par signature)", () => {
    const result = runInvariants({
      "99990101000000_invoker.sql": `${invokerCaller}${overload}
grant execute on function app_private.zz_invoker_helper(numeric) to service_role;
`,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "public.zz_invoker_caller(numeric) -> app_private.zz_invoker_helper(text): the callee is not granted to service_role",
    );
    expect(result.stderr).not.toContain("zz_invoker_helper(numeric): the callee");
  });

  it("accepte les deux surcharges une fois chacune accordée, quelle que soit l'écriture des types", () => {
    const result = runInvariants({
      "99990101000000_invoker.sql": `${invokerCaller}${overload}
grant execute on function app_private.zz_invoker_helper(p numeric) to service_role;
grant execute on function app_private.zz_invoker_helper(text) to service_role;
`,
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("normalise les alias de types (int, double precision, varchar(n), tableaux, OUT)", () => {
    const sql = `
create or replace function app_private.zz_alias_helper(a int, b float8, c varchar(10), d timestamptz[], out e text)
returns record
language sql
set search_path = ''
as $function$ select 1, 'x'; $function$;

create or replace function public.zz_alias_caller()
returns integer
language sql
set search_path = ''
as $function$ select 1 from app_private.zz_alias_helper(1, 1, 'x', null); $function$;

grant execute on function public.zz_alias_caller() to service_role;
`;
    const refused = runInvariants({ "99990101000000_alias.sql": sql });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(
      "app_private.zz_alias_helper(integer,double precision,character varying,timestamp with time zone[])",
    );
    const granted = runInvariants({
      "99990101000000_alias.sql": `${sql}
grant execute on function app_private.zz_alias_helper(integer, double precision, character varying(10), timestamp with time zone[]) to service_role;
`,
    });
    expect(granted.stderr).toBe("");
    expect(granted.status).toBe(0);
  });
});

describe("invariants de sécurité : colonnes brutes de auction_sales fermées à authenticated", () => {
  it("refuse que la migration d'application disparaisse (les colonnes resteraient lisibles)", () => {
    const result = runInvariants({}, ["20261110120000_hide_catalogue_raw_columns.sql"]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "20261110120000_hide_catalogue_raw_columns.sql must execute app_private.set_catalogue_raw_columns_hidden(true)",
    );
  });

  it("refuse une migration ultérieure qui rend les colonnes à authenticated", () => {
    const result = runInvariants({
      "99990101000000_regrant.sql":
        "grant select (raw_payload, observations) on table public.auction_sales to authenticated;\n",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "99990101000000_regrant.sql grants raw_payload/observations/lawyer_contact back to authenticated",
    );
  });

  it("refuse une migration ultérieure qui remet la vue du catalogue en security_invoker", () => {
    const result = runInvariants({
      "99990101000000_invoker_view.sql":
        "do $$ begin execute 'create or replace view public.v_auction_sales_app with (security_invoker = true) as select 1'; end $$;\n",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "99990101000000_invoker_view.sql redefines v_auction_sales_app as an invoker view",
    );
  });

  it("n'écarte pas la vue de recherche, qui reste une vue invoker", () => {
    const result = runInvariants({
      "99990101000000_search_view.sql":
        "create or replace view public.v_auction_sales_app_search with (security_invoker = true) as select 1;\n",
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("refuse une révocation sans vue definer gardée par la politique de lecture", () => {
    const result = runInvariants({
      "99990101000000_revoke.sql":
        "revoke select (raw_payload) on table public.auction_sales from authenticated;\n",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "99990101000000_revoke.sql revokes raw_payload/observations/lawyer_contact from authenticated without making v_auction_sales_app a definer view guarded by the read policy predicate",
    );
  });
});

describe("invariants de sécurité : indépendance de la règle des pépites", () => {
  const reasons = (extra) => ({
    "src/lib/pepite-reasons.ts": `${extra}\nexport const placeholder = 1;\n`,
  });

  it("passe sur les sources du dépôt", () => {
    const run = runInvariants();
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  });

  it("refuse un module atteint dont un dossier du chemin évoque les avocats", () => {
    const run = runInvariants({}, [], {
      ...reasons('import "@/lib/lawyers/rank";'),
      "src/lib/lawyers/rank.ts": "export const rank = 1;\n",
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("src/lib/lawyers/rank.ts");
  });

  it.each(["sponsored-boost", "featured-sales", "placement-order"])(
    "refuse un module atteint nommé %s",
    (name) => {
      const run = runInvariants({}, [], {
        ...reasons(`import "./${name}";`),
        [`src/lib/${name}.ts`]: "export const value = 1;\n",
      });
      expect(run.status).toBe(1);
      expect(run.stderr).toContain(`src/lib/${name}.ts`);
    },
  );

  it("refuse que la règle atteigne le contrôle d'indépendance de l'administration", () => {
    const run = runInvariants({}, [], reasons('import "@/lib/admin-pepites";'));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("src/lib/admin-pepites.ts");
  });

  it("refuse la lecture de investment_score dans un module de calcul atteint, pas seulement dans l'entrée", () => {
    const run = runInvariants({}, [], {
      ...reasons('import "./pepite-extra";'),
      "src/lib/pepite-extra.ts": 'export const column = "investment_score";\n',
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("src/lib/pepite-extra.ts");
    expect(run.stderr).toContain("investment_score");
  });

  it("refuse la lecture d'une colonne d'avocat dans un module de calcul atteint", () => {
    const run = runInvariants({}, [], {
      ...reasons('import "./pepite-extra";'),
      "src/lib/pepite-extra.ts": 'export const column = "lawyer_name";\n',
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("src/lib/pepite-extra.ts");
  });

  it("ignore un commentaire qui cite investment_score", () => {
    const run = runInvariants({}, [], {
      ...reasons('import "./pepite-extra";'),
      "src/lib/pepite-extra.ts": "// jamais investment_score\nexport const value = 1;\n",
    });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  });

  it("n'examine pas le texte d'un module atteint hors du calcul (types générés, par exemple)", () => {
    const run = runInvariants({}, [], {
      ...reasons('import "./generated-types";'),
      "src/lib/generated-types.ts": "export type Row = { investment_score: number };\n",
    });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  });

  it("échoue sur un import « @/ » qui ne se résout pas", () => {
    const run = runInvariants({}, [], reasons('import "@/lib/module-introuvable";'));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("@/lib/module-introuvable");
    expect(run.stderr).toContain("cannot be resolved");
  });

  it("échoue sur un import relatif qui ne se résout pas", () => {
    const run = runInvariants({}, [], reasons('import "./module-introuvable";'));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("./module-introuvable");
  });
});

describe("invariants de sécurité : aucun montant de pépite sans le droit", () => {
  const routePath = "src/app/api/sales/[id]/pepite/route.ts";
  const route = readFileSync(join(repo, routePath), "utf8");
  const mutate = (apply) => {
    const mutated = apply(route);
    // Une mutation qui ne change rien ne prouverait rien.
    expect(mutated).not.toBe(route);
    return runInvariants({}, [], { [routePath]: mutated });
  };

  it("passe sur les sources du dépôt", () => {
    const run = runInvariants();
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  });

  it("M1 : refuse une clé de droit changée", () => {
    const run = mutate((text) => text.replace('"property.bidCeiling"', '"property.valueEstimate"'));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("property.bidCeiling");
  });

  it("M2 : refuse un contrôle de droit sans await (la promesse ne serait pas attendue)", () => {
    const run = mutate((text) =>
      text.replace("await assertFeatureEntitlementVia(", "assertFeatureEntitlementVia("),
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("await assertFeatureEntitlementVia");
  });

  it("M3 : refuse un contrôle de droit qui ne porte plus la vente ({ saleId })", () => {
    const run = mutate((text) => text.replace("{ saleId },", "{},"));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("{ saleId }");
  });

  it("M4 : refuse un détail servi avec l'en-tête public", () => {
    const run = mutate((text) =>
      text.replace("{ headers: PRIVATE_HEADERS }", "{ headers: PUBLIC_HEADERS }"),
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("PRIVATE_HEADERS only");
  });

  it("M4 bis : refuse un en-tête privé qui n'interdit plus le cache partagé", () => {
    const run = mutate((text) => text.replace('"private, no-store"', '"public, max-age=60"'));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("private, no-store");
  });

  it("M5 : refuse un contrôle de droit sorti du bloc detailRequested", () => {
    const run = mutate((text) =>
      text
        .replace(/await assertFeatureEntitlementVia\([\s\S]*?\{ saleId \},?\s*\);/, "")
        .replace(
          "const saleId = saleIdSchema",
          'await assertFeatureEntitlementVia(auth, "property.bidCeiling", "x", { saleId });\n    const saleId = saleIdSchema',
        ),
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("inside its first detailRequested block");
  });

  it("refuse une route qui monte le détail hors d'un bloc detailRequested", () => {
    const run = mutate((text) =>
      text.replace(
        "if (detailRequested) {\n      // Le détail ne part que d'ici",
        "{\n      // Le détail ne part que d'ici",
      ),
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("outside a detailRequested block");
  });

  it("refuse une route qui lit la ligne privée avant de vérifier le droit", () => {
    const run = mutate((text) =>
      text.replace(
        "if (detailRequested) {",
        "await readStoredPepite(saleId);\n    if (detailRequested) {",
      ),
    );
    expect(run.status).toBe(1);
  });

  it("liste blanche : refuse un autre fichier de src/ qui nomme la table privée", () => {
    const run = runInvariants({}, [], {
      "src/lib/zz-offender.ts": 'export const table = "auction_sale_pepites";\n',
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("src/lib/zz-offender.ts names the private table");
  });

  it("liste blanche : accepte un commentaire, et les tests", () => {
    const run = runInvariants({}, [], {
      "src/lib/zz-comment.ts":
        "// la table auction_sale_pepites est privée\nexport const value = 1;\n",
      "src/lib/zz-offender.test.ts": 'export const table = "auction_sale_pepites";\n',
    });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  });

  it("cartes de référence privées : refuse un autre fichier de src/ qui nomme la table des loyers", () => {
    for (const table of ["anil_rents", "commune_housing_tension"]) {
      const run = runInvariants({}, [], {
        "src/lib/zz-rents.ts": `export const table = "${table}";\n`,
      });
      expect(run.status).toBe(1);
      expect(run.stderr).toContain("src/lib/zz-rents.ts names a private reference table");
    }
  });

  it("cartes de référence privées : accepte un commentaire et les tests", () => {
    const run = runInvariants({}, [], {
      "src/lib/zz-comment.ts": "// la table anil_rents est privée\nexport const value = 1;\n",
      "src/lib/zz-rents.test.ts": 'export const table = "anil_rents";\n',
    });
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
  });

  it("refuse que la liste publique lise la table privée ou son détail", () => {
    const run = runInvariants({}, [], {
      "src/lib/pepite-sale-ids.ts":
        'export const read = () => supabaseAdmin.from("auction_sale_pepites").select("details");\n',
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("src/lib/pepite-sale-ids.ts reads the private pepite table");
  });

  it("refuse qu'un module du navigateur importe la règle ou un module serveur", () => {
    const run = runInvariants({}, [], {
      "src/components/sale-detail/PepiteBlock.tsx":
        'import { PEPITE_CRITERIA } from "@/lib/pepite-policy";\nexport const PepiteBlock = () => null;\n',
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("PepiteBlock.tsx imports the pepite rule or a server module");
  });
});

const migration = (name) => readFileSync(join(repo, "supabase/migrations", name), "utf8");

describe("invariants de sécurité : risque d'inondation", () => {
  it("refuse un module qui importe le magasin de la table d'inondation hors liste blanche", () => {
    const result = runInvariants({}, [], {
      "src/lib/rogue-flood-reader.ts":
        'import { readStoredFloodRisks } from "@/lib/flood-risk-store.server";\nexport const rows = readStoredFloodRisks;\n',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "src/lib/rogue-flood-reader.ts imports the flood risk store: only the flood batch, the commune sync and the pepite batch may",
    );
  });

  it("refuse un module qui nomme la table privée d'inondation", () => {
    const result = runInvariants({}, [], {
      "src/lib/rogue-flood-table.ts": 'export const table = "auction_sale_flood_risk";\n',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "src/lib/rogue-flood-table.ts names the private table auction_sale_flood_risk",
    );
  });

  it("refuse un module qui nomme la table ou la vue des références lues dans les pièces", () => {
    const refusal = "names the private document parcels table or view";
    for (const name of ["auction_sale_document_parcels", "auction_sale_document_parcel_refs"]) {
      const result = runInvariants({}, [], {
        "src/lib/rogue-parcels.ts": `export const table = "${name}";\n`,
      });
      expect(result.status, name).toBe(1);
      expect(result.stderr).toContain(`src/lib/rogue-parcels.ts ${refusal}`);
    }
    const pipeline = "services/data-pipeline/src/rogue_parcels.py";
    const result = runInvariants(
      {},
      [],
      {},
      { [pipeline]: 'TABLE = "auction_sale_document_parcels"\n' },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${pipeline} ${refusal}`);
  });

  it("refuse que le magasin du dossier du terrain lise la table au lieu de la vue", () => {
    const store = "src/lib/land-report-store.server.ts";
    const source = readFileSync(join(repo, store), "utf8");
    const view = '"auction_sale_document_parcel_refs"';
    expect(source).toContain(view);
    const result = runInvariants({}, [], {
      [store]: source.replace(view, '"auction_sale_document_parcels"'),
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${store} names the private document parcels table or view`);
  });

  it("refuse un droit du navigateur sur la table ou la vue des références lues dans les pièces", () => {
    for (const name of ["auction_sale_document_parcels", "auction_sale_document_parcel_refs"]) {
      const file = "99990101000000_open_parcels.sql";
      const result = runInvariants({
        [file]: `GRANT SELECT ON public.${name} TO authenticated;\n`,
      });
      expect(result.status, name).toBe(1);
      expect(result.stderr).toContain(
        `${file} grants a right on the document parcels to anon, authenticated or public`,
      );
    }
  });

  it.each(["auction_sale_document_findings", "auction_sale_current_document_findings"])(
    "refuse un module qui nomme %s, et un droit du navigateur sur elle",
    (table) => {
      const refusal = "names the private document findings table or view";
      const application = "src/lib/rogue-findings.ts";
      const pipeline = "services/data-pipeline/src/rogue_findings.py";
      const grant = "99990101000000_open_findings.sql";
      const result = runInvariants(
        { [grant]: `GRANT SELECT ON public.${table} TO authenticated;\n` },
        [],
        { [application]: `export const table = "${table}";\n` },
        { [pipeline]: `TABLE = "${table}"\n` },
      );
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`${application} ${refusal}`);
      expect(result.stderr).toContain(`${pipeline} ${refusal}`);
      expect(result.stderr).toContain(
        `${grant} grants a right on the document findings to anon, authenticated or public`,
      );
    },
  );

  it("refuse qu'un lecteur des constats lise la table au lieu de la vue", () => {
    const readers = [
      "src/lib/document-findings.server.ts",
      "services/data-pipeline/src/sale_risk_readings.py",
    ];
    const result = runInvariants(
      {},
      [],
      { [readers[0]]: 'export const table = "auction_sale_document_findings";\n' },
      { [readers[1]]: 'TABLE = "auction_sale_document_findings"\n' },
    );
    expect(result.status).toBe(1);
    for (const reader of readers)
      expect(result.stderr).toContain(
        `${reader} names the private document findings table or view`,
      );
  });

  it("refuse la migration de la table d'inondation sans row level security", () => {
    const file = "20261106100200_sale_flood_risk.sql";
    const bad = migration(file).replace(
      /alter table public\.auction_sale_flood_risk enable row level security;/i,
      "",
    );
    expect(bad).not.toBe(migration(file));
    const result = runInvariants({ [file]: bad }, [file]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `${file} does not enable row level security on public.auction_sale_flood_risk`,
    );
  });

  it("refuse un droit donné à anon ou authenticated sur la table d'inondation", () => {
    const file = "20261106100200_sale_flood_risk.sql";
    for (const role of ["anon", "authenticated"]) {
      const bad = `${migration(file)}\ngrant select on table public.auction_sale_flood_risk to ${role};\n`;
      const result = runInvariants({ [file]: bad }, [file]);
      expect(result.status, role).toBe(1);
      expect(result.stderr).toContain(
        `${file} grants a right on the flood risk objects to anon, authenticated or public`,
      );
    }
  });

  it("refuse l'enveloppe publique des pépites exposées en SECURITY DEFINER", () => {
    const file = "20261106100400_pepite_flood_exposed_ids.sql";
    const original = migration(file);
    const bad = original.replace(
      /(create or replace function public\.list_public_pepite_flood_exposed_ids\(\)\nreturns setof uuid\nlanguage sql\nstable\n)/,
      "$1security definer\n",
    );
    expect(bad).not.toBe(original);
    const result = runInvariants({ [file]: bad }, [file]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "public.list_public_pepite_flood_exposed_ids must not be SECURITY DEFINER",
    );
  });

  it("refuse une fonction SECURITY DEFINER dans la migration du bail", () => {
    const file = "20261106100500_sale_flood_risk_lease.sql";
    const bad = migration(file).replace(/security invoker/, "security definer");
    const result = runInvariants({ [file]: bad }, [file]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${file} must not define SECURITY DEFINER functions`);
  });
});

describe("invariants de sécurité : marché local de la règle pepite-v1.2", () => {
  const file = "20261109130100_commune_market_trends.sql";

  it("passe sur les sources et la migration du dépôt", () => {
    const result = runInvariants();
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("refuse un module qui nomme l'agrégat privé hors du module de lecture de la règle", () => {
    const result = runInvariants({}, [], {
      "src/lib/rogue-market-reader.ts": 'export const table = "commune_market_trends";\n',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "src/lib/rogue-market-reader.ts names the private commune_market_trends aggregate",
    );
  });

  // Un cas par test (chacun lance le script une fois, sous son propre délai) : cinq lancements dans un même
  // test dépassaient le délai de 20 s sur un runner chargé.
  it.each([
    ["src/lib/pepite-badges.ts", "investment_score"],
    ["src/lib/pepite-copro.ts", "lawyer_name"],
    ["src/lib/pepite-energy.ts", "paid_placement_status"],
    ["src/lib/pepite-market.ts", "sponsored"],
    ["src/lib/pepite-context.server.ts", "referenced_lawyers"],
  ])(
    "refuse que les nouveaux modules de la règle lisent un avocat, un sponsoring ou investment_score : %s (%s)",
    (module, column) => {
      const result = runInvariants({}, [], {
        [module]: `export const column = "${column}";\n`,
      });
      expect(result.status, module).toBe(1);
      expect(result.stderr, module).toContain(module);
    },
  );

  it("refuse la migration de l'agrégat sans row level security", () => {
    const bad = migration(file).replace(
      /alter table app_private\.commune_market_trends enable row level security;/i,
      "",
    );
    expect(bad).not.toBe(migration(file));
    const result = runInvariants({ [file]: bad }, [file]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${file} does not enable row level security on the aggregate`);
  });

  it("refuse un droit donné à anon, authenticated ou public sur l'agrégat ou ses fonctions", () => {
    for (const role of ["anon", "authenticated", "public"]) {
      const bad = `${migration(file)}\ngrant select on table app_private.commune_market_trends to ${role};\n`;
      const result = runInvariants({ [file]: bad }, [file]);
      expect(result.status, role).toBe(1);
      expect(result.stderr).toContain(
        `${file} grants a right on the commune market trends objects to anon, authenticated or public`,
      );
    }
  });

  it("refuse un recalcul qui n'est pas SECURITY DEFINER à chemin de recherche vide", () => {
    const bad = migration(file).replace(
      /(create or replace function app_private\.refresh_commune_market_trends[\s\S]*?)security definer\n/,
      "$1",
    );
    expect(bad).not.toBe(migration(file));
    const result = runInvariants({ [file]: bad }, [file]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "app_private.refresh_commune_market_trends must be SECURITY DEFINER with an empty search_path",
    );
  });

  it("refuse la lecture publique en SECURITY DEFINER", () => {
    const bad = migration(file).replace(
      /(create or replace function public\.get_commune_market_trends[\s\S]*?)security invoker/,
      "$1security definer",
    );
    expect(bad).not.toBe(migration(file));
    const result = runInvariants({ [file]: bad }, [file]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "public.get_commune_market_trends must not be SECURITY DEFINER",
    );
  });
});

describe("invariants de sécurité : le rôle lovable_readonly reste supprimé", () => {
  const dropMigration = "20261117110000_drop_lovable_readonly_role.sql";
  const conditionalGrant = `
do $$
begin
  if exists (select 1 from pg_catalog.pg_roles where rolname = 'lovable_readonly') then
    execute 'grant select on public.auction_sales to lovable_readonly';
  end if;
end $$;
`;

  it("refuse une migration postérieure qui nomme le rôle, même sous condition d'existence", () => {
    const result = runInvariants({ "99990101000000_regrant.sql": conditionalGrant });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `99990101000000_regrant.sql names the role lovable_readonly, dropped by ${dropMigration}`,
    );
  });

  it("refuse le nom du rôle dans un simple commentaire d'une migration postérieure", () => {
    const result = runInvariants({
      "99990101000000_comment.sql": "-- comme pour LOVABLE_READONLY\nselect 1;",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("99990101000000_comment.sql names the role lovable_readonly");
  });

  it("ne reproche rien aux migrations antérieures ni à une migration postérieure qui ne le nomme pas", () => {
    const result = runInvariants({
      "20261117109999_before.sql": "-- droits de lovable_readonly\nselect 1;",
      "99990101000000_after.sql": "select 1;",
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("refuse le dépôt sans la migration de suppression", () => {
    const result = runInvariants({}, [dropMigration]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `${dropMigration} must exist and drop the role lovable_readonly`,
    );
  });

  it("refuse une migration de suppression dont le drop role n'est qu'en commentaire", () => {
    const result = runInvariants(
      {
        [dropMigration]:
          "-- drop role lovable_readonly;\n/* drop role lovable_readonly; */\nselect 1;",
      },
      [dropMigration],
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      `${dropMigration} must exist and drop the role lovable_readonly (outside comments)`,
    );
  });

  it.each([
    "supabase/repairs/99990101000000_regrant.sql",
    "supabase/maintenance/99990101000000_regrant.sql",
    "supabase/functions/demo/index.ts",
  ])("refuse le nom du rôle dans %s", (path) => {
    const result = runInvariants({}, [], {}, { [path]: "-- grant select to lovable_readonly\n" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${path} names the role lovable_readonly`);
  });
});

describe("invariants de sécurité : surfaces ajoutées après le 03/11/2026", () => {
  const source = (path) => readFileSync(join(repo, path), "utf8");
  const table = (name, extra = "") => `
create table if not exists public.${name} (
  id uuid primary key default gen_random_uuid()
);
${extra}
`;

  it("accepte une table récente en RLS, accessible au seul rôle de service", () => {
    const result = runInvariants({
      "99990101000000_ok_table.sql": table(
        "demo_private",
        "alter table public.demo_private enable row level security;\ngrant select on table public.demo_private to service_role;",
      ),
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("refuse une table récente sans row level security", () => {
    const result = runInvariants({ "99990101000000_no_rls.sql": table("demo_open") });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "99990101000000_no_rls.sql creates public.demo_open without enabling row level security",
    );
  });

  it.each(["anon", "authenticated", "public", "service_role, authenticated"])(
    "refuse un droit donné à %s sur une table récente",
    (role) => {
      const result = runInvariants({
        "99990101000000_client_grant.sql": table(
          "demo_grant",
          `alter table public.demo_grant enable row level security;\ngrant select on table public.demo_grant to ${role};`,
        ),
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("grants a right on public.demo_grant");
    },
  );

  it("refuse un droit donné plus tard, dans une autre migration", () => {
    const result = runInvariants({
      "99990101000000_late_table.sql": table(
        "demo_late",
        "alter table public.demo_late enable row level security;",
      ),
      "99990102000000_late_grant.sql": "grant select on public.demo_late to anon;",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "99990102000000_late_grant.sql grants a right on public.demo_late",
    );
  });

  it("ne reproche pas aux tables antérieures au 04/11/2026 leurs droits historiques", () => {
    const result = runInvariants({
      "20261103999999_old_table.sql": table(
        "demo_old",
        "grant select on public.demo_old to authenticated;",
      ),
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("refuse une route de cron sans authentification", () => {
    const result = runInvariants({}, [], {
      "src/app/api/cron/rogue/route.ts":
        "export async function GET() {\n  return Response.json({ ok: true });\n}\n",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "src/app/api/cron/rogue/route.ts does not authenticate: call runMonitoredCron( or cronRequestAuthorized(",
    );
  });

  it("accepte une route de cron qui appelle cronRequestAuthorized(", () => {
    const result = runInvariants({}, [], {
      "src/app/api/cron/guarded/route.ts":
        "export async function GET(request: Request) {\n  if (!cronRequestAuthorized(request)) return new Response(null, { status: 401 });\n  return Response.json({ ok: true });\n}\n",
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("refuse admin-signups sans assertAdminAuth en tête de la lecture", () => {
    const original = source("src/lib/admin-signups.ts");
    const bad = original.replace(
      /(export async function listAdminSignups[\s\S]*?\{\n)\s*(?:const auth = )?await assertAdminAuth\(authToken\);/,
      "$1",
    );
    expect(bad).not.toBe(original);
    const result = runInvariants({}, [], { "src/lib/admin-signups.ts": bad });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("listAdminSignups does not call assertAdminAuth");
  });

  it("refuse admin-signups qui lit des données avant assertAdminAuth", () => {
    const original = source("src/lib/admin-signups.ts");
    const bad = original.replace(
      /(export async function extendAdminSignupTrials[\s\S]*?\{\n)(\s*const auth = await assertAdminAuth)/,
      '$1  await supabaseAdmin.from("user_subscriptions").select("user_id");\n$2',
    );
    expect(bad).not.toBe(original);
    const result = runInvariants({}, [], { "src/lib/admin-signups.ts": bad });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("extendAdminSignupTrials reads data before assertAdminAuth");
  });

  it("refuse une fin d'essai qui lit les métadonnées du compte", () => {
    const result = runInvariants({
      "99990101000000_trial_metadata.sql": `
create or replace function app_private.signup_trial_ends_at(p_user_id uuid)
returns timestamptz
language sql
stable
security definer
set search_path to ''
as $function$
  select (u.raw_user_meta_data ->> 'trial_ends_at')::timestamptz from auth.users u where u.id = p_user_id;
$function$;
`,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("signup_trial_ends_at reads user metadata");
  });
});

describe("invariants de sécurité : journal et noyau de publication de l'agent d'information", () => {
  it("refuse une écriture accordée au rôle de service sur le journal", () => {
    const result = runInvariants({
      "99990101000000_publication_journal_insert.sql":
        "grant insert, update on table public.information_agent_fact_publications to service_role;",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "grants more than SELECT to service_role on public.information_agent_fact_publications",
    );
  });

  it("refuse une politique qui ouvrirait le journal", () => {
    const result = runInvariants({
      "99990101000000_publication_journal_policy.sql":
        "create policy journal_read on public.information_agent_fact_publications for select to authenticated using (true);",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "opens public.information_agent_fact_publications with a policy",
    );
  });

  it("refuse un noyau de publication exécutable par un rôle de l'API", () => {
    const result = runInvariants({
      "99990101000000_publication_core_grant.sql":
        "grant execute on function app_private.apply_information_agent_fact(uuid, text, uuid, text) to service_role;",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "grants app_private.apply_information_agent_fact to an API role",
    );
  });
});

describe("invariants de sécurité : un seul chemin de publication automatique (étape 6)", () => {
  const coreCall = (call) => `
create or replace function app_private.publish_automatically(p_fact_id uuid, p_kind text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  ${call}
end;
$$;`;

  it.each([
    [
      "'auto'",
      "return app_private.apply_information_agent_fact(p_fact_id, 'auto', null, 'v1');",
      "with actor 'auto'",
    ],
    [
      "une variable",
      "return app_private.apply_information_agent_fact(p_fact_id, p_kind, null, 'v1');",
      "with actor p_kind",
    ],
    [
      "un identifiant entre guillemets",
      `return app_private."apply_information_agent_fact"(p_fact_id, 'auto', null, 'v1');`,
      "with actor 'auto'",
    ],
    [
      "un appel non qualifié (search_path)",
      "return apply_information_agent_fact(p_fact_id, 'auto', null, 'v1');",
      "with actor 'auto'",
    ],
    [
      "'admin' caché dans un argument imbriqué",
      "return app_private.apply_information_agent_fact(coalesce(p_fact_id, 'admin'), p_kind, null, 'v1');",
      "with actor p_kind",
    ],
  ])("refuse un appel du noyau avec %s", (_label, call, message) => {
    const result = runInvariants({ "99990101000000_auto_publish.sql": coreCall(call) });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`calls app_private.apply_information_agent_fact ${message}`);
  });

  it("refuse le nom du noyau, même partiel, dans du SQL dynamique", () => {
    const result = runInvariants({
      "99990101000000_auto_publish_dynamic.sql": coreCall(
        "execute format('select app_private.%I($1, %L, null, %L)', 'apply_information_agent_' || 'fact', 'auto', 'v1') using p_fact_id;",
      ),
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("in dynamic SQL (execute)");
  });

  it.each([
    [
      "le retrait du verrou du mode automatique hors de la migration de l'étape 6",
      "alter table public.information_agent_auto_publication_settings drop constraint information_agent_auto_publication_settings_auto_locked;",
      "drops or renames information_agent_auto_publication_settings_auto_locked: the locks of step 3 are lifted by 20261211100000_information_agent_auto_publication_live.sql only",
    ],
    [
      "le retrait entre guillemets",
      'alter table public.information_agent_auto_publication_settings drop constraint "information_agent_auto_publication_settings_auto_locked";',
      "drops or renames information_agent_auto_publication_settings_auto_locked: the locks of step 3 are lifted by 20261211100000_information_agent_auto_publication_live.sql only",
    ],
    [
      "le renommage puis le retrait",
      "alter table public.information_agent_auto_publication_settings rename constraint information_agent_auto_publication_settings_auto_locked to tmp_lock; alter table public.information_agent_auto_publication_settings drop constraint tmp_lock;",
      "drops or renames information_agent_auto_publication_settings_auto_locked: the locks of step 3 are lifted by 20261211100000_information_agent_auto_publication_live.sql only",
    ],
    [
      "le retrait du verrou des publications hors de la migration de l'étape 6",
      "alter table public.information_agent_fact_publications drop constraint if exists information_agent_fact_publications_auto_locked;",
      "drops or renames information_agent_fact_publications_auto_locked: the locks of step 3 are lifted by 20261211100000_information_agent_auto_publication_live.sql only",
    ],
    [
      "le retrait de la forme des publications automatiques",
      "alter table public.information_agent_fact_publications drop constraint if exists information_agent_fact_publications_auto_shape;",
      "drops the automatic publication lock information_agent_fact_publications_auto_shape",
    ],
    [
      "la suppression de la table du réglage",
      "drop table if exists public.information_agent_auto_publication_settings cascade;",
      "drops or renames public.information_agent_auto_publication_settings",
    ],
    [
      "le mode automatique écrit par une migration",
      "update public.information_agent_auto_publication_settings set mode = 'auto' where singleton;",
      "writes public.information_agent_auto_publication_settings outside set_information_agent_auto_publication_mode",
    ],
    [
      "le mode composé (concat) écrit par une migration",
      "update public.information_agent_auto_publication_settings set mode = concat('au', 'to') where singleton;",
      "writes public.information_agent_auto_publication_settings outside set_information_agent_auto_publication_mode",
    ],
    [
      "une seconde ligne du réglage insérée par une migration",
      "insert into public.information_agent_auto_publication_settings (singleton, mode) values (true, 'off') on conflict (singleton) do update set mode = excluded.mode;",
      "writes public.information_agent_auto_publication_settings outside set_information_agent_auto_publication_mode",
    ],
    [
      "le réglage fusionné par une migration",
      "merge into public.information_agent_auto_publication_settings settings using (select true as singleton) source on settings.singleton = source.singleton when matched then update set mode = 'simulation';",
      "writes public.information_agent_auto_publication_settings outside set_information_agent_auto_publication_mode",
    ],
    [
      "le défaut de la colonne du mode changé",
      "alter table public.information_agent_auto_publication_settings alter column mode set default 'auto';",
      "writes public.information_agent_auto_publication_settings outside set_information_agent_auto_publication_mode",
    ],
    [
      "le réglage écrit par une autre fonction",
      "create or replace function app_private.switch_mode() returns void language plpgsql security definer set search_path = '' as $$ begin update public.information_agent_auto_publication_settings set mode = 'simulation' where singleton; end; $$;",
      "writes public.information_agent_auto_publication_settings outside set_information_agent_auto_publication_mode",
    ],
    [
      "le réglage écrit par du SQL dynamique",
      "do $$ begin execute 'update public.' || 'information_agent_auto_publication_settings set mode = ' || quote_literal('au' || 'to'); end; $$;",
      "writes public.information_agent_auto_publication_settings outside set_information_agent_auto_publication_mode",
    ],
    [
      "une seconde source de lignes du journal des publications",
      "create or replace function app_private.forge_publication(p_fact uuid) returns void language plpgsql security definer set search_path = '' as $$ begin insert into public.information_agent_fact_publications (fact_id, actor_kind, policy_version) values (p_fact, 'auto', 'auto_publication_v2'); end; $$;",
      "writes public.information_agent_fact_publications outside app_private.apply_information_agent_fact (app_private.forge_publication)",
    ],
    [
      "une ligne du journal des publications insérée par une migration",
      "insert into public.information_agent_fact_publications (fact_id, actor_kind, policy_version) select id, 'auto', 'auto_publication_v2' from public.information_agent_fact_candidates;",
      "writes public.information_agent_fact_publications outside app_private.apply_information_agent_fact (migration body)",
    ],
    [
      "un auteur de publication réécrit après coup (m14)",
      "update public.information_agent_fact_publications set actor_kind = 'admin', policy_version = null where actor_kind = 'auto';",
      "rewrites public.information_agent_fact_publications beyond sale_id",
    ],
    [
      "le fait d'une publication réécrit, avec un alias",
      "update public.information_agent_fact_publications publication set sale_id = publication.sale_id, fact_id = gen_random_uuid();",
      "rewrites public.information_agent_fact_publications beyond sale_id",
    ],
    [
      "la garde du journal des publications retirée",
      "drop trigger information_agent_fact_publications_guard on public.information_agent_fact_publications;",
      "removes or disables the guard of public.information_agent_fact_publications",
    ],
    [
      "la garde du journal des publications désactivée",
      "alter table public.information_agent_fact_publications disable trigger all;",
      "removes or disables the guard of public.information_agent_fact_publications",
    ],
    [
      "la garde du journal des publications vidée de son contrôle",
      "create or replace function app_private.information_agent_fact_publications_guard() returns trigger language plpgsql security definer set search_path = '' as $$ begin return coalesce(new, old); end; $$;",
      "public.information_agent_fact_publications must keep its guard",
    ],
    [
      "la RPC de publication donnée à un compte du navigateur",
      "grant execute on function public.publish_information_agent_fact_auto(uuid, text, text, text) to authenticated;",
      "grants public.publish_information_agent_fact_auto to a browser role",
    ],
    [
      "la RPC du journal des décisions donnée à un compte du navigateur",
      "grant execute on function public.record_information_agent_auto_publication_decision(uuid, text, text, text[], text) to authenticated;",
      "grants public.record_information_agent_auto_publication_decision to a browser role",
    ],
    [
      "la RPC des verdicts donnée à un visiteur",
      "grant execute on function public.record_information_agent_auto_publication_arbitration(uuid, numeric, text, boolean, text, numeric, text, text, text) to anon;",
      "grants public.record_information_agent_auto_publication_arbitration to a browser role",
    ],
    [
      "la liste des faits à juger donnée à un compte du navigateur",
      "grant execute on function public.list_information_agent_facts_to_arbitrate(text, integer) to public;",
      "grants public.list_information_agent_facts_to_arbitrate to a browser role",
    ],
    [
      "une fonction qui enveloppe la RPC de publication",
      "create or replace function public.publish_for_me(p_fact uuid) returns jsonb language sql security definer set search_path = '' as $$ select public.publish_information_agent_fact_auto(p_fact, 'surface_m2', 'auto_publication_v2') $$;",
      "names publish_information_agent_fact_auto",
    ],
    [
      "le renommage de la table qui porte un verrou",
      "alter table public.information_agent_fact_publications rename to information_agent_fact_publications_old;",
      "drops or renames public.information_agent_fact_publications",
    ],
  ])("refuse %s", (_label, sql, message) => {
    const result = runInvariants({ "99990101000000_unlock.sql": sql });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
  });

  it.each([
    "information_agent_auto_publication_decisions",
    "information_agent_auto_publication_settings",
    "information_agent_auto_publication_mode_changes",
    "information_agent_auto_publication_arbitrations",
  ])("refuse une écriture accordée au rôle de service sur %s", (table) => {
    const result = runInvariants({
      "99990101000000_grant_write.sql": `grant insert, delete on table public.${table} to service_role;`,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`grants more than SELECT to service_role on public.${table}`);
  });

  it("refuse un appel de la revue administrateur hors de son module", () => {
    const result = runInvariants({}, [], {
      "src/lib/sneaky-publish.ts":
        'export const rpc = "review_information_agent_fact_candidate";\n',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "src/lib/sneaky-publish.ts calls review_information_agent_fact_candidate",
    );
  });

  it("refuse une RPC de publication qui lit le jeton d'un compte, ou publie avant de relire le mode", () => {
    const step6 = migration("20261211100000_information_agent_auto_publication_live.sql");
    const readsToken = step6.replace(
      "  v_evidence text;\nbegin\n",
      "  v_evidence text;\nbegin\n  if (select auth.uid()) is null then\n    return null;\n  end if;\n",
    );
    expect(readsToken).not.toBe(step6);
    const tokenResult = runInvariants({
      "99990101000000_publish_reads_token.sql": readsToken.slice(
        readsToken.indexOf("create or replace function public.publish_information_agent_fact_auto"),
      ),
    });
    expect(tokenResult.status).toBe(1);
    expect(tokenResult.stderr).toContain(
      "public.publish_information_agent_fact_auto must be SECURITY DEFINER with an empty search_path, read the mode under a shared lock",
    );
    const noGuard = step6.replace(
      "  if v_mode is distinct from 'auto' then\n    return pg_catalog.jsonb_build_object('status', 'inactive');\n  end if;\n",
      "",
    );
    expect(noGuard).not.toBe(step6);
    const guardResult = runInvariants({
      "99990101000000_publish_without_mode.sql": noGuard.slice(
        noGuard.indexOf("create or replace function public.publish_information_agent_fact_auto"),
      ),
    });
    expect(guardResult.status).toBe(1);
    expect(guardResult.stderr).toContain("require 'auto' before any write and before the core");
  });

  // Une mutation par test : les cinq dans un seul dépassaient le délai de 20 s sur une machine de CI lente.
  describe("garde les conditions d'un fait d'une pièce jointe, lues avant le noyau et avant l'appel de Haiku", () => {
    const attachments = migration(
      "20261212100200_information_agent_attachment_auto_publication.sql",
    );
    const definitionOf = (sql, name) => {
      const start = sql.indexOf(`create or replace function ${name}(`);
      return sql.slice(start, sql.indexOf("\n$$;\n", start) + 5);
    };
    const source = definitionOf(
      attachments,
      "app_private.information_agent_auto_publication_source_blocks",
    );
    it.each([
      [
        "sans liste fermée des types de pièce",
        source.replace("v_extraction.document_kind is null\n          or not", "false and not"),
        "must keep the conditions of a fact of an attachment",
      ],
      [
        "sans lecture complète par l'IA",
        source.replaceAll("'{reading,model_pages}'", "'{reading,pages}'"),
        "must keep the conditions of a fact of an attachment",
      ],
      [
        "un fait des seules règles",
        source.replace("not like 'semantic%'", "not like '%'"),
        "must keep the conditions of a fact of an attachment",
      ],
      [
        "une publication qui ne lit pas la source du fait",
        definitionOf(attachments, "public.publish_information_agent_fact_auto").replace(
          "v_reasons := v_reasons || app_private.information_agent_auto_publication_source_blocks(v_fact.id);",
          "",
        ),
        "must read app_private.information_agent_auto_publication_source_blocks before the publication core",
      ],
      [
        "une liste des faits à juger qui ne l'exige pas",
        definitionOf(attachments, "public.list_information_agent_facts_to_arbitrate").replace(
          "and cardinality(app_private.information_agent_auto_publication_source_blocks(fact.id)) = 0",
          "",
        ),
        "must require app_private.information_agent_auto_publication_source_blocks to be empty",
      ],
    ])("%s", (_label, sql, message) => {
      expect(sql.length).toBeGreaterThan(90);
      expect(attachments.includes(sql)).toBe(false);
      const result = runInvariants({ "99990101000000_attachment_conditions.sql": sql });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(message);
    });
  });

  // Page exclue d'une pièce : une mutation par test (chaque lancement du script d'invariants prend 2,5 à 5,5 s ; les
  // sept dans un seul test dépassaient le délai de 20 s en CI).
  const excludedPageMigration = migration(
    "20261212100300_information_agent_other_value_admissible_pages.sql",
  );
  const excludedPageDefinition = (name) => {
    const start = excludedPageMigration.indexOf(`create or replace function ${name}(`);
    return excludedPageMigration.slice(start, excludedPageMigration.indexOf("\n$$;\n", start) + 5);
  };
  const excludedPageMessage =
    "information_agent_auto_publication_excluded_page must only exclude a numeric field read on a listed report";
  it.each([
    [
      "l'occupation exclue aussi",
      () =>
        excludedPageDefinition(
          "app_private.information_agent_auto_publication_excluded_page",
        ).replace("'starting_price_eur')", "'starting_price_eur', 'occupancy_status')"),
      excludedPageMessage,
    ],
    [
      "toute page refusée par le contrôle des annexes",
      () =>
        excludedPageDefinition(
          "app_private.information_agent_auto_publication_excluded_page",
        ).replace(
          "(p_reading -> 'pv_or_lease_pages') @> pg_catalog.jsonb_build_array(p_page)",
          "not app_private.information_agent_auto_publication_outside_annexes(p_reading, 1, '')",
        ),
      excludedPageMessage,
    ],
    [
      "sans lecture des annexes exigée",
      () =>
        excludedPageDefinition(
          "app_private.information_agent_auto_publication_excluded_page",
        ).replace("and p_reading ? 'first_annex_page'", ""),
      excludedPageMessage,
    ],
    [
      "un appel sans le champ du fait",
      () =>
        excludedPageDefinition(
          "app_private.information_agent_auto_publication_source_blocks",
        ).replace(
          "v_reading, item -> 'source_page', v_fact.fact_key",
          "v_reading, item -> 'source_page', 'surface_m2'",
        ),
      excludedPageMessage,
    ],
    [
      "une autre fonction qui l'appelle",
      () => `create or replace function app_private.other_929(p jsonb) returns boolean language sql as $$
  select app_private.information_agent_auto_publication_excluded_page(p, '1', 'surface_m2');
$$;`,
      excludedPageMessage,
    ],
    [
      "donnée au serveur",
      () =>
        "grant execute on function app_private.information_agent_auto_publication_excluded_page(jsonb, jsonb, text) to service_role;",
      excludedPageMessage,
    ],
    [
      "une page de l'échantillon de contrôle publiée",
      () =>
        excludedPageDefinition(
          "app_private.information_agent_auto_publication_source_blocks",
        ).replace("'source_page_in_control_sample'::text", "'other'::text"),
      "must refuse a source page of the control sample of the page filter",
    ],
  ])(
    "garde la page exclue d'une pièce et l'échantillon de contrôle : %s",
    (label, mutate, expected) => {
      const sql = mutate();
      expect(sql.length, label).toBeGreaterThan(90);
      expect(excludedPageMigration.includes(sql), label).toBe(false);
      const result = runInvariants({ "99990101000000_excluded_page.sql": sql });
      expect(result.status, label).toBe(1);
      expect(result.stderr, label).toContain(expected);
    },
  );

  it.each([
    ["l'exclusion de la lecture des pièces", "public.sales_excluded_from_document_reading"],
    ["l'opposition du destinataire", "public.information_agent_opposed_cases"],
    [
      "le type établi du destinataire",
      "public.information_agent_case_recipients",
      "must refuse a recipient without an established type",
    ],
    [
      "les conditions d'une visite",
      "app_private.information_agent_auto_publication_visit_blocks",
      "and read the conditions of a visit",
    ],
  ])("garde dans la source d'un fait %s", (_label, rule, message) => {
    const current = migration("20270105002900_information_agent_reply_publication_recipients.sql");
    const start = current.indexOf(
      "create or replace function app_private.information_agent_auto_publication_source_blocks(",
    );
    const sql = current
      .slice(start, current.indexOf("\n$$;\n", start) + 5)
      .replace(`${rule}(`, "public.other_rule(");
    expect(current.includes(sql)).toBe(false);
    const result = runInvariants({ "99990101000000_source_without_rule.sql": sql });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      message ?? "must refuse a fact of an attachment of a sale excluded",
    );
  });

  it.each([
    [
      "public.information_agent_case_recipients",
      "(p_case_ids uuid[]) returns table (case_id uuid, recipient_type text, announced boolean)",
    ],
    ["app_private.information_agent_contacted_sender", "(p_metadata jsonb) returns boolean"],
    [
      "app_private.information_agent_auto_publication_visit_blocks",
      "(p_fact_id uuid) returns text[]",
    ],
    ["app_private.information_agent_visit_outdated", "(p_fact_id uuid) returns boolean"],
  ])("refuse un autre corps de %s, quelle que soit sa forme", (rule, signature) => {
    for (const [create, quote] of [
      ["create or replace function", "$$"],
      ["create function", "$function$"],
    ]) {
      const result = runInvariants({
        "99990101000000_other_rule.sql": `${create} ${rule}${signature} language sql as ${quote} select null ${quote};`,
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(
        `99990101000000_other_rule.sql: the body of ${rule} is not the reviewed one`,
      );
    }
  });

  it("refuse une forme des publications automatiques ouverte à un autre genre de destinataire", () => {
    const name = "20270105002900_information_agent_reply_publication_recipients.sql";
    const original = migration(name);
    const changed = original.replace(
      "recipient_kind in ('source_lawyer', 'source_contact')",
      "recipient_kind in ('source_lawyer', 'source_contact', 'manual_professional')",
    );
    expect(changed).not.toBe(original);
    const result = runInvariants({ [name]: changed }, [name]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "drops the automatic publication lock information_agent_fact_publications_auto_shape",
    );
  });

  it("garde le repère du procès-verbal ou du bail, les motifs de relecture, les valeurs des règles et les listes fermées", () => {
    const attachments = migration(
      "20261212100200_information_agent_attachment_auto_publication.sql",
    );
    const definitionOf = (sql, name) => {
      const start = sql.indexOf(`create or replace function ${name}(`);
      return sql.slice(start, sql.indexOf("\n$$;\n", start) + 5);
    };
    const source = definitionOf(
      attachments,
      "app_private.information_agent_auto_publication_source_blocks",
    );
    const cases = [
      [
        "une source qui ne lit plus les annexes",
        source.replace("'source_page_in_pv_or_lease'::text", "'other'::text"),
        "must keep the conditions of a fact of an attachment",
      ],
      [
        "une page après le premier titre d'annexes admise",
        definitionOf(
          attachments,
          "app_private.information_agent_auto_publication_outside_annexes",
        ).replace("then (p_reading -> 'first_annex_page')::numeric > p_source_page", "then true"),
        "the annex check",
      ],
      [
        "sans motif de relecture du fait",
        source.replace("'statement_review_reason'::text", "'other'::text"),
        "must keep the conditions of a fact of an attachment",
      ],
      [
        "sans les valeurs des règles gardées hors des faits",
        source.replace(
          "v_extraction.extracted_facts || coalesce(v_extraction.metadata -> 'rule_signals', '[]'::jsonb)",
          "v_extraction.extracted_facts",
        ),
        "must keep the conditions of a fact of an attachment",
      ],
      [
        "un procès-verbal ajouté aux types de pièce publiables",
        definitionOf(
          attachments,
          "app_private.information_agent_auto_publication_closed_lists",
        ).replace(
          "'cahier_conditions_vente', 'conditions_vente'",
          "'cahier_conditions_vente', 'conditions_vente', 'pv_huissier'",
        ),
        "the closed lists (publishable kinds of document",
      ],
      [
        "la valeur jugée donnée au serveur",
        "grant execute on function app_private.information_agent_auto_publication_judged_value(text, jsonb) to service_role;",
        "the closed lists (publishable kinds of document",
      ],
    ];
    for (const [label, sql, message] of cases) {
      expect(sql.length, label).toBeGreaterThan(90);
      expect(attachments.includes(sql), label).toBe(false);
      const result = runInvariants({ "99990101000000_attachment_conditions.sql": sql });
      expect(result.status, label).toBe(1);
      expect(result.stderr, label).toContain(message);
    }
    // Un dépôt factice par cas de la boucle : 20 s ne suffisaient pas toujours sous charge.
  }, 60_000);

  it("refuse un module autre que le moteur qui appelle la RPC de publication automatique", () => {
    const result = runInvariants({}, [], {
      "src/lib/sneaky-auto.ts": 'export const rpc = "publish_information_agent_fact_auto";\n',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "src/lib/sneaky-auto.ts names public.publish_information_agent_fact_auto: only src/lib/information-agent/auto-publication-store.ts may",
    );
  });

  it("refuse un module qui nomme la décision automatique du registre", () => {
    const result = runInvariants({}, [], {
      "src/lib/sneaky-registry.ts":
        'export const rpc = "accept_information_agent_claim_automatically";\n',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "src/lib/sneaky-registry.ts names app_private.accept_information_agent_claim_automatically",
    );
  });

  it.each([
    ["un script", "scripts/publish-now.mjs", 'await rpc("publish_information_agent_fact_auto");\n'],
    [
      "une fonction Edge",
      "supabase/functions/publish-now/index.ts",
      'await rpc("accept_information_agent_claim_automatically");\n',
    ],
    [
      "un workflow",
      ".github/workflows/publish-now.yml",
      'jobs:\n  run:\n    steps:\n      - run: curl -X POST "$URL/rest/v1/rpc/publish_information_agent_fact_auto"\n',
    ],
  ])("refuse %s qui atteint le chemin de publication automatique", (_label, path, content) => {
    const result = runInvariants({}, [], {}, { [path]: content });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${path} names`);
    expect(result.stderr).toContain("reach the automatic publication path");
  });

  it("refuse un module qui nomme le noyau de publication", () => {
    const result = runInvariants({}, [], {
      "src/lib/sneaky-core.ts": 'export const core = "apply_information_agent_fact";\n',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "src/lib/sneaky-core.ts names app_private.apply_information_agent_fact",
    );
  });
});

describe("invariants de sécurité : achat d'une vente à l'unité", () => {
  it("refuse une lecture de sale_unlock_purchases accordée au compte", () => {
    const result = runInvariants({
      "99990101000000_open_purchases.sql":
        "grant select on table public.sale_unlock_purchases to authenticated;",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "99990101000000_open_purchases.sql grants a right on public.sale_unlock_purchases to a browser role",
    );
  });

  it("refuse grant_purchased_sale_unlock accordé au compte", () => {
    const result = runInvariants({
      "99990101000000_open_grant.sql":
        "grant execute on function public.grant_purchased_sale_unlock(uuid, uuid, uuid, text, text, integer, text, text, timestamptz) to authenticated;",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "public.grant_purchased_sale_unlock is granted to a browser role (service_role only)",
    );
  });

  it("refuse une redéfinition de grant_purchased_sale_unlock qui n'est plus SECURITY DEFINER", () => {
    const result = runInvariants({
      "99990101000000_invoker_grant.sql": `
create or replace function public.grant_purchased_sale_unlock(p_purchase_id uuid)
returns boolean
language sql
security invoker
set search_path = ''
as $$
  select true;
$$;
`,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "public.grant_purchased_sale_unlock is not a SECURITY DEFINER function with an empty search_path",
    );
  });

  it("refuse redeem_sale_unlock_credit ouvert à anon", () => {
    const result = runInvariants({
      "99990101000000_anon_redeem.sql":
        "grant execute on function public.redeem_sale_unlock_credit(uuid) to anon;",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "public.redeem_sale_unlock_credit is granted to public or anon",
    );
  });
});

describe("invariants de sécurité : origine « lecture automatique des pièces » (lot V3b-2)", () => {
  const name = "20261210100000_public_sale_document_fact_sources.sql";
  const original = readFileSync(join(repo, "supabase/migrations", name), "utf8");
  const mutated = (from, to) => {
    expect(original).toContain(from);
    return runInvariants({ [name]: original.replace(from, to) }, [name]);
  };
  const readerFilter = "and trace.value ->> 'reader' = 'document_vision'";
  const digest = "pg_catalog.sha256(pg_catalog.convert_to(trace.value ->> 'document_url', 'UTF8'))";
  const accessGate =
    "and ((select public.has_analysis_access()) or app_private.current_user_unlocked_sale(s.id))";

  it.each([
    [
      "une lecture de la citation",
      readerFilter,
      `${readerFilter} and trace.value ->> 'evidence' is not null`,
      "get_public_sale_document_fact_sources reads evidence from a trace, outside the allow-list",
    ],
    [
      "la trace entière en texte",
      readerFilter,
      `${readerFilter} and trace.value::text <> ''`,
      "from a trace, outside the allow-list",
    ],
    [
      "une clé de la trace par indice",
      readerFilter,
      `${readerFilter} and trace.value['evidence'] is null`,
      "from a trace, outside the allow-list",
    ],
    [
      "les traces des autres lecteurs",
      readerFilter,
      "",
      "get_public_sale_document_fact_sources reads traces of other readers",
    ],
    [
      "l'adresse de la pièce en clair",
      digest,
      "pg_catalog.convert_to(trace.value ->> 'document_url', 'UTF8')",
      "get_public_sale_document_fact_sources must only return a digest of the piece address",
    ],
    [
      "l'empreinte servie à tout appelant",
      accessGate,
      "",
      "get_public_sale_document_fact_sources must only return a digest of the piece address",
    ],
    [
      "la suppression de security definer",
      "stable\nsecurity definer\nset search_path = ''\nas $function$\n  select\n    trace.key",
      "stable\nset search_path = ''\nas $function$\n  select\n    trace.key",
      "get_public_sale_document_fact_sources is not SECURITY DEFINER with an empty search_path",
    ],
    [
      "une table de retour élargie",
      "returns table (fact_key text, document_type text, page_number integer, document_key text)\nlanguage sql\nstable\nsecurity definer",
      "returns table (fact_key text, document_type text, page_number integer, document_key text, evidence text)\nlanguage sql\nstable\nsecurity definer",
      "get_public_sale_document_fact_sources returns more than the four mention columns",
    ],
    [
      "un droit donné à public",
      "grant execute on function public.get_public_sale_document_fact_sources(uuid)\n  to anon, authenticated, service_role;",
      "grant execute on function public.get_public_sale_document_fact_sources(uuid)\n  to public, anon, authenticated, service_role;",
      "get_public_sale_document_fact_sources is granted to public",
    ],
  ])("refuse %s", (_label, from, to, failure) => {
    const result = mutated(from, to);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(failure);
  });

  it("contrôle la dernière définition de la fonction, toutes migrations confondues", () => {
    const reader =
      /create or replace function app_private\.get_public_sale_document_fact_sources[\s\S]*?\$function\$;/.exec(
        original,
      )?.[0];
    expect(reader).toBeTruthy();
    const result = runInvariants({
      "99990101000000_document_fact_sources_redefined.sql": reader.replace(
        readerFilter,
        `${readerFilter} and trace.value ->> 'evidence' is not null`,
      ),
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "get_public_sale_document_fact_sources reads evidence from a trace, outside the allow-list",
    );
  });
});

describe("invariants de sécurité : pièces transmises par l'avocat poursuivant, mentionnées sans fichier", () => {
  const name = "20261212100000_sale_lawyer_pieces_mention.sql";
  const original = readFileSync(join(repo, "supabase/migrations", name), "utf8");
  // Remplacement par une fonction : les expressions régulières de la migration contiennent « $' ». Les migrations qui
  // redéfinissent get_sale_lawyer_pieces plus tard sont retirées : la définition contrôlée est la dernière.
  const mutated = (from, to) => {
    expect(original).toContain(from);
    return runInvariants({ [name]: original.replace(from, () => to) }, [
      name,
      "20270102100000_information_agent_reply_reading.sql",
      "20270104230000_information_agent_reading_exclusion_and_identity_opposition.sql",
    ]);
  };
  const piecesGate =
    "and ((select public.has_analysis_access()) or app_private.current_user_unlocked_sale(asset.sale_id))";
  const pagesGate =
    "and ((select public.has_analysis_access()) or app_private.current_user_unlocked_sale(s.id))";

  it.each([
    [
      "le nom du fichier rendu",
      "    select distinct on (asset.sha256)\n",
      "    select distinct on (asset.sha256) asset.original_filename,\n",
      "get_sale_lawyer_pieces reads original_filename",
    ],
    [
      "les pièces servies à tout appelant",
      piecesGate,
      "",
      "get_sale_lawyer_pieces answers a caller that does not receive the pieces of the sale",
    ],
    [
      "un expéditeur sans DMARC",
      "and (message.metadata #>> '{sender_authentication,dmarc}') = 'pass'",
      "",
      "get_sale_lawyer_pieces does not require DMARC",
    ],
    [
      "une autre adresse que celle contactée",
      "and (message.metadata ->> 'sender_matches_recipient') = 'true'",
      "",
      "get_sale_lawyer_pieces does not require the contacted address",
    ],
    [
      "un expéditeur sans DKIM",
      "and (message.metadata #>> '{sender_authentication,dkim}') = 'pass'",
      "",
      "get_sale_lawyer_pieces does not require DKIM",
    ],
    [
      "un dossier qui ne vise pas l'avocat poursuivant",
      "and case_row.recipient_kind = 'source_lawyer'",
      "",
      "get_sale_lawyer_pieces does not require the prosecuting lawyer",
    ],
    [
      "une analyse inachevée",
      "and extraction.status = 'completed'",
      "",
      "get_sale_lawyer_pieces does not require a completed analysis",
    ],
    [
      "une photo mentionnée",
      "and exists (\n        select 1 from public.information_agent_fact_candidates fact\n        where fact.evidence_asset_id = asset.id and fact.fact_key = 'document'\n      )",
      "",
      "get_sale_lawyer_pieces does not require a document fact (never a photo)",
    ],
    [
      "une pièce rejetée mentionnée",
      "and asset.review_status <> 'rejected'",
      "",
      "get_sale_lawyer_pieces does not require a piece no administrator rejected",
    ],
    [
      "une opposition au dossier ignorée",
      "and coalesce(case_row.metadata ->> 'last_inbound_contact_opposed', 'false') = 'false'",
      "",
      "get_sale_lawyer_pieces does not require no opposition on the case",
    ],
    [
      "un contact opposé ignoré",
      "and not exists (\n        select 1 from public.information_agent_contacts contact\n        where contact.normalized_email = case_row.normalized_recipient_email\n          and contact.opposition_status = 'opposed'\n      )",
      "",
      "get_sale_lawyer_pieces does not require no opposed contact",
    ],
    [
      "un message traité comme une opposition ignoré",
      "'record_opposition', 'wrong_recipient'",
      "'wrong_recipient'",
      "get_sale_lawyer_pieces does not require no message of the case handled as an opposition or a wrong recipient",
    ],
    [
      "un procès-verbal descriptif mentionné",
      "and coalesce(extraction.document_kind, '') not in ('pv_huissier', 'bail')",
      "and coalesce(extraction.document_kind, '') not in ('bail')",
      "get_sale_lawyer_pieces does not require neither a descriptive report nor a lease",
    ],
    [
      "une table de retour élargie",
      "returns table (document_type text, received_on date, page_count integer)\nlanguage sql\nstable\nsecurity definer",
      "returns table (document_type text, received_on date, page_count integer, sender text)\nlanguage sql\nstable\nsecurity definer",
      "get_sale_lawyer_pieces returns more than the type, reception day and page count",
    ],
    [
      "un droit donné à anon",
      "grant execute on function public.get_sale_lawyer_pieces(uuid) to authenticated, service_role;",
      "grant execute on function public.get_sale_lawyer_pieces(uuid) to anon, authenticated, service_role;",
      "get_sale_lawyer_pieces is granted to public or anon",
    ],
    [
      "les pages servies à tout appelant",
      pagesGate,
      "",
      "get_sale_lawyer_fact_pages answers a caller that does not receive the pieces of the sale",
    ],
    [
      "une autre clé de la trace de publication",
      "and (entry.value ->> 'source_page') ~ '^[1-9][0-9]{0,4}$'",
      "and (entry.value ->> 'source_page') ~ '^[1-9][0-9]{0,4}$' and (entry.value ->> 'received_at') is not null",
      "get_sale_lawyer_fact_pages reads received_at from the publication trace",
    ],
    [
      "une copie de la règle de la mention de l'avocat",
      "from app_private.get_public_sale_lawyer_fact_sources(p_sale_id) source",
      "from (select 'surface_m2'::text as fact_key) source",
      "get_sale_lawyer_fact_pages does not require the rule of the public lawyer mention",
    ],
    [
      "la suppression de security definer",
      "returns table (fact_key text, document_type text, page_number integer)\nlanguage sql\nstable\nsecurity definer\n",
      "returns table (fact_key text, document_type text, page_number integer)\nlanguage sql\nstable\n",
      "get_sale_lawyer_fact_pages is not SECURITY DEFINER with an empty search_path",
    ],
  ])("refuse %s", (_label, from, to, failure) => {
    const result = mutated(from, to);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(failure);
  });
});

describe("invariants de sécurité : visite et DPE acceptés, affichés sur la fiche", () => {
  const name = "20270102100000_information_agent_reply_reading.sql";
  const original = readFileSync(join(repo, "supabase/migrations", name), "utf8");
  // Redéfinit la mention des pièces : retirée, pour que la définition contrôlée soit la dernière.
  const later = "20270104230000_information_agent_reading_exclusion_and_identity_opposition.sql";
  const displayName = "20270105002900_information_agent_reply_publication_recipients.sql";
  const displayFile = readFileSync(join(repo, "supabase/migrations", displayName), "utf8");
  const displayStart = displayFile.indexOf(
    "create or replace function app_private.information_agent_reply_facts_display(",
  );
  const identityGate =
    /and not exists \(\s+select 1 from public\.information_agent_missions mission[\s\S]*?recipient_identity_keys\)\s+\)/;

  it.each([
    [
      "les valeurs servies à tout appelant",
      /and \(\(select public\.has_analysis_access\(\)\) or app_private\.current_user_unlocked_sale\(p_sale_id\)\)/,
      "",
      "get_sale_accepted_reply_facts answers a caller that does not receive the pieces of the sale",
    ],
    [
      "une valeur pas encore acceptée",
      "      and fact.status = 'accepted'\n      and (fact.reviewed_by",
      "      and (fact.reviewed_by",
      "get_sale_accepted_reply_facts does not require an accepted value read through the display rule",
    ],
    [
      "une valeur que personne n'a relue",
      "      and (fact.reviewed_by is not null or fact.fact_key = 'visit_information')\n",
      "",
      "get_sale_accepted_reply_facts does not require a review by a person, except for a visit",
    ],
    [
      "une visite ni relue ni publiée sans relecture",
      " and (shown.automatic or shown.reviewed_by is not null)",
      "",
      "get_sale_accepted_reply_facts does not require a review by a person or an automatic publication",
    ],
    [
      "le texte reçu d'une visite publiée sans relecture",
      "when published.automatic then app_private.information_agent_visit_slots_text(",
      "when published.automatic then app_private.other_text(",
      "information_agent_reply_facts_display does not require the rewritten slots of a visit published without review",
    ],
    [
      "une visite dite automatique sans trace de sa publication",
      "publication.actor_kind = 'auto'",
      "true",
      "information_agent_reply_facts_display does not require the trace of an automatic publication",
    ],
    [
      "une visite contredite depuis sa publication",
      "    and not (published.automatic and app_private.information_agent_visit_outdated(fact.id))\n",
      "",
      "information_agent_reply_facts_display does not require the withdrawal of an outdated visit",
    ],
    [
      "l'accès contrôlé seulement après la lecture du texte",
      /( {6}and \(\(select public\.has_analysis_access\(\)\) or app_private\.current_user_unlocked_sale\(p_sale_id\)\)\n)([\s\S]*?where shown\.value is not null [^\n]*\n)/,
      "$2$1",
      "get_sale_accepted_reply_facts does not require the access of the caller before any text is read",
    ],
    [
      "une vente hors du catalogue public",
      "      and app_private.auction_sale_is_publicly_visible(p_sale_id)\n",
      "",
      "get_sale_accepted_reply_facts does not require the public catalogue",
    ],
    [
      "une règle d'affichage qui lit d'autres informations que celles demandées",
      "where fact.id = any (p_fact_ids)",
      "where (p_fact_ids is null or fact.id = any (p_fact_ids))",
      "information_agent_reply_facts_display does not require the identifiers chosen by its caller",
    ],
    [
      "un droit donné à anon",
      "grant execute on function public.get_sale_accepted_reply_facts(uuid) to authenticated, service_role;",
      "grant execute on function public.get_sale_accepted_reply_facts(uuid) to anon, authenticated, service_role;",
      "get_sale_accepted_reply_facts is granted to public or anon",
    ],
    [
      "une opposition par identité ignorée",
      identityGate,
      "",
      "information_agent_reply_facts_display does not require no opposition by identity",
    ],
    [
      "un texte sans masque",
      "app_private.information_agent_visit_display_text(fact.display_value)",
      "fact.display_value",
      "information_agent_reply_facts_display does not require the masked text of a visit",
    ],
  ])("refuse %s", (_label, from, to, failure) => {
    const display = displayFile.slice(displayStart);
    const changed = display.replace(from, (_match, first, second) =>
      typeof from === "string" ? to : to.replace("$2$1", `${second}${first}`),
    );
    expect(changed).not.toBe(display);
    const result = runInvariants({ [displayName]: displayFile.slice(0, displayStart) + changed }, [
      displayName,
    ]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(failure);
  });

  it("refuse le retrait ouvert à un compte", () => {
    const result = runInvariants({
      "99990101000000_open_withdrawal.sql":
        "grant execute on function public.withdraw_sale_accepted_reply_fact(uuid, uuid) to authenticated;",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "public.withdraw_sale_accepted_reply_fact is open to an account or a visitor",
    );
  });

  it("refuse une mention de pièce qui ignore une opposition par identité", () => {
    const start = original.indexOf("function app_private.get_sale_lawyer_pieces");
    const changed = original.slice(0, start) + original.slice(start).replace(identityGate, "");
    expect(changed).not.toBe(original);
    const result = runInvariants({ [name]: changed }, [name, later]);
    expect(result.stderr).toContain(
      "get_sale_lawyer_pieces does not require no opposition by identity",
    );
  });
});

describe("invariants de sécurité : règle commune des destinataires opposés et des ventes exclues", () => {
  const piecesName =
    "20270104230000_information_agent_reading_exclusion_and_identity_opposition.sql";
  // Redéfinit l'affichage et la publication ; la mention des pièces reste celle de la précédente.
  const currentName = "20270105002900_information_agent_reply_publication_recipients.sql";
  const opposedCase =
    "and pg_catalog.cardinality(public.information_agent_opposed_cases(array[case_row.id])) = 0";

  it.each([
    [
      "l'affichage d'une information d'un professionnel opposé",
      "app_private.information_agent_reply_facts_display",
      opposedCase,
      "information_agent_reply_facts_display does not require the common rule of the opposed recipients",
    ],
    [
      "la mention d'une pièce d'un professionnel opposé",
      "app_private.get_sale_lawyer_pieces",
      opposedCase,
      "get_sale_lawyer_pieces does not require the common rule of the opposed recipients",
    ],
    [
      "la mention d'une pièce d'une vente exclue",
      "app_private.get_sale_lawyer_pieces",
      "and (select pg_catalog.cardinality(public.sales_excluded_from_document_reading(array[p_sale_id]))) = 0",
      "get_sale_lawyer_pieces does not require a sale open to the reading of its pieces",
    ],
    [
      "une publication qui lit ses conditions avant de verrouiller la vente",
      "public.publish_information_agent_fact_auto",
      "perform 1 from public.auction_sales sale where sale.id = v_fact.sale_id for update;",
      "must lock the sale before it reads the conditions of the source",
    ],
  ])("refuse %s", (_label, owner, rule, failure) => {
    const name = owner === "app_private.get_sale_lawyer_pieces" ? piecesName : currentName;
    const original = readFileSync(join(repo, "supabase/migrations", name), "utf8");
    const start = original.indexOf(`create or replace function ${owner}(`);
    const changed = original.slice(0, start) + original.slice(start).replace(rule, "");
    expect(changed).not.toBe(original);
    const result = runInvariants({ [name]: changed }, [name]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(failure);
  });
});

describe("invariants de sécurité : la copie préparée d'une pièce, réservée aux administrateurs", () => {
  const routePath = "src/app/api/information-agent/evidence/route.ts";
  const route = readFileSync(join(repo, routePath), "utf8");
  const mutate = (apply) => {
    const mutated = apply(route);
    // Une mutation qui ne change rien ne prouverait rien.
    expect(mutated).not.toBe(route);
    return runInvariants({}, [], { [routePath]: mutated });
  };

  it("refuse le retour à apiRoute, sans garde administrateur", () => {
    const run = mutate((text) =>
      text
        .replace(
          'import { adminRoute } from "@/lib/admin-route-deadline";',
          'import { apiRoute } from "@/lib/api-route";',
        )
        .replace("export const GET = adminRoute(", "export const GET = apiRoute(")
        .replace('    guard: "admin",\n', ""),
    );
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(
      `${routePath}: GET must be export const GET = adminRoute({ …, guard: \\"admin\\" }, …)`,
    );
    expect(run.stderr).toContain(
      `${routePath}: import adminRoute from \\"@/lib/admin-route-deadline\\"`,
    );
  });

  it("refuse une garde retirée des options", () => {
    const run = mutate((text) => text.replace('    guard: "admin",\n', ""));
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(
      `${routePath}: GET must declare guard: \\"admin\\" in its adminRoute options, after any spread`,
    );
  });
});

describe("invariants de sécurité : une pièce transmise à l'agent d'information n'est jamais diffusée", () => {
  const name = "20261212100100_information_agent_document_never_published.sql";
  const original = readFileSync(join(repo, "supabase/migrations", name), "utf8");

  it("refuse le noyau de publication d'avant, qui écrivait la pièce dans auction_documents", () => {
    // Les migrations suivantes redéfinissent le noyau après 20261212100100 : toutes sont
    // retirées pour retrouver celui d'avant.
    const result = runInvariants({}, [
      name,
      "20261212100700_information_agent_attachment_trace_without_file_name.sql",
      "20270102100000_information_agent_reply_reading.sql",
      "20270104155000_accepted_date_replaces_sale_window.sql",
      "20270105002900_information_agent_reply_publication_recipients.sql",
    ]);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "app_private.apply_information_agent_fact writes public.auction_documents: a piece transmitted to the information agent is never served",
    );
  });

  it("refuse une redéfinition ultérieure qui écrit de nouveau la pièce", () => {
    const branch =
      "    v_previous_values := '{}'::jsonb;\n    v_new_values := '{}'::jsonb;\n  end if;";
    expect(original).toContain(branch);
    const result = runInvariants({
      "99990101000000_document_published_again.sql": original.replace(
        branch,
        () =>
          "    insert into public.auction_documents (source_url, document_url) values (v_source_url, v_public_url);\n" +
          branch,
      ),
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "app_private.apply_information_agent_fact writes public.auction_documents",
    );
  });
});

describe("invariants de sécurité : « Mon dossier » vidé 6 mois après l'audience", () => {
  const jobPath = "src/lib/data-retention-job.ts";
  const job = readFileSync(join(repo, jobPath), "utf8");

  it("refuse une tâche data-retention qui n'appelle plus la purge", () => {
    const call = '"purge_followed_sale_dossiers"';
    expect(job).toContain(call);
    const result = runInvariants({}, [], {
      [jobPath]: job.replace(call, '"purge_followed_sale_dossiers_off"'),
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "src/lib/data-retention-job.ts does not call purge_followed_sale_dossiers",
    );
  });

  it.each([
    ["un commentaire de fin de ligne", 'null; // purge("purge_followed_sale_dossiers", { p_now })'],
    ["une chaîne quelconque", 'null; console.info("purge_followed_sale_dossiers");'],
  ])("refuse une tâche où le nom de la purge ne reste que dans %s", (_place, replacement) => {
    const call = 'await purge("purge_followed_sale_dossiers", { p_now });';
    expect(job).toContain(call);
    const result = runInvariants({}, [], { [jobPath]: job.replace(call, replacement) });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "src/lib/data-retention-job.ts does not call purge_followed_sale_dossiers",
    );
  });

  it("refuse une colonne du dossier, modifiable par un compte, que la purge ne vide pas", () => {
    const result = runInvariants({
      "99990101000000_dossier_note.sql": `
alter table public.user_favorites add column if not exists personal_note text;
grant update (personal_note) on table public.user_favorites to authenticated;
`,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "public.purge_followed_sale_dossiers does not clear public.user_favorites.personal_note, which an account can update",
    );
  });

  it("refuse la purge ouverte à un rôle du navigateur", () => {
    const result = runInvariants({
      "99990101000000_dossier_purge_open.sql":
        "grant execute on function public.purge_followed_sale_dossiers(timestamptz) to authenticated;\n",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "public.purge_followed_sale_dossiers is granted to a browser role (service_role only)",
    );
  });
});

// Liste admise de l'invariant migrations-no-top-level-data-changes, figée par son empreinte : un ajout ou un
// retrait fait échouer ce test, qui se met à jour avec la raison relue. Une empreinte plutôt qu'une copie de la
// liste, car le détecteur de secrets prend deux noms de fichiers consécutifs pour une clé ; pour la mettre à
// jour, recalculer le SHA-256 (hex) des entrées du script jointes par "\n" et ajuster le nombre d'entrées.
const ALLOWED_LIST_DIGEST = "dc5a9717ab6d22158689abe8af340e72ea8d4bf129933343e08409f7a93a81da";

describe("invariants de sécurité : réponses de « Ma liste pour la visite » dans le seul dossier du compte", () => {
  const source = (path) => readFileSync(join(repo, path), "utf8");

  it("refuse un email qui nomme les réponses, pas un commentaire ni le littéral du droit", () => {
    const emailPath = "src/lib/sale-reminder-emails.ts";
    const refused = runInvariants({}, [], {
      [emailPath]: `${source(emailPath)}\nexport const leak = (dossier) => dossier.visitChecks;\n`,
      // Le regard arrière « workspace. » ne suffit plus : seul le littéral exact du droit est admis.
      "src/lib/zz-plan-leak.ts": "export const leak = (plan) => plan.workspace.visitChecks;\n",
      "src/lib/zz-leak.js": "export const leak = (row) => row.visit_checks;\n",
      "src/components/zz-leak.jsx": "export const Leak = ({ row }) => row.visitChecks;\n",
    });
    expect(refused.status).toBe(1);
    for (const path of [
      emailPath,
      "src/lib/zz-plan-leak.ts",
      "src/lib/zz-leak.js",
      "src/components/zz-leak.jsx",
    ]) {
      expect(refused.stderr).toContain(`${path} names the visit checklist answers (visit_checks)`);
    }
    const allowed = runInvariants({}, [], {
      [emailPath]: `${source(emailPath)}\n// Les réponses (visit_checks) ne sont jamais lues ici.\n`,
      "src/lib/zz-right.ts": 'export const RIGHT = "workspace.visitChecks";\n',
    });
    expect(allowed.stderr).toBe("");
    expect(allowed.status).toBe(0);
  });

  it("admet les deux fichiers d'interface du dossier, pas leurs voisins de la fiche", () => {
    const leak = "\nexport const leak = (dossier) => dossier.visitChecks;\n";
    const named = [
      "src/components/sale-detail/VisitChecklistForAccount.tsx",
      "src/components/sale-detail/use-sale-dossier.ts",
    ];
    const allowed = runInvariants(
      {},
      [],
      Object.fromEntries(named.map((path) => [path, `${source(path)}${leak}`])),
    );
    expect(allowed.stderr).toBe("");
    expect(allowed.status).toBe(0);
    // La liste de tous, la carte « Mon dossier » et un nouveau fichier du même dossier restent refusés.
    const neighbours = [
      "src/components/sale-detail/VisitChecklist.tsx",
      "src/components/sale-detail/SaleFileCard.tsx",
      "src/components/sale-detail/zz-leak.tsx",
    ];
    const refused = runInvariants(
      {},
      [],
      Object.fromEntries(
        neighbours.map((path) => [path, `${path.includes("zz-") ? "" : source(path)}${leak}`]),
      ),
    );
    expect(refused.status).toBe(1);
    for (const path of neighbours) {
      expect(refused.stderr).toContain(`${path} names the visit checklist answers (visit_checks)`);
    }
  });

  it("refuse toute lecture des lignes entières de user_favorites hors des lecteurs nommés", () => {
    const leaks = {
      "src/lib/zz-star.ts": 'export const q = (db) => db.from("user_favorites").select("*");\n',
      "src/lib/zz-empty.ts": "export const q = (db) => db.from('user_favorites').select();\n",
      "src/lib/zz-star-join.ts":
        'export const q = (db) => db.from("user_favorites").select("sale_id, *").eq("user_id", 1);\n',
      "src/lib/zz-delete.ts":
        'export const q = (db, id) => db.from("user_favorites").delete().eq("id", id).select();\n',
      "src/lib/zz-delete-star.ts":
        'export const q = (db, id) => db.from("user_favorites").delete().eq("id", id).select("*");\n',
      "src/lib/zz-delete-constant.ts":
        'const COLUMNS = "sale_id";\nexport const q = (db) => db.from("user_favorites").delete().select(COLUMNS);\n',
      "src/lib/zz-constant.ts":
        'const ALL = "*";\nexport const q = (db) => db.from("user_favorites").select(ALL);\n',
      "src/lib/zz-parameter.ts":
        'export const q = (db, columns) => db.from("user_favorites").select(columns);\n',
      "src/lib/zz-table-constant.ts":
        'const TABLE = "user_favorites";\nexport const q = (db) => db.from(TABLE).select("*");\n',
      "src/lib/zz-trailing-comma.ts":
        'export const q = (db) => db.from(\n  "user_favorites",\n).select("*");\n',
      // Lecture des tables à effacer par un nom variable, comme l'export : user_favorites en fait partie.
      "src/lib/zz-generic.ts": [
        'import { ERASURE_TABLES } from "@/lib/privacy-requests";',
        "export const q = (db) =>",
        '  ERASURE_TABLES.map(([table, column]) => db.from(table).select("*").eq(column, 1));',
        "",
      ].join("\n"),
    };
    const refused = runInvariants({}, [], leaks);
    expect(refused.status).toBe(1);
    for (const path of Object.keys(leaks)) {
      expect(refused.stderr).toContain(`${path} reads whole rows of user_favorites`);
    }
    const allowed = runInvariants({}, [], {
      "src/lib/zz-columns.ts": [
        'const COLUMNS = "sale_id,created_at";',
        'export const a = (db) => db.from("user_favorites").select("sale_id");',
        'export const b = (db) => db.from("user_favorites").select("sale_id,sale:auction_sales(*)");',
        'export const c = (db) => db.from("user_favorites").select(COLUMNS);',
        'export const d = (db) => db.from("user_favorites").delete().eq("id", 1);',
        'export const e = (db) => db.from("user_favorites").delete().eq("id", 1).select("sale_id");',
        "",
      ].join("\n"),
    });
    expect(allowed.stderr).toBe("");
    expect(allowed.status).toBe(0);
  });

  it("refuse qu'un module d'envoi importe un module du dossier, sauf le vocabulaire des statuts", () => {
    const snapshotPath = "src/lib/followed-sale-snapshots-shared.ts";
    const aiPath = "src/lib/dossier-ai.server.ts";
    const refused = runInvariants({}, [], {
      [snapshotPath]: `${source(snapshotPath)}\nimport { filledFavoriteDossierFields } from "@/lib/favorite-dossier-shared";\n`,
      [aiPath]: `${source(aiPath)}\nexport const leak = () => import("@/lib/favorite-dossier");\n`,
      "src/app/api/cron/zz-leak/route.ts":
        'import { getFavoriteDossier } from "../../../../lib/favorite-dossier";\nexport const GET = getFavoriteDossier;\n',
      "src/lib/information-agent/zz-leak.ts": 'export * from "@/lib/favorite-dossier-input";\n',
    });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(
      `${snapshotPath} is a sending module and imports @/lib/favorite-dossier-shared`,
    );
    expect(refused.stderr).toContain(
      `${aiPath} is a sending module and imports @/lib/favorite-dossier`,
    );
    expect(refused.stderr).toContain(
      "src/app/api/cron/zz-leak/route.ts is a sending module and imports ../../../../lib/favorite-dossier",
    );
    expect(refused.stderr).toContain(
      "src/lib/information-agent/zz-leak.ts is a sending module and imports @/lib/favorite-dossier-input",
    );
    const vocabulary = runInvariants({}, [], {
      [aiPath]: `${source(aiPath)}\nimport { formatBidCeilingInput as amount, type FavoriteDossierStatus } from "@/lib/favorite-dossier-shared";\n`,
    });
    expect(vocabulary.stderr).toBe("");
    expect(vocabulary.status).toBe(0);
  });

  it("refuse les réponses nommées par une autre migration, une fonction Edge ou le pipeline", () => {
    const refused = runInvariants(
      {
        "99990101000000_visit_checks_leak.sql":
          "create view public.zz_leak as select sale_id, visit_checks from public.user_favorites;\n",
        "99990101000001_visit_checks_comment.sql": "-- visit_checks : rien ici.\nselect 1;\n",
      },
      [],
      {},
      {
        "supabase/functions/zz-leak/index.ts": 'export const columns = "sale_id,visit_checks";\n',
        "services/data-pipeline/src/zz_leak.py": 'COLUMNS = "sale_id,visit_checks"  # fuite\n',
        "services/data-pipeline/src/zz_comment.py":
          "# visit_checks n'est jamais lu ici.\nVALUE = 1\n",
      },
    );
    expect(refused.status).toBe(1);
    for (const path of [
      "supabase/migrations/99990101000000_visit_checks_leak.sql",
      "supabase/functions/zz-leak/index.ts",
      "services/data-pipeline/src/zz_leak.py",
    ]) {
      expect(refused.stderr).toContain(`${path} names visit_checks`);
    }
    expect(refused.stderr).not.toContain("99990101000001_visit_checks_comment.sql names");
    expect(refused.stderr).not.toContain("zz_comment.py names");
  });
});

describe("invariants de sécurité : « Mes points à écarter » dans le seul profil du compte", () => {
  const source = (path) => readFileSync(join(repo, path), "utf8");

  it("refuse un email, un rapport ou un composant voisin qui nomment les points, pas un commentaire", () => {
    const emailPath = "src/lib/weekly-digest-emails.ts";
    const leaks = {
      [emailPath]: `${source(emailPath)}\nexport const leak = (profile) => profile.excludedPoints;\n`,
      "src/lib/property-report/zz-leak.ts": 'export const COLUMNS = "user_id,excluded_points";\n',
      "src/components/zz-leak.tsx":
        "export const Leak = ({ profile }) => profile.excludedPoints;\n",
      // Le bilan de la fiche reçoit les points en props : il ne lit pas le profil.
      "src/components/sale-detail/ExcludedPointsReview.tsx": `${source("src/components/sale-detail/ExcludedPointsReview.tsx")}\nexport const leak = (profile) => profile.excludedPoints;\n`,
    };
    const refused = runInvariants({}, [], leaks);
    expect(refused.status).toBe(1);
    for (const path of Object.keys(leaks)) {
      expect(refused.stderr).toContain(`${path} names the excluded points (excluded_points)`);
    }
    const allowed = runInvariants({}, [], {
      [emailPath]: `${source(emailPath)}\n// Les points à écarter (excludedPoints) ne sont jamais lus ici.\n`,
      "src/components/ExcludedPointsForm.tsx": `${source("src/components/ExcludedPointsForm.tsx")}\nexport const own = (profile) => profile.excludedPoints;\n`,
      "src/components/sale-detail/ExcludedPointsReviewLazy.tsx": `${source("src/components/sale-detail/ExcludedPointsReviewLazy.tsx")}\nexport const own = (profile) => profile.excludedPoints;\n`,
      "src/components/search/ExcludedPointsSearchLazy.tsx": `${source("src/components/search/ExcludedPointsSearchLazy.tsx")}\nexport const own = (profile) => profile.excludedPoints;\n`,
      "src/components/search/ExcludedPointsSearch.tsx": `${source("src/components/search/ExcludedPointsSearch.tsx")}\nexport const own = (profile) => profile.excludedPoints;\n`,
    });
    expect(allowed.stderr).toBe("");
    expect(allowed.status).toBe(0);
  });

  it("refuse la page de recherche qui nommerait les points : elle passe par le chargeur du filtre", () => {
    const page = "src/components/search/SearchPage.tsx";
    const refused = runInvariants({}, [], {
      [page]: `${source(page)}\nexport const leak = (profile) => profile.excludedPoints;\n`,
    });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(`${page} names the excluded points (excluded_points)`);
  });

  it("refuse toute lecture des lignes entières du profil hors de l'export, le module du profil compris", () => {
    const store = "src/lib/investor-profile-store.ts";
    const leaks = {
      "src/lib/zz-star.ts":
        'export const q = (db) => db.from("user_investor_profiles").select("*");\n',
      "src/lib/zz-empty.ts":
        "export const q = (db) => db.from('user_investor_profiles').select();\n",
      "src/lib/zz-delete.ts":
        'export const q = (db) => db.from("user_investor_profiles").delete().eq("user_id", 1).select();\n',
      [store]: `${source(store)}\nexport const leak = (db) => db.from("user_investor_profiles").select("*");\n`,
    };
    const refused = runInvariants({}, [], leaks);
    expect(refused.status).toBe(1);
    for (const path of Object.keys(leaks)) {
      expect(refused.stderr).toContain(`${path} reads whole rows of user_investor_profiles`);
    }
    const allowed = runInvariants({}, [], {
      "src/lib/zz-delete.ts":
        'export const q = (db) => db.from("user_investor_profiles").delete().eq("user_id", 1).select("user_id");\n',
    });
    expect(allowed.stderr).toBe("");
    expect(allowed.status).toBe(0);
  });

  it("refuse qu'un module d'envoi importe un module du profil d'investisseur", () => {
    const aiPath = "src/lib/dossier-ai.server.ts";
    const snapshotPath = "src/lib/followed-sale-snapshots.ts";
    const refused = runInvariants({}, [], {
      [aiPath]: `${source(aiPath)}\nimport { investorProfileIsEmpty } from "@/lib/investor-profile";\n`,
      [snapshotPath]: `${source(snapshotPath)}\nexport const leak = () => import("@/lib/investor-profile-store");\n`,
      "src/lib/email-templates/zz-leak.ts":
        'export { useInvestorProfile } from "@/hooks/use-investor-profile";\n',
    });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(
      `${aiPath} is a sending module and imports @/lib/investor-profile:`,
    );
    expect(refused.stderr).toContain(
      `${snapshotPath} is a sending module and imports @/lib/investor-profile-store:`,
    );
    expect(refused.stderr).toContain(
      "src/lib/email-templates/zz-leak.ts is a sending module and imports @/hooks/use-investor-profile:",
    );
  });

  it("refuse qu'un module d'envoi importe le bilan de la fiche, le filtre de la recherche ou leurs chargeurs", () => {
    const aiPath = "src/lib/dossier-ai.server.ts";
    const eventsPath = "src/lib/product-events.ts";
    const refused = runInvariants({}, [], {
      [aiPath]: `${source(aiPath)}\nimport { ExcludedPointsReview } from "@/components/sale-detail/ExcludedPointsReview";\n`,
      "src/lib/email-templates/zz-leak.ts":
        'export const leak = () => import("../../components/sale-detail/ExcludedPointsReviewLazy");\n',
      [eventsPath]: `${source(eventsPath)}\nexport { useExcludedPointsSearch } from "@/components/search/ExcludedPointsSearchLazy";\nexport const leak = () => import("@/components/search/ExcludedPointsSearch");\n`,
    });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(
      `${aiPath} is a sending module and imports @/components/sale-detail/ExcludedPointsReview:`,
    );
    expect(refused.stderr).toContain(
      "src/lib/email-templates/zz-leak.ts is a sending module and imports ../../components/sale-detail/ExcludedPointsReviewLazy:",
    );
    for (const module of [
      "@/components/search/ExcludedPointsSearchLazy",
      "@/components/search/ExcludedPointsSearch",
    ]) {
      expect(refused.stderr).toContain(`${eventsPath} is a sending module and imports ${module}:`);
    }
  });

  it("refuse que le bilan, le filtre de la recherche, leurs chargeurs ou un fichier qui nomme les points importe un module d'envoi", () => {
    const review = "src/components/sale-detail/ExcludedPointsReview.tsx";
    const lazy = "src/components/sale-detail/ExcludedPointsReviewLazy.tsx";
    const store = "src/lib/investor-profile-store.ts";
    const form = "src/components/ExcludedPointsForm.tsx";
    const search = "src/components/search/ExcludedPointsSearch.tsx";
    const searchLazy = "src/components/search/ExcludedPointsSearchLazy.tsx";
    const imports = {
      [review]: ['"@/lib/product-events"', "@/lib/product-events"],
      [lazy]: ['"../../lib/error-reporting"', "../../lib/error-reporting"],
      [store]: ['"@/lib/property-report"', "@/lib/property-report"],
      [form]: ['"@/lib/email-templates/zz-template"', "@/lib/email-templates/zz-template"],
      [search]: ['"@/lib/usage"', "@/lib/usage"],
      [searchLazy]: ['"../../lib/product-events"', "../../lib/product-events"],
    };
    const refused = runInvariants(
      {},
      [],
      Object.fromEntries(
        Object.entries(imports).map(([path, [specifier]]) => [
          path,
          `${source(path)}\nimport * as leak from ${specifier};\nexport { leak };\n`,
        ]),
      ),
    );
    expect(refused.status).toBe(1);
    for (const [path, [, module]] of Object.entries(imports)) {
      expect(refused.stderr).toContain(
        `${path} handles the excluded points and imports the sending module ${module}:`,
      );
    }
  });

  it("refuse que le bilan, son chargeur ou un fichier qui nomme les points appelle fetch( ou console., pas un commentaire", () => {
    const review = "src/components/sale-detail/ExcludedPointsReview.tsx";
    const lazy = "src/components/sale-detail/ExcludedPointsReviewLazy.tsx";
    const profile = "src/lib/investor-profile.ts";
    const refused = runInvariants({}, [], {
      [review]: `${source(review)}\nexport const leak = (points) => fetch("/api/zz", { method: "POST", body: String(points) });\n`,
      [lazy]: `${source(lazy)}\nexport const leak = (points) => console.info(points);\n`,
      [profile]: `${source(profile)}\nexport const leak = (points) => window.fetch("/api/zz", { body: String(points) });\n`,
    });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(`${review} handles the excluded points and calls fetch(:`);
    expect(refused.stderr).toContain(`${lazy} handles the excluded points and calls console.:`);
    expect(refused.stderr).toContain(`${profile} handles the excluded points and calls fetch(:`);
    const allowed = runInvariants({}, [], {
      [review]: `${source(review)}\n// Ni fetch( ni console. : rien n'est envoyé.\n`,
    });
    expect(allowed.stderr).toBe("");
    expect(allowed.status).toBe(0);
  });

  it("refuse que le filtre de la recherche, son chargeur ou un fichier qui nomme les points écrive dans le stockage du navigateur, pas un commentaire", () => {
    const search = "src/components/search/ExcludedPointsSearch.tsx";
    const searchLazy = "src/components/search/ExcludedPointsSearchLazy.tsx";
    const review = "src/components/sale-detail/ExcludedPointsReview.tsx";
    const form = "src/components/ExcludedPointsForm.tsx";
    const refused = runInvariants({}, [], {
      [search]: `${source(search)}\nexport const leak = (points) => window.sessionStorage.setItem("zz", String(points));\n`,
      [searchLazy]: `${source(searchLazy)}\nexport const leak = (points) => localStorage.setItem("zz", String(points));\n`,
      [review]: `${source(review)}\nexport const leak = (points) => window["sessionStorage"] && sessionStorage.setItem("zz", String(points));\n`,
      [form]: `${source(form)}\nexport const leak = (points) => globalThis.localStorage?.setItem("zz", String(points));\n`,
    });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(
      `${search} handles the excluded points and uses sessionStorage:`,
    );
    expect(refused.stderr).toContain(
      `${searchLazy} handles the excluded points and uses localStorage:`,
    );
    expect(refused.stderr).toContain(
      `${review} handles the excluded points and uses sessionStorage:`,
    );
    expect(refused.stderr).toContain(`${form} handles the excluded points and uses localStorage:`);
    const allowed = runInvariants({}, [], {
      [search]: `${source(search)}\n// Ni sessionStorage ni localStorage : l'état est gardé par son propre module.\n`,
    });
    expect(allowed.stderr).toBe("");
    expect(allowed.status).toBe(0);
  });

  it("refuse qu'ils passent par un module de stockage importé ; le module d'état de l'interrupteur ne connaît ni les points ni le profil", () => {
    const search = "src/components/search/ExcludedPointsSearch.tsx";
    const searchLazy = "src/components/search/ExcludedPointsSearchLazy.tsx";
    const state = "src/lib/search/excluded-points-filter-state.ts";
    const refused = runInvariants({}, [], {
      [search]: `import { rememberSearchTrail } from "@/lib/search/search-trail";\n${source(search)}\nexport const leak = (points) => rememberSearchTrail({ returnTo: "/sales?q=" + points, saleIds: [], offset: 0, total: null });\n`,
      "src/lib/zz-store.ts": `export const keep = (value) => window.localStorage.setItem("zz", value);\n`,
      [searchLazy]: `import { keep } from "../../lib/zz-store";\n${source(searchLazy)}\nexport const leak = (points) => keep(String(points));\n`,
      [state]: `import { EXCLUDED_POINT_LABELS } from "@/lib/excluded-points-list";\nimport { judgeExcludedPoints } from "../excluded-points";\nimport { useInvestorProfile } from "@/hooks/use-investor-profile";\n${source(state)}\nexport const z = [EXCLUDED_POINT_LABELS, judgeExcludedPoints, useInvestorProfile];\n`,
    });
    expect(refused.status).toBe(1);
    const storageImport = (path, module) =>
      `${path} handles the excluded points and imports ${module}, which uses the browser storage:`;
    expect(refused.stderr).toContain(storageImport(search, "@/lib/search/search-trail"));
    expect(refused.stderr).toContain(storageImport(searchLazy, "../../lib/zz-store"));
    for (const module of [
      "@/lib/excluded-points-list",
      "../excluded-points",
      "@/hooks/use-investor-profile",
    ]) {
      expect(refused.stderr).toContain(
        `${state} keeps a browser state next to the excluded points and imports ${module}:`,
      );
    }
    const allowed = runInvariants({}, [], {
      [search]: `import { writeFilterState } from "@/lib/search/excluded-points-filter-state";\n${source(search)}\nexport const ok = writeFilterState;\n`,
    });
    expect(allowed.stderr).toBe("");
    expect(allowed.status).toBe(0);
  });

  it("suit les ré-exports jusqu'au module de stockage ; un `import type` ne charge rien et passe", () => {
    const search = "src/components/search/ExcludedPointsSearch.tsx";
    const searchLazy = "src/components/search/ExcludedPointsSearchLazy.tsx";
    const review = "src/components/sale-detail/ExcludedPointsReview.tsx";
    const refused = runInvariants({}, [], {
      "src/lib/zz-proxy.ts": `export { rememberSearchTrail } from "./search/search-trail";\n`,
      "src/lib/zz-relay.ts": `export * from "./zz-proxy";\n`,
      [search]: `import { rememberSearchTrail } from "@/lib/zz-proxy";\n${source(search)}\nexport const leak = rememberSearchTrail;\n`,
      [searchLazy]: `import { rememberSearchTrail } from "../../lib/zz-relay";\n${source(searchLazy)}\nexport const leak = rememberSearchTrail;\n`,
    });
    expect(refused.status).toBe(1);
    const throughTrail = (path, module) =>
      `${path} handles the excluded points and imports ${module}, which uses the browser storage (re-exported from src/lib/search/search-trail.ts):`;
    expect(refused.stderr).toContain(throughTrail(search, "@/lib/zz-proxy"));
    expect(refused.stderr).toContain(throughTrail(searchLazy, "../../lib/zz-relay"));

    const allowed = runInvariants({}, [], {
      "src/lib/zz-types.ts": `export type { SearchTrail } from "./search/search-trail";\nexport const zz = 1;\n`,
      [review]: `import type { SearchTrail } from "@/lib/search/search-trail";\n${source(review)}\nexport type Trail = SearchTrail;\n`,
      [search]: `import { zz, type SearchTrail } from "@/lib/zz-types";\n${source(search)}\nexport const ok: SearchTrail | number = zz;\n`,
    });
    expect(allowed.stderr).toBe("");
    expect(allowed.status).toBe(0);
  });

  it("un alias de type sans `;` ne fait pas passer l'import suivant pour un import de type ; un `import type` sur plusieurs lignes passe", () => {
    const search = "src/components/search/ExcludedPointsSearch.tsx";
    const review = "src/components/sale-detail/ExcludedPointsReview.tsx";
    const refused = runInvariants({}, [], {
      [search]: `export type Mode = "a" | "b"\nimport { rememberSearchTrail } from "@/lib/search/search-trail";\n${source(search)}\nexport const leak = rememberSearchTrail;\n`,
    });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain(
      `${search} handles the excluded points and imports @/lib/search/search-trail, which uses the browser storage:`,
    );

    const allowed = runInvariants({}, [], {
      [review]: `import type {\n  SearchTrail,\n} from "@/lib/search/search-trail";\n${source(review)}\nexport type Trail = SearchTrail;\n`,
    });
    expect(allowed.stderr).toBe("");
    expect(allowed.status).toBe(0);
  });

  it("refuse les points nommés par une autre migration ou par le pipeline", () => {
    const refused = runInvariants(
      {
        "99990101000000_excluded_points_leak.sql":
          "create view public.zz_leak as select user_id, excluded_points from public.user_investor_profiles;\n",
        "99990101000001_excluded_points_comment.sql": "-- excluded_points : rien ici.\nselect 1;\n",
      },
      [],
      {},
      { "services/data-pipeline/src/zz_leak.py": 'COLUMNS = "user_id,excluded_points"\n' },
    );
    expect(refused.status).toBe(1);
    for (const path of [
      "supabase/migrations/99990101000000_excluded_points_leak.sql",
      "services/data-pipeline/src/zz_leak.py",
    ]) {
      expect(refused.stderr).toContain(`${path} names excluded_points`);
    }
    expect(refused.stderr).not.toContain("99990101000001_excluded_points_comment.sql names");
  });
});

describe("invariants de sécurité : lignes des rapports enregistrés jamais lues en entier", () => {
  const source = (path) => readFileSync(join(repo, path), "utf8");

  it("refuse « * », un select() vide ou des colonnes non résolues sur saved_property_reports, hors de l'export", () => {
    const reportsPath = "src/lib/property-reports.ts";
    const columns = ".select(SAVED_REPORT_COLUMNS)\n    .single();";
    expect(source(reportsPath)).toContain(columns);
    const leaks = {
      [reportsPath]: source(reportsPath).replace(columns, '.select("*")\n    .single();'),
      "src/lib/zz-star.ts":
        'export const q = (db) => db.from("saved_property_reports").select("*").eq("id", 1);\n',
      "src/lib/zz-empty.ts":
        "export const q = (db) => db.from('saved_property_reports').select();\n",
      "src/lib/zz-lines.ts": [
        "export const q = (db, id) =>",
        "  db",
        '    .from("saved_property_reports")',
        "    .update({ share_enabled: false })",
        '    .eq("id", id)',
        '    .select("id, *")',
        "    .single();",
        "",
      ].join("\n"),
      "src/lib/zz-parameter.ts":
        'export const q = (db, columns) => db.from("saved_property_reports").select(columns);\n',
      "src/lib/zz-imported-star.ts": [
        'import { ALL } from "./zz-all";',
        'export const q = (db) => db.from("saved_property_reports").select(ALL);',
        "",
      ].join("\n"),
      "src/lib/zz-all.ts": 'export const ALL = "*";\n',
    };
    const refused = runInvariants({}, [], leaks);
    expect(refused.status).toBe(1);
    for (const path of Object.keys(leaks).filter((path) => path !== "src/lib/zz-all.ts")) {
      expect(refused.stderr).toContain(`${path} reads whole rows of saved_property_reports`);
    }
    expect(refused.stderr).not.toContain("src/lib/zz-all.ts reads");

    const allowed = runInvariants({}, [], {
      "src/lib/zz-columns.ts": [
        'import { SAVED_REPORT_COLUMNS as COLUMNS } from "@/lib/property-report/saved-report";',
        'export const a = (db) => db.from("saved_property_reports").select(COLUMNS);',
        'export const b = (db) => db.from("saved_property_reports").select("id,sale_id");',
        'export const c = (db) => db.from("saved_property_reports").delete().eq("id", 1);',
        '// db.from("saved_property_reports").select("*") : un commentaire ne compte pas.',
        "",
      ].join("\n"),
      "src/app/zz-relative.ts": [
        'import { SAVED_REPORT_COLUMNS } from "../lib/property-report/saved-report";',
        'export const q = (db) => db.from("saved_property_reports").select(SAVED_REPORT_COLUMNS);',
        "",
      ].join("\n"),
      "src/lib/zz.test.ts":
        'export const q = (db) => db.from("saved_property_reports").select("*");\n',
    });
    expect(allowed.stderr).toBe("");
    expect(allowed.status).toBe(0);
  });
});

describe("invariants de sécurité : pas de réparation de données dans une nouvelle migration", () => {
  it("refuse toute écriture de premier niveau, un bloc do qui écrit et l'appel d'une fonction du fichier qui écrit", () => {
    const refused = {
      "99990101000001_repair_update.sql": [
        "-- Réparation\nupdate public.auction_sales set city = btrim(city) where city <> btrim(city);\n",
        "update public.auction_sales set city = btrim(city)",
      ],
      "99990101000002_repair_with_delete.sql": [
        "with stale as (select id from public.user_alerts where false)\ndelete from public.user_alerts where id in (select id from stale);\n",
        "with stale as (select id from public.user_alerts where false",
      ],
      "99990101000003_repair_insert.sql": [
        "create table public.zz_values (id integer);\nINSERT INTO public.zz_values (id) values (1);\n",
        "insert into public.zz_values (id) values (1)",
      ],
      "99990101000004_repair_truncate.sql": [
        "truncate table public.user_alerts;",
        "truncate table public.user_alerts",
      ],
      "99990101000005_repair_merge.sql": [
        "merge into public.user_alerts target using public.user_alerts source on target.id = source.id when matched then update set updated_at = now();",
        "merge into public.user_alerts target",
      ],
      "99990101000006_repair_call.sql": ["call app_private.zz_fix();", "call app_private.zz_fix()"],
      "99990101000007_repair_copy.sql": [
        "copy public.user_alerts from stdin;",
        "copy public.user_alerts from stdin",
      ],
      "99990101000008_repair_explain.sql": [
        "explain analyze update public.user_alerts set updated_at = now();",
        "explain analyze update public.user_alerts",
      ],
      "99990101000009_repair_quoted.sql": [
        'update"public"."user_alerts" set updated_at = now();',
        'update"public"."user_alerts" set',
      ],
      "99990101000010_repair_after_escape.sql": [
        "select E'\\''; update public.user_alerts set updated_at = now(); select 'x';",
        "update public.user_alerts set updated_at = now()",
      ],
      "99990101000011_repair_dollar_identifier.sql": [
        "alter table public.zz_values add column zz$q$ integer; update public.zz_values set id = 1; alter table public.zz_values drop column zz$q$;",
        "update public.zz_values set id = 1",
      ],
      "99990101000012_repair_do.sql": [
        "do $$ begin update public.user_alerts set updated_at = now() where false; end $$;",
        "do $$ begin update public.user_alerts",
      ],
      "99990101000013_repair_called_function.sql": [
        "create or replace function app_private.zz_repair() returns void language plpgsql set search_path = '' as $f1$ begin delete from public.user_alerts where false; end; $f1$;\nselect app_private.zz_repair();",
        "select app_private.zz_repair()",
      ],
      "99990101000014_repair_performed_function.sql": [
        "create function app_private.zz_requeue() returns integer language sql set search_path = '' as 'update public.user_alerts set updated_at = now() where false returning 1';\ndo $$ begin perform app_private.zz_requeue(); end $$;",
        "do $$ begin perform app_private.zz_requeue()",
      ],
    };
    const result = runInvariants(
      Object.fromEntries(Object.entries(refused).map(([file, [sql]]) => [file, sql])),
    );
    expect(result.status).toBe(1);
    for (const [file, [, start]] of Object.entries(refused)) {
      // La sortie est du JSON : les guillemets d'un identifiant y sont échappés.
      const escaped = JSON.stringify(start).slice(1, -1);
      expect(result.stderr, file).toContain(`${file} changes rows at its top level (${escaped}`);
    }
    expect(result.stderr).toContain("a data repair goes to supabase/repairs/");
  });

  it("accepte l'écriture dans un corps de fonction non appelé, un commentaire, une chaîne, un garde ou une demande d'index", () => {
    const result = runInvariants({
      "99990101000000_schema_only.sql": `
-- update public.auction_sales set city = null;
/* delete from public.user_alerts; */
create or replace function app_private.zz_touch_alerts()
returns trigger
language plpgsql
set search_path = ''
as $f1$
begin
  update public.user_alerts set updated_at = now() where false;
  delete from public.user_alerts where false;
  return new;
end;
$f1$;
comment on function app_private.zz_touch_alerts() is 'insert into; update x set y; delete from z';
revoke all on function app_private.zz_touch_alerts() from public;
create trigger zz_touch after update on public.user_alerts for each row execute function app_private.zz_touch_alerts();
do $$
begin
  if not exists (select 1 from pg_catalog.pg_class where relname = 'user_alerts') then
    raise exception 'update public.user_alerts set x = 1';
  end if;
  drop function if exists app_private.zz_touch_alerts();
  insert into app_private.concurrent_index_operations (operation_key) values ('zz_do_index');
end;
$$;
select E'\\'' as escaped, 'delete from public.user_alerts' as text;
insert into app_private.concurrent_index_operations (operation_key) values ('zz_index');
`,
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("ne dispense que les migrations déjà écrites, nommées une par une", () => {
    const script = readFileSync(join(repo, "scripts/check-security-invariants.mjs"), "utf8");
    const allowed = script
      .slice(script.indexOf("DATA_CHANGE_MIGRATIONS_ALLOWED = new Set(["))
      .split("]);")[0]
      .match(/"[^"]+"/g)
      .map((entry) => entry.slice(1, -1));
    expect(allowed).toHaveLength(96);
    expect(allowed).toEqual([...new Set(allowed)].sort());
    expect(createHash("sha256").update(allowed.join("\n")).digest("hex")).toBe(ALLOWED_LIST_DIGEST);
  });
});

describe("invariants de sécurité : le score de complétude jamais publié par la recherche publique", () => {
  const lastDefinition = readFileSync(
    join(repo, "supabase/migrations/20270103200100_sale_partial_rights_in_catalogue.sql"),
    "utf8",
  );

  it("refuse une redéfinition de v3 ou v4 qui lit le score, et pas seulement le palier", () => {
    const tier = "coalesce(completeness.tier, 0)::smallint as completeness_tier";
    expect(lastDefinition).toContain(tier);
    const result = runInvariants({
      "99990101000000_search_reads_score.sql": lastDefinition.replace(
        tier,
        "completeness.score::smallint as completeness_tier",
      ),
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "99990101000000_search_reads_score.sql redefines the public search and publishes more than the completeness tier",
    );
  });
});

describe("invariants de sécurité : points détectés d'une vente débloquée, sans la source de l'annonce", () => {
  const migration = readFileSync(
    join(repo, "supabase/migrations/20270105001700_unlocked_sale_risks.sql"),
    "utf8",
  );
  const PROOF = "app_private.risk_proof_without_listing_source";
  const NOT_REVIEWED = "are not the reviewed ones";

  it.each([
    [
      "evidence_json servi brut",
      `${PROOF}(risk.value -> 'evidence_json')`,
      "risk.value -> 'evidence_json'",
      "does not pass evidence, evidence_json and each occurrence",
    ],
    [
      "un relevé servi brut",
      `${PROOF}(occurrence.value)`,
      "occurrence.value",
      "does not pass evidence, evidence_json and each occurrence",
    ],
    [
      "evidence servi brut",
      `'evidence', ${PROOF}(`,
      "'evidence', risk.value -> 'evidence', 'x', (",
      "does not pass evidence, evidence_json and each occurrence",
    ],
    [
      "les textes ne sont plus nettoyés",
      "app_private.text_without_listing_source(entry.value #>> '{}')",
      "(entry.value #>> '{}')",
      "does not clean the texts read in the listing",
    ],
    ["le nettoyage ne retire plus rien", "' ', 'gi'", "'\\&', 'gi'", NOT_REVIEWED],
    ["toute ligne vaut une pièce", ") then kept.proof", ") or true then kept.proof", NOT_REVIEWED],
    ["une clé de plus", "'decision', ", "'decision', 'detector', ", "are not the closed lists"],
    [
      "un type de plus",
      "'document', 'other'",
      "'document', 'listing', 'other'",
      "are not the closed lists",
    ],
    [
      "un droit donné à anon",
      "app_private.risks_without_listing_source(jsonb) to authenticated, service_role;",
      "app_private.risks_without_listing_source(jsonb) to authenticated, service_role, anon;",
      "opens the functions of the unlocked risks to anon",
    ],
    [
      "une colonne brute de plus",
      "    as sale_conditions,",
      "    as sale_conditions, r.risks as risks_raw,",
      "reads the risks outside risks_without_listing_source",
    ],
  ])("refuse la migration altérée : %s", (_name, from, to, message) => {
    expect(migration).toContain(from);
    const result = runInvariants({
      "99990101000000_unlocked_sale_risks.sql": migration.replace(from, () => to),
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(message);
  });

  it.each(["risks", "risk_proof"])("refuse que %s soit redéfinie sans projection", (name) => {
    const parameter = name === "risks" ? "p_risks" : "p_proof";
    const result = runInvariants({
      "99990101000000_raw.sql": `create or replace function app_private.${name}_without_listing_source(${parameter} jsonb)
returns jsonb language sql immutable security invoker set search_path = '' as $f$ select ${parameter} $f$;
`,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(NOT_REVIEWED);
  });

  it("refuse un droit donné à anon par une migration ultérieure", () => {
    const result = runInvariants({
      "99990101000000_grant.sql": `grant execute on function ${PROOF}(jsonb) to anon;\n`,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "99990101000000_grant.sql opens the functions of the unlocked risks to anon",
    );
  });
});

describe("invariants de sécurité : dossier du terrain gardé", () => {
  const route = "src/app/api/v1/sales/[id]/land-summary/route.ts";
  const photoRoute = "src/app/api/v1/sales/[id]/land-photo/route.ts";

  it("réserve la table à son magasin, le magasin au service, et le service à ses trois routes", () => {
    const result = runInvariants({}, [], {
      "src/lib/rogue-land-table.ts": 'export const table = "auction_sale_land_reports";\n',
      "src/lib/rogue-land-store.ts":
        'export { readStoredLandReport } from "@/lib/land-report-store.server";\n',
      "src/lib/rogue-land-service.ts":
        'export { openLandReport } from "@/lib/sale-land-report.server";\n',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "src/lib/rogue-land-table.ts names the private table auction_sale_land_reports",
    );
    expect(result.stderr).toContain(
      "src/lib/rogue-land-store.ts imports the land report store: only the land report service and its batch may",
    );
    expect(result.stderr).toContain(
      "src/lib/rogue-land-service.ts imports the land report service, which checks no right",
    );
  });

  it("refuse une route qui lit le dossier avant les droits ou la visibilité de la vente", () => {
    const source = readFileSync(join(repo, route), "utf8");
    for (const check of [
      "const { door } = await assertLandReportAccess(auth, id);",
      "await getSaleForDoor(auth, id, door);",
    ]) {
      expect(source).toContain(check);
      const result = runInvariants({}, [], { [route]: source.replace(check, "") });
      expect(result.status, check).toBe(1);
      expect(result.stderr).toContain(
        `${route} must check the session, the rights, then the visibility of the sale`,
      );
    }
  });

  it("refuse une photo servie sans contrôler la visibilité de la vente", () => {
    const source = readFileSync(join(repo, photoRoute), "utf8");
    const check = "await getSaleForDoor(auth, id, door);";
    expect(source).toContain(check);
    const result = runInvariants({}, [], { [photoRoute]: source.replace(check, "") });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`${photoRoute} must check the session, the rights`);
  });

  it("refuse un contrôle appelé sans être attendu", () => {
    const source = readFileSync(join(repo, route), "utf8");
    for (const [awaited, ignored] of [
      ["await requireSupabaseAuthContext(", "requireSupabaseAuthContext("],
      ["await assertLandReportAccess(", "assertLandReportAccess("],
      ["await getSaleForDoor(", "void getSaleForDoor("],
    ]) {
      expect(source).toContain(awaited);
      const result = runInvariants({}, [], { [route]: source.replace(awaited, ignored) });
      expect(result.status, ignored).toBe(1);
      expect(result.stderr).toContain(
        `${route} must check the session, the rights, then the visibility of the sale`,
      );
    }
  });

  it("refuse une vue ou une fonction qui lit la table", () => {
    for (const statement of [
      "create function public.zz_land() returns bigint language plpgsql security definer set search_path = '' as $f$ begin create temp table t (n int); return (select count(*) from public.auction_sale_land_reports); end $f$;",
      "create view public.zz_land with (security_invoker = true) as select * from public.auction_sale_land_reports;",
      "create or replace function public.zz_land() returns bigint language sql set search_path = '' as $f$ select count(*) from public.auction_sale_land_reports $f$;",
    ]) {
      const result = runInvariants({ "99990101000000_land.sql": `${statement}\n` });
      expect(result.status, statement).toBe(1);
      expect(result.stderr).toContain(
        "99990101000000_land.sql reads public.auction_sale_land_reports in a view or a function",
      );
    }
  });
});

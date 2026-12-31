import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const database = vi.hoisted(() => ({ client: {} as Record<string, unknown> }));

vi.mock("@/lib/billing-stripe", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/billing-stripe")>()),
  getStripe: () => ({}),
  findStripeCustomersOfAccount: async () => [],
}));
vi.mock("@/lib/send-tracked-email", () => ({ sendTrackedEmail: async () => ({ id: null }) }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: new Proxy({}, { get: (_, key) => Reflect.get(database.client, key) }),
}));

import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import {
  collectProfessionalData,
  eraseProfessionalData,
} from "@/lib/information-agent-professional-rights";
import { collectAccountData } from "@/lib/privacy-account-export";
import { runApprovedErasure } from "@/lib/privacy-erasure-approval";
import { followUpPrivacyRequests } from "@/lib/privacy-request-notifications";
import {
  CASCADED_ACCOUNT_TABLES,
  ERASURE_BLOCKING_REFERENCES,
  ERASURE_TABLES,
  executePrivacyErasure,
  getErasureGuardForRequest,
  RETAINED_PROOF_TABLES,
} from "./privacy-requests";

/**
 * Compare `ERASURE_TABLES` aux tables du schéma public qui ont une clé étrangère vers `auth.users`,
 * lues dans `supabase/migrations/`. Une table ajoutée avec une telle clé (`on delete cascade`) doit être
 * ajoutée à `ERASURE_TABLES` (suppression explicite, avec compte pour le journal d'effacement) ou
 * déclarée ici avec la raison pour laquelle la cascade suffit.
 */
const MIGRATIONS_DIR = join(process.cwd(), "supabase", "migrations");

/** Tables dont la seule suppression est la cascade depuis `auth.users`, volontairement. */
const CASCADE_ONLY: Readonly<Record<string, string>> = {
  api_rate_limit_buckets:
    "compteurs de limitation de débit (clé de bucket, horodatage) : aucun contenu du compte, expirés en continu",
  ...Object.fromEntries(
    CASCADED_ACCOUNT_TABLES.map(([table]) => [
      table,
      "part avec le compte, jamais avant (commentaire de CASCADED_ACCOUNT_TABLES)",
    ]),
  ),
};

/**
 * Colonnes `on delete set null` vers les comptes qui ne sont PAS effacées explicitement : la ligne reste,
 * détachée du compte. Chacune avec sa justification. Toute autre colonne `set null` doit figurer dans
 * `ERASURE_TABLES` (comme `sale_workspace_collaborators.collaborator_user_id`, l'invitation reçue).
 */
const ADMIN_ACTOR =
  "auteur d'une action d'administration (un compte administrateur n'est pas effacé depuis cet écran) ; la ligne appartient au registre qu'elle documente, pas au compte";
const ADMIN_ACTOR_COLUMNS = [
  "listing_publication_requests.reviewed_by",
  "referenced_lawyers.created_by",
  "information_agent_fact_candidates.reviewed_by",
  "information_agent_email_templates.created_by",
  "information_agent_email_templates.updated_by",
  "information_agent_email_templates.published_by",
  "catalogue_readiness_policy.updated_by",
  "auction_sale_readiness_history.override_by",
  "auction_sales.premium_readiness_override_by",
  "auction_fact_claims.resolution_actor_id",
  "auction_enrichment_jobs.requested_by",
  "information_agent_fact_publications.actor_id",
];
const RETAINED_SET_NULL: Readonly<Record<string, string>> = {
  "data_subject_requests.user_id": "preuve du traitement de la demande (5 ans après clôture)",
  "commercial_acceptances.user_id": "preuve contractuelle (10 ans), détachée du compte",
  ...Object.fromEntries(
    RETAINED_PROOF_TABLES.map(([table, column]) => [
      `${table}.${column}`,
      "preuve d'achat (10 ans après le paiement), détachée du compte",
    ]),
  ),
  "valuation_estimates.user_id":
    "trace détachée du compte, déjà retenue avant ce contrôle (commentaire de ERASURE_TABLES)",
  "auction_fact_claims.created_by":
    "pièce du registre d'une vente, immuable : la clé est prévue pour être vidée à la suppression du compte (created_by_redacted_at)",
  "information_agent_contacts.observed_by_user_id":
    "fiche d'un professionnel du registre des contacts de l'agent ; la colonne dit seulement qui a relevé l'adresse",
  ...Object.fromEntries(ADMIN_ACTOR_COLUMNS.map((key) => [key, ADMIN_ACTOR])),
};

type ForeignKey = { table: string; column: string; onDelete: string };

function stripComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//g, "").replace(/--[^\n]*/g, "");
}

/** Découpe un corps de table en éléments séparés par une virgule de premier niveau. */
function splitTopLevel(body: string): string[] {
  const items: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of body) {
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;
    if (char === "," && depth === 0) {
      items.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  if (current.trim()) items.push(current);
  return items;
}

function onDeleteOf(text: string): string {
  const match = /on\s+delete\s+(cascade|set\s+null|restrict|no\s+action)/i.exec(text);
  return match ? match[1].toLowerCase().replace(/\s+/g, " ") : "no action";
}

const TABLE_CONSTRAINT = /^\s*(constraint|foreign|primary|unique|check|exclude|like)\b/i;

/** Clés étrangères vers `auth.users` des tables du schéma public, leurs colonnes, et les fonctions du schéma. */
function readSchema(): {
  foreignKeys: ForeignKey[];
  tables: Set<string>;
  columns: Map<string, Set<string>>;
  functions: Set<string>;
} {
  const tables = new Set<string>();
  const columns = new Map<string, Set<string>>();
  const functions = new Set<string>();
  const columnsOf = (table: string) => {
    if (!columns.has(table)) columns.set(table, new Set());
    return columns.get(table)!;
  };
  const dropped = new Set<string>();
  const foreignKeys = new Map<string, ForeignKey>();
  const addKey = (table: string, column: string, text: string) =>
    foreignKeys.set(`${table}.${column}`, { table, column, onDelete: onDeleteOf(text) });

  for (const file of readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort()) {
    const sql = stripComments(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));

    const createTable = /create\s+table\s+(?:if\s+not\s+exists\s+)?(?:(\w+)\.)?"?(\w+)"?\s*\(/gi;
    for (let match = createTable.exec(sql); match; match = createTable.exec(sql)) {
      const schema = match[1] ?? "public";
      if (schema !== "public") continue;
      const table = match[2];
      tables.add(table);
      const start = match.index + match[0].length;
      let depth = 1;
      let end = start;
      while (end < sql.length && depth > 0) {
        if (sql[end] === "(") depth += 1;
        if (sql[end] === ")") depth -= 1;
        end += 1;
      }
      for (const item of splitTopLevel(sql.slice(start, end - 1))) {
        const column = /^\s*"?(\w+)"?\s+[a-z]/i.exec(item);
        if (column && !TABLE_CONSTRAINT.test(item)) columnsOf(table).add(column[1]);
        const inline = /references\s+auth\.users/i.test(item);
        if (inline && column && !TABLE_CONSTRAINT.test(item)) {
          addKey(table, column[1], item);
        }
        const table_constraint =
          /foreign\s+key\s*\(\s*"?(\w+)"?\s*\)\s*references\s+auth\.users/i.exec(item);
        if (table_constraint) addKey(table, table_constraint[1], item);
      }
    }

    const alterTable =
      /alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?(?:(\w+)\.)?"?(\w+)"?\s+([\s\S]*?);/gi;
    for (let match = alterTable.exec(sql); match; match = alterTable.exec(sql)) {
      if ((match[1] ?? "public") !== "public") continue;
      for (const item of splitTopLevel(match[3])) {
        const added = /^\s*add\s+(?:column\s+)?(?:if\s+not\s+exists\s+)?"?(\w+)"?\s+[a-z]/i.exec(
          item,
        );
        if (added && !TABLE_CONSTRAINT.test(item.replace(/^\s*add\s+/i, ""))) {
          columnsOf(match[2]).add(added[1]);
        }
        const removed = /^\s*drop\s+column\s+(?:if\s+exists\s+)?"?(\w+)"?/i.exec(item);
        if (removed) columnsOf(match[2]).delete(removed[1]);
        const renamed = /^\s*rename\s+column\s+"?(\w+)"?\s+to\s+"?(\w+)"?/i.exec(item);
        if (renamed) {
          columnsOf(match[2]).delete(renamed[1]);
          columnsOf(match[2]).add(renamed[2]);
        }
      }
      if (!/references\s+auth\.users/i.test(match[3])) continue;
      for (const item of splitTopLevel(match[3])) {
        const column =
          /add\s+column\s+(?:if\s+not\s+exists\s+)?"?(\w+)"?[\s\S]*?references\s+auth\.users/i.exec(
            item,
          );
        if (column) addKey(match[2], column[1], item);
        const constraint = /foreign\s+key\s*\(\s*"?(\w+)"?\s*\)\s*references\s+auth\.users/i.exec(
          item,
        );
        if (constraint) addKey(match[2], constraint[1], item);
      }
    }

    for (const [, name] of sql.matchAll(
      /create\s+(?:or\s+replace\s+)?function\s+public\.(\w+)\s*\(/gi,
    )) {
      functions.add(name);
    }

    const dropTable = /drop\s+table\s+(?:if\s+exists\s+)?(?:public\.)?"?(\w+)"?/gi;
    for (let match = dropTable.exec(sql); match; match = dropTable.exec(sql)) dropped.add(match[1]);
  }

  for (const table of dropped) tables.delete(table);
  return {
    foreignKeys: [...foreignKeys.values()].filter((key) => tables.has(key.table)),
    tables,
    columns,
    functions,
  };
}

const schema = readSchema();
const erased = new Set(ERASURE_TABLES.map(([table]) => table));

describe("ERASURE_TABLES face au schéma", () => {
  it("lit des clés étrangères vers auth.users dans les migrations", () => {
    // Garde-fou du lecteur : s'il ne trouve plus rien, les autres vérifications ne prouvent rien.
    expect(schema.foreignKeys.length).toBeGreaterThan(40);
    expect(schema.foreignKeys.some((key) => key.table === "user_favorites")).toBe(true);
  });

  it("n'a ni doublon ni table inconnue des migrations", () => {
    const keys = ERASURE_TABLES.map(([table, column]) => `${table}.${column}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(ERASURE_TABLES.filter(([table]) => !schema.tables.has(table))).toEqual([]);
  });

  it("couvre chaque colonne en cascade vers auth.users, sauf cascade seule déclarée", () => {
    const cascaded = schema.foreignKeys.filter((key) => key.onDelete === "cascade");
    const listed = new Set(ERASURE_TABLES.map(([table, column]) => `${table}.${column}`));
    const missing = cascaded
      .filter((key) => !listed.has(`${key.table}.${key.column}`) && !(key.table in CASCADE_ONLY))
      .map((key) => `${key.table}.${key.column}`);
    expect(missing).toEqual([]);
  });

  it("nomme chaque cascade seule déclarée : elle existe, et n'est pas déjà effacée explicitement", () => {
    for (const table of Object.keys(CASCADE_ONLY)) {
      expect(
        schema.foreignKeys.some((key) => key.table === table && key.onDelete === "cascade"),
      ).toBe(true);
      expect(erased.has(table)).toBe(false);
    }
  });

  it("cite les journaux de mesure et de rappels, liés au compte", () => {
    expect(ERASURE_TABLES).toContainEqual(["account_product_events", "user_id"]);
    expect(ERASURE_TABLES).toContainEqual(["sale_signal_feedback", "user_id"]);
    expect(ERASURE_TABLES).toContainEqual(["sale_reminder_dispatches", "user_id"]);
    expect(ERASURE_TABLES).toContainEqual(["weekly_digest_dispatches", "user_id"]);
    expect(ERASURE_TABLES).toContainEqual(["sale_result_dispatches", "user_id"]);
    expect(ERASURE_TABLES).toContainEqual(["launch_offer_end_notices", "user_id"]);
    expect(ERASURE_TABLES).toContainEqual(["launch_offer_end_notice_optouts", "user_id"]);
    expect(ERASURE_TABLES).toContainEqual(["onboarding_email_notices", "user_id"]);
    expect(ERASURE_TABLES).toContainEqual(["onboarding_email_optouts", "user_id"]);
    expect(ERASURE_TABLES).toContainEqual(["sale_completion_notices", "user_id"]);
    expect(ERASURE_TABLES).toContainEqual(["sale_completion_email_optouts", "user_id"]);
  });

  it("efface les données financières personnelles du compte : profil d'investisseur et bilan après adjudication", () => {
    expect(ERASURE_TABLES).toContainEqual(["user_investor_profiles", "user_id"]);
    expect(ERASURE_TABLES).toContainEqual(["user_followed_sale_snapshots", "user_id"]);
  });

  it("efface ou justifie chaque colonne `on delete set null` vers les comptes (M5)", () => {
    const listed = new Set(ERASURE_TABLES.map(([table, column]) => `${table}.${column}`));
    const unjustified = schema.foreignKeys
      .filter((key) => key.onDelete === "set null")
      .map((key) => `${key.table}.${key.column}`)
      .filter((key) => !listed.has(key) && !(key in RETAINED_SET_NULL));
    expect(unjustified).toEqual([]);
    expect(listed.has("sale_workspace_collaborators.collaborator_user_id")).toBe(true);
  });

  it("nomme chaque justification sur une colonne `set null` qui existe et n'est pas effacée", () => {
    const setNull = new Set(
      schema.foreignKeys
        .filter((key) => key.onDelete === "set null")
        .map((key) => `${key.table}.${key.column}`),
    );
    const listed = new Set(ERASURE_TABLES.map(([table, column]) => `${table}.${column}`));
    for (const key of Object.keys(RETAINED_SET_NULL)) {
      expect(setNull.has(key), key).toBe(true);
      expect(listed.has(key), key).toBe(false);
    }
  });

  it("chaque preuve gardée est purgée à terme par `purge_expired_billing_proofs`", () => {
    const start = "create or replace function public.purge_expired_billing_proofs(";
    const purge = readdirSync(MIGRATIONS_DIR)
      .filter((name) => name.endsWith(".sql"))
      .sort()
      .map((name) => stripComments(readFileSync(join(MIGRATIONS_DIR, name), "utf8")))
      .filter((sql) => sql.includes(start))
      .at(-1)!
      .split(start)[1]!
      .split("$function$;")[0]!;
    // Terme de la preuve : le seuil des 10 ans. Les achats jamais payés ont leur propre suppression.
    const purged = [...purge.matchAll(/delete from public\.(\w+) where \w+ <= v_threshold;/g)].map(
      (match) => match[1],
    );
    expect(purged.sort()).toEqual(RETAINED_PROOF_TABLES.map(([table]) => table).sort());
  });

  it("contrôle avant l'effacement chaque clé `restrict` ou `no action` vers les comptes (F2)", () => {
    const blocking = schema.foreignKeys
      .filter((key) => key.onDelete === "restrict" || key.onDelete === "no action")
      .map((key) => `${key.table}.${key.column}`)
      .sort();
    expect(
      ERASURE_BLOCKING_REFERENCES.map(([table, column]) => `${table}.${column}`).sort(),
    ).toEqual(blocking);
    expect(blocking).toContain("information_agent_cases.created_by");
  });

  it("donne les mêmes couples au test pgTAP des droits de `service_role`", () => {
    const sql = stripComments(
      readFileSync(
        join(process.cwd(), "supabase", "tests", "989_account_erasure_privileges.sql"),
        "utf8",
      ),
    );
    const cited = [...sql.matchAll(/\('(\w+)', '(\w+)', '(\w+)'\)/g)].map(([, ...row]) =>
      row.join(" "),
    );
    const listed = [
      ...ERASURE_TABLES.map(([table, column]) => `delete ${table} ${column}`),
      ...CASCADED_ACCOUNT_TABLES.map(([table, column]) => `cascade ${table} ${column}`),
      ...ERASURE_BLOCKING_REFERENCES.map(([table, column]) => `blocking ${table} ${column}`),
    ];
    expect(cited.sort()).toEqual(listed.sort());
  });
});

/**
 * Base qui refuse, comme PostgREST (400), une table, une colonne ou une fonction absente des migrations. Les
 * listes `ERASURE_TABLES` et voisines passent par un client sans types : seul cet essai voit une colonne fausse.
 */
describe("chaque lecture et écriture du parcours vise des colonnes qui existent", () => {
  const USER_ID = "11111111-1111-4111-8111-111111111111";
  const REQUEST_ID = "22222222-2222-4222-8222-222222222222";
  const EMAIL = "client@example.test";
  const auth = { userId: "admin", isAdmin: true } as unknown as SupabaseAuthContext;

  /** `table.colonne` demandées et absentes du schéma ; tables traversées, pour prouver que le parcours a lieu. */
  let unknown: string[];
  let visited: Set<string>;

  function strictDatabase(rows: Record<string, Record<string, unknown>>) {
    unknown = [];
    visited = new Set();
    const query = (table: string) => {
      visited.add(table);
      let failed = !schema.tables.has(table);
      if (failed) unknown.push(table);
      const check = (names: string[]) => {
        for (const name of names) {
          // `alias:colonne->clé` : la colonne seule.
          const column = name.trim().split("->")[0]!.split(":").at(-1)!;
          if (column === "*" || schema.columns.get(table)?.has(column)) continue;
          unknown.push(`${table}.${column}`);
          failed = true;
        }
      };
      const result = (data: unknown) =>
        failed
          ? { data: null, count: null, error: { code: "42703", message: "column does not exist" } }
          : { data, count: 0, error: null };
      let row: Record<string, unknown> | null = rows[table] ?? null;
      const builder: Record<string, unknown> = {
        select: (columns = "*") => (check(columns.split(",")), builder),
        update: (values: object) => (check(Object.keys(values)), builder),
        upsert: (values: object, options?: { onConflict?: string }) => {
          check([values].flat().flatMap((value) => Object.keys(value)));
          check(options?.onConflict?.split(",") ?? []);
          return builder;
        },
        delete: () => builder,
        limit: () => builder,
        range: () => builder,
        single: async () => result(row),
        maybeSingle: async () => result(row),
        then: (resolve: (value: unknown) => unknown) => resolve(result(row ? [row] : [])),
      };
      // « Les autres demandes du compte » : la demande simulée n'en fait pas partie.
      builder.neq = (column: string, value: unknown) => {
        check([column]);
        if (row?.[column] === value) row = null;
        return builder;
      };
      for (const filter of ["eq", "gt", "gte", "lt", "in", "is", "not", "ilike", "order"]) {
        builder[filter] = (column: string) => (check([column]), builder);
      }
      return builder;
    };
    database.client = {
      from: query,
      rpc: async (name: string) => {
        if (!schema.functions.has(name)) unknown.push(`${name}()`);
        return { data: 0, error: null };
      },
      storage: { from: () => ({ list: async () => ({ data: [], error: null }) }) },
      auth: {
        admin: {
          deleteUser: async () => ({ error: null }),
          getUserById: async () => ({ data: { user: { email: EMAIL } }, error: null }),
        },
      },
    };
  }

  const request = {
    id: REQUEST_ID,
    user_id: USER_ID,
    requester_email: EMAIL,
    request_type: "erasure",
    status: "in_review",
    identity_status: "verified",
    submitted_at: "2026-10-01T10:00:00.000Z",
    due_at: "2026-11-01T10:00:00.000Z",
    updated_at: "2026-10-02T10:00:00.000Z",
    metadata: {},
  };
  const profile = { user_role: "user" };

  it("lit les colonnes dans les migrations", () => {
    expect(schema.columns.get("user_favorites")).toContain("user_id");
    expect(schema.columns.get("adjudication_price_statistics_build_reviews")).not.toContain("id");
  });

  it("effacement par le bouton, et sa garde", async () => {
    strictDatabase({ data_subject_requests: request, user_profiles: profile });
    const input = { requestId: REQUEST_ID, confirmEmail: EMAIL };
    await getErasureGuardForRequest({ auth, requestId: REQUEST_ID });
    const failure = await executePrivacyErasure({ auth, input }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(unknown).toEqual([]);
    expect(failure).toBeNull();
    expect([...visited]).toEqual(
      expect.arrayContaining(
        [...ERASURE_TABLES, ...ERASURE_BLOCKING_REFERENCES].map(([table]) => table),
      ),
    );
  });

  it("effacement approuvé, avec ses contrôles, et suivi des emails", async () => {
    const now = new Date("2026-10-02T10:30:00.000Z");
    strictDatabase({
      data_subject_requests: {
        ...request,
        metadata: {
          erasure_approval: {
            status: "approved",
            approved_at: "2026-10-02T10:00:00.000Z",
            attempts: 0,
          },
        },
      },
      user_profiles: profile,
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await followUpPrivacyRequests(now);
    await runApprovedErasure(now);
    expect(unknown).toEqual([]);
    expect([...visited]).toEqual(
      expect.arrayContaining([
        "stripe_payment_lifecycle",
        "stripe_checkout_access_grants",
        "sale_unlock_purchases",
        "user_subscriptions",
        ...ERASURE_BLOCKING_REFERENCES.map(([table]) => table),
      ]),
    );
    warn.mockRestore();
  });

  it("export d'un compte", async () => {
    const dispatch = { sale_id: REQUEST_ID, payload: { currentValue: "withdrawn" } };
    strictDatabase({ sale_reminder_dispatches: dispatch, sale_result_dispatches: dispatch });
    await collectAccountData(USER_ID);
    expect(unknown).toEqual([]);
    expect([...visited]).toEqual(
      expect.arrayContaining(
        [...ERASURE_TABLES, ...CASCADED_ACCOUNT_TABLES, ...RETAINED_PROOF_TABLES].map(
          ([table]) => table,
        ),
      ),
    );
  });

  it("export et effacement d'un professionnel sans compte", async () => {
    strictDatabase({
      information_agent_cases: { id: "case" },
      information_agent_missions: { id: "mission", recipient_email: EMAIL },
      information_agent_messages: { id: "message", created_at: "2026-10-01T10:00:00.000Z" },
      information_agent_evidence_assets: { storage_bucket: "bucket", storage_path: "path" },
    });
    await collectProfessionalData(EMAIL);
    await eraseProfessionalData(EMAIL);
    expect(unknown).toEqual([]);
    expect(visited).toContain("sale_retention_storage_queue");
  });
});

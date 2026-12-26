import postgres from "postgres";
import { pathToFileURL } from "node:url";

import { retryTransientConnection } from "./lib/database-connection-retry.mjs";
import { resolvePostgresSslOptions } from "./lib/database-tls.mjs";
import { maskedDatabaseFailure } from "./lib/database-url-masking.mjs";

const operations = Object.freeze([
  Object.freeze({
    operationKey: "20261008102334:auction_sales_source_urls_gin_idx",
    schemaName: "public",
    tableName: "auction_sales",
    indexName: "auction_sales_source_urls_gin_idx",
    createSql:
      'create index concurrently if not exists "auction_sales_source_urls_gin_idx" on "public"."auction_sales" using gin ("source_urls")',
    accessMethod: "gin",
    keyColumns: ["source_urls"],
    expectedFragments: ["using gin", "auction_sales", "source_urls"],
  }),
  Object.freeze({
    operationKey: "20261008102334:auction_sales_postal_code_idx",
    schemaName: "public",
    tableName: "auction_sales",
    indexName: "auction_sales_postal_code_idx",
    createSql:
      'create index concurrently if not exists "auction_sales_postal_code_idx" on "public"."auction_sales" ("postal_code")',
    accessMethod: "btree",
    keyColumns: ["postal_code"],
    expectedFragments: ["auction_sales", "postal_code"],
  }),
  Object.freeze({
    operationKey: "20261008102334:auction_collection_items_run_source_url_idx",
    schemaName: "public",
    tableName: "auction_collection_items",
    indexName: "auction_collection_items_run_source_url_idx",
    createSql:
      'create index concurrently if not exists "auction_collection_items_run_source_url_idx" on "public"."auction_collection_items" ("run_id", "source_url")',
    accessMethod: "btree",
    keyColumns: ["run_id", "source_url"],
    expectedFragments: ["auction_collection_items", "run_id", "source_url"],
  }),
  Object.freeze({
    operationKey: "20261008102334:auction_collection_items_run_canonical_source_url_idx",
    schemaName: "public",
    tableName: "auction_collection_items",
    indexName: "auction_collection_items_run_canonical_source_url_idx",
    createSql:
      'create index concurrently if not exists "auction_collection_items_run_canonical_source_url_idx" on "public"."auction_collection_items" ("run_id", "canonical_source_url")',
    accessMethod: "btree",
    keyColumns: ["run_id", "canonical_source_url"],
    expectedFragments: ["auction_collection_items", "run_id", "canonical_source_url"],
  }),
  // Règle de pépite pepite-v1.2 (migration 20261109130000) : marché local par commune et type de logement.
  // dvf_transactions compte 6,26 millions de lignes.
  Object.freeze({
    operationKey: "20261109130000:dvf_transactions_insee_type_sale_date_idx",
    schemaName: "public",
    tableName: "dvf_transactions",
    indexName: "dvf_transactions_insee_type_sale_date_idx",
    createSql:
      'create index concurrently if not exists "dvf_transactions_insee_type_sale_date_idx" on "public"."dvf_transactions" ("insee_code", "property_type", "sale_date")',
    accessMethod: "btree",
    keyColumns: ["insee_code", "property_type", "sale_date"],
    expectedFragments: ["dvf_transactions", "insee_code", "property_type", "sale_date"],
  }),
  // Registre des pièces, lot R2a (migration 20261117100450). Deux index d'une forme que les opérations
  // précédentes n'avaient pas : `predicate` (index partiel), `expressions` (index sur une expression) et
  // `unique` sont comparés au catalogue, mot pour mot (pg_get_expr), en plus de la méthode et des colonnes.
  // Ventes qui tiennent ou mémorisent un champ : sert le contrôle quotidien et la lecture des valeurs d'annonce.
  Object.freeze({
    operationKey: "20261117100450:auction_sales_held_fields_idx",
    schemaName: "public",
    tableName: "auction_sales",
    indexName: "auction_sales_held_fields_idx",
    createSql:
      'create index concurrently if not exists "auction_sales_held_fields_idx" on "public"."auction_sales" ("id") where ("held_fields" is not null)',
    accessMethod: "btree",
    keyColumns: ["id"],
    predicate: "(held_fields IS NOT NULL)",
    expectedFragments: ["auction_sales", "held_fields is not null"],
  }),
  // Une observation par fait de l'agent d'information : index unique sur l'identifiant du fait porté par le
  // localisateur. Une colonne d'expression n'a pas de nom dans le catalogue : `keyColumns` est vide.
  Object.freeze({
    operationKey: "20261117100450:auction_fact_claims_agent_fact_key",
    schemaName: "public",
    tableName: "auction_fact_claims",
    indexName: "auction_fact_claims_agent_fact_key",
    createSql:
      'create unique index concurrently if not exists "auction_fact_claims_agent_fact_key" on "public"."auction_fact_claims" (("evidence_locator" ->> \'information_agent_fact_id\')) where ("evidence_locator" ? \'information_agent_fact_id\')',
    accessMethod: "btree",
    keyColumns: [],
    unique: true,
    expressions: "(evidence_locator ->> 'information_agent_fact_id'::text)",
    predicate: "(evidence_locator ? 'information_agent_fact_id'::text)",
    expectedFragments: ["unique", "auction_fact_claims", "information_agent_fact_id"],
  }),
  // Adresses de professionnels citées par une annonce (migration 20270104230100) : date de première collecte d'une
  // adresse, sans décompresser le raw_payload de toutes les ventes.
  // `statisticsTarget: 0` : les statistiques d'une colonne d'expression sont calculées à chaque analyse de la table, qui
  // décompresserait alors le raw_payload de toutes les ventes ; le plan garde l'index sans elles.
  Object.freeze({
    operationKey: "20270104230100:auction_sales_contact_addresses_idx",
    schemaName: "public",
    tableName: "auction_sales",
    indexName: "auction_sales_contact_addresses_idx",
    createSql:
      'create index concurrently if not exists "auction_sales_contact_addresses_idx" on "public"."auction_sales" using gin ("app_private"."information_agent_sale_addresses"("lawyer_contact", "description", "raw_payload"))',
    accessMethod: "gin",
    keyColumns: [],
    expressions:
      "app_private.information_agent_sale_addresses(lawyer_contact, description, raw_payload)",
    statisticsTarget: 0,
    expectedFragments: ["using gin", "auction_sales", "information_agent_sale_addresses"],
  }),
]);

function connectionUrl() {
  const value = String(
    process.env.SUPABASE_DB_URL ||
      process.env.POSTGRES_URL_NON_POOLING ||
      process.env.POSTGRES_URL ||
      "",
  ).trim();
  if (!value) {
    throw new Error("SUPABASE_DB_URL, POSTGRES_URL_NON_POOLING or POSTGRES_URL is required.");
  }
  return value;
}

function withSessionConnectionUrl(value) {
  const url = new URL(value);
  const isSupabasePooler = url.hostname.toLowerCase().endsWith(".pooler.supabase.com");
  if (isSupabasePooler) {
    // Supavisor transaction mode (6543) cannot safely run this operation;
    // force the session endpoint just as the migration runner does.
    url.port = "5432";
  } else if (url.port === "6543") {
    throw new Error(
      "A transaction-pooler port (6543) is not allowed for concurrent index operations.",
    );
  }
  return url.toString();
}

function errorText(error) {
  return String(error?.message || error || "unknown concurrent index operation error").slice(
    0,
    2000,
  );
}

function indexMatches(operation, index) {
  const normalized = String(index.index_def || "").toLowerCase();
  if (!operation.expectedFragments.every((fragment) => normalized.includes(fragment))) {
    return false;
  }
  // Un index partiel, sur une expression ou unique n'est accepté que si l'opération le déclare, et alors
  // seulement avec le prédicat et l'expression attendus, tels que le catalogue les imprime.
  const partialMatches = operation.predicate
    ? index.is_partial === true && index.predicate === operation.predicate
    : index.is_partial === false;
  const expressionsMatch = operation.expressions
    ? index.has_expressions === true && index.expressions === operation.expressions
    : index.has_expressions === false;
  return (
    index.access_method === operation.accessMethod &&
    JSON.stringify(index.key_columns || []) === JSON.stringify(operation.keyColumns) &&
    Boolean(index.is_unique) === Boolean(operation.unique) &&
    partialMatches &&
    expressionsMatch
  );
}

// Un index sert les lectures une fois sa construction finie : ni en cours, ni interrompue.
function indexUsable(index) {
  return Boolean(index?.indisvalid && index.indisready);
}

async function readIndex(sql, operation) {
  const rows = await sql`
    select relation.oid::bigint as oid,
           index_row.indisvalid,
           index_row.indisready,
           pg_catalog.pg_get_indexdef(relation.oid) as index_def,
           access_method.amname as access_method,
           coalesce(
             (
               select pg_catalog.array_agg(attribute.attname order by key_position.ordinality)
                 from unnest(index_row.indkey) with ordinality as key_position(attnum, ordinality)
                 left join pg_catalog.pg_attribute attribute
                   on attribute.attrelid = index_row.indrelid
                  and attribute.attnum = key_position.attnum
                where key_position.attnum > 0
             ),
             '{}'::text[]
           ) as key_columns,
           index_row.indpred is not null as is_partial,
           index_row.indexprs is not null as has_expressions,
           index_row.indisunique as is_unique,
           (
             select attribute.attstattarget
               from pg_catalog.pg_attribute attribute
              where attribute.attrelid = relation.oid
                and attribute.attnum = 1
           ) as statistics_target,
           pg_catalog.pg_get_expr(index_row.indpred, index_row.indrelid) as predicate,
           pg_catalog.pg_get_expr(index_row.indexprs, index_row.indrelid) as expressions
      from pg_catalog.pg_class relation
      join pg_catalog.pg_namespace namespace_row
        on namespace_row.oid = relation.relnamespace
      join pg_catalog.pg_index index_row
        on index_row.indexrelid = relation.oid
      join pg_catalog.pg_class table_relation
        on table_relation.oid = index_row.indrelid
      join pg_catalog.pg_namespace table_namespace
        on table_namespace.oid = table_relation.relnamespace
      join pg_catalog.pg_am access_method
        on access_method.oid = relation.relam
     where namespace_row.nspname = ${operation.schemaName}
       and relation.relname = ${operation.indexName}
       and relation.relkind = 'i'
       and table_namespace.nspname = ${operation.schemaName}
       and table_relation.relname = ${operation.tableName}
  `;
  return rows[0] || null;
}

async function setOperationState(sql, operation, status, lastError = null) {
  await sql`
    update app_private.concurrent_index_operations
       set status = ${status},
           applied_at = case when ${status} = 'applied' then coalesce(applied_at, statement_timestamp()) else applied_at end,
           last_error = ${lastError},
           updated_at = statement_timestamp()
     where operation_key = ${operation.operationKey}
  `;
}

// Ce que la base répond ne convient pas : à la différence d'une erreur de lecture, relire n'y change rien.
class IndexProblem extends Error {}

// Toutes les lignes enregistrées par les migrations (clé « horodatage:index ») : seules les opérations de la liste
// blanche ci-dessus sont exécutées, une ligne inconnue de la liste est ignorée.
async function readRegistry(sql) {
  const rows = await sql`
    select operation_key, schema_name, table_name, index_name, create_sql
      from app_private.concurrent_index_operations
     where operation_key ~ '^[0-9]{14}:[a-z0-9_]+$'
  `;
  return new Map(rows.map((row) => [String(row.operation_key), row]));
}

// L'index de l'opération tel que le catalogue le donne (null : absent), une fois sa demande et sa définition reconnues.
async function readExpectedIndex(sql, operation, row) {
  if (!row) throw new IndexProblem("operation row is missing");
  if (
    row.schema_name !== operation.schemaName ||
    row.table_name !== operation.tableName ||
    row.index_name !== operation.indexName ||
    row.create_sql !== operation.createSql
  ) {
    throw new IndexProblem(
      `Allowlist mismatch for ${operation.operationKey}; refusing to execute database-provided SQL.`,
    );
  }
  const existing = await readIndex(sql, operation);
  if (existing && !indexMatches(operation, existing)) {
    throw new IndexProblem(
      `Existing index ${operation.indexName} has an unexpected definition; it was not replaced.`,
    );
  }
  return existing;
}

// Le délai du rôle couperait une construction longue et laisserait un index invalide. Les deux réglages sont ceux de la
// session : ils sont posés avant chaque instruction, car une session coupée est rouverte sans eux.
async function runWithoutTimeouts(sql, statement) {
  await sql`set statement_timeout = 0`;
  await sql`set lock_timeout = 0`;
  // postgres.js sends this statement in autocommit mode. Do not wrap it in
  // sql.begin(): PostgreSQL rejects CREATE INDEX CONCURRENTLY in a transaction.
  await sql.unsafe(statement);
}

async function buildIndex(sql, operation, row) {
  const existing = await readExpectedIndex(sql, operation, row);

  if (existing && !indexUsable(existing)) {
    // A failed concurrent build can leave an invalid index behind. Dropping
    // only that allowlisted index concurrently makes a later retry safe.
    await runWithoutTimeouts(
      sql,
      `drop index concurrently if exists "${operation.schemaName.replaceAll('"', '""')}"."${operation.indexName.replaceAll('"', '""')}"`,
    );
  }

  await setOperationState(sql, operation, "running");
  if (!indexUsable(existing)) await runWithoutTimeouts(sql, operation.createSql);

  const verified = await readIndex(sql, operation);
  if (!indexUsable(verified) || !indexMatches(operation, verified)) {
    throw new IndexProblem(
      `Index ${operation.indexName} did not pass post-build catalog verification.`,
    );
  }
  if (
    operation.statisticsTarget !== undefined &&
    verified.statistics_target !== operation.statisticsTarget
  ) {
    await runWithoutTimeouts(
      sql,
      `alter index "${operation.schemaName}"."${operation.indexName}" alter column 1 set statistics ${operation.statisticsTarget}`,
    );
  }
  await setOperationState(sql, operation, "applied");
}

// Construit ce qui manque, un index après l'autre : l'échec de l'un n'arrête pas les suivants. Rend les échecs.
async function buildIndexes(sql, databaseUrl) {
  const failures = [];
  const registry = await retryTransientConnection(() => readRegistry(sql));
  for (const operation of operations) {
    try {
      await buildIndex(sql, operation, registry.get(operation.operationKey));
      console.log(`[concurrent-indexes] ${operation.indexName}: applied`);
    } catch (error) {
      const report = maskedDatabaseFailure(error, [databaseUrl]);
      failures.push(`${operation.operationKey}: ${report}`);
      try {
        // Private table: the raw text, for the diagnosis. The public log gets the masked report.
        await setOperationState(sql, operation, "failed", errorText(error));
      } catch (stateError) {
        failures.push(
          `${operation.operationKey}: failed-state update: ${maskedDatabaseFailure(stateError, [databaseUrl])}`,
        );
      }
      console.error(`[concurrent-indexes] ${operation.indexName}: ${report}`);
    }
  }
  return failures;
}

// Ne fait que lire. Rend les index attendus qui ne servent pas ; une erreur de lecture se propage.
async function findUnusableIndexes(sql) {
  const failures = [];
  const registry = await readRegistry(sql);
  for (const operation of operations) {
    try {
      const existing = await readExpectedIndex(
        sql,
        operation,
        registry.get(operation.operationKey),
      );
      if (!existing) throw new IndexProblem(`Index ${operation.indexName} is missing.`);
      if (!indexUsable(existing)) {
        throw new IndexProblem(
          `Index ${operation.indexName} is not usable: its build failed or is still running.`,
        );
      }
    } catch (error) {
      if (!(error instanceof IndexProblem)) throw error;
      failures.push(`${operation.operationKey}: ${error.message}`);
    }
  }
  return failures;
}

/**
 * Construit les index attendus qui manquent. Avec `--check`, ne fait que lire : échoue en nommant chaque index
 * attendu absent, inutilisable ou d'une autre définition (contrôle de release-production.yml avant une mise en ligne).
 */
async function runConcurrentIndexOperations({
  checkOnly = process.argv.includes("--check"),
  databaseUrl = connectionUrl(),
  clientFactory = postgres,
} = {}) {
  const sessionUrl = withSessionConnectionUrl(databaseUrl);
  let sql;
  let failures;
  try {
    sql = clientFactory(sessionUrl, {
      max: 1,
      // Sinon postgres.js ferme de lui-même une connexion après 30 à 60 minutes, durée qu'une construction peut dépasser.
      max_lifetime: null,
      connect_timeout: Number.parseInt(process.env.PGCONNECT_TIMEOUT || "60", 10),
      ssl: resolvePostgresSslOptions(sessionUrl),
    });
    failures = checkOnly
      ? await retryTransientConnection(() => findUnusableIndexes(sql))
      : await buildIndexes(sql, databaseUrl);
  } finally {
    if (sql) await sql.end({ timeout: 5 });
  }

  if (failures.length) {
    throw new Error(
      `Concurrent index ${checkOnly ? "check" : "operations"} failed:\n${failures.join("\n")}`,
    );
  }
  if (checkOnly) console.log(`[concurrent-indexes] ${operations.length} expected indexes ready.`);
}

async function main() {
  const databaseUrl = connectionUrl();
  try {
    await runConcurrentIndexOperations({ databaseUrl });
  } catch (error) {
    console.error(`[concurrent-indexes] ${maskedDatabaseFailure(error, [databaseUrl])}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await main();
}

export { indexMatches, main, operations, runConcurrentIndexOperations, withSessionConnectionUrl };

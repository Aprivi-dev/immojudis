import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  indexMatches,
  main,
  operations,
  runConcurrentIndexOperations,
  withSessionConnectionUrl,
} from "./apply-supabase-concurrent-index-operations.mjs";
import {
  LEAK_ADDRESS,
  LEAK_HOST,
  LEAK_PASSWORD,
  LEAK_USER,
  closedPort,
  expectMasked,
  localDatabaseUrl,
  runScript,
  withEnvironment,
  withPasswordRefusingServer,
} from "./database-test-harness.mjs";

// The client that `main` creates: each test sets the factory it needs.
const postgresClient = vi.hoisted(() => ({ factory: null }));
vi.mock("postgres", () => ({ default: (...args) => postgresClient.factory(...args) }));

describe("Supabase concurrent index operation allowlist", () => {
  it("keeps exactly the four reviewed hot-path operations, the DVF commune market one, the two of the fact registry and the listing addresses one", () => {
    expect(operations.map((operation) => operation.indexName)).toEqual([
      "auction_sales_source_urls_gin_idx",
      "auction_sales_postal_code_idx",
      "auction_collection_items_run_source_url_idx",
      "auction_collection_items_run_canonical_source_url_idx",
      "dvf_transactions_insee_type_sale_date_idx",
      "auction_sales_held_fields_idx",
      "auction_fact_claims_agent_fact_key",
      "auction_sales_contact_addresses_idx",
    ]);
    expect(
      operations.every((operation) =>
        /^create (?:unique )?index concurrently if not exists "/.test(operation.createSql),
      ),
    ).toBe(true);
    // Seule l'opération qui se déclare unique crée un index unique.
    expect(
      operations.filter((operation) => operation.createSql.startsWith("create unique index")),
    ).toEqual(operations.filter((operation) => operation.unique === true));
  });

  describe("fact registry indexes (partial, expression, unique)", () => {
    const heldFields = operations.find(
      (item) => item.indexName === "auction_sales_held_fields_idx",
    );
    const agentFact = operations.find(
      (item) => item.indexName === "auction_fact_claims_agent_fact_key",
    );
    const heldFieldsCatalog = {
      index_def:
        "CREATE INDEX auction_sales_held_fields_idx ON public.auction_sales USING btree (id) WHERE (held_fields IS NOT NULL)",
      access_method: "btree",
      key_columns: ["id"],
      is_partial: true,
      has_expressions: false,
      is_unique: false,
      predicate: "(held_fields IS NOT NULL)",
      expressions: null,
    };
    const agentFactCatalog = {
      index_def:
        "CREATE UNIQUE INDEX auction_fact_claims_agent_fact_key ON public.auction_fact_claims USING btree (((evidence_locator ->> 'information_agent_fact_id'::text))) WHERE (evidence_locator ? 'information_agent_fact_id'::text)",
      access_method: "btree",
      key_columns: [],
      is_partial: true,
      has_expressions: true,
      is_unique: true,
      predicate: "(evidence_locator ? 'information_agent_fact_id'::text)",
      expressions: "(evidence_locator ->> 'information_agent_fact_id'::text)",
    };

    it("registers them under the key of their migration, with the reviewed SQL", () => {
      expect(heldFields.operationKey).toBe("20261117100450:auction_sales_held_fields_idx");
      expect(heldFields.createSql).toBe(
        'create index concurrently if not exists "auction_sales_held_fields_idx" on "public"."auction_sales" ("id") where ("held_fields" is not null)',
      );
      expect(agentFact.operationKey).toBe("20261117100450:auction_fact_claims_agent_fact_key");
      expect(agentFact.createSql).toBe(
        'create unique index concurrently if not exists "auction_fact_claims_agent_fact_key" on "public"."auction_fact_claims" (("evidence_locator" ->> \'information_agent_fact_id\')) where ("evidence_locator" ? \'information_agent_fact_id\')',
      );
    });

    it("accepts the exact catalog definition of each index", () => {
      expect(indexMatches(heldFields, heldFieldsCatalog)).toBe(true);
      expect(indexMatches(agentFact, agentFactCatalog)).toBe(true);
    });

    it.each([
      ["not partial", { is_partial: false, predicate: null }],
      ["another predicate", { predicate: "(held_fields IS NULL)" }],
      ["unique", { is_unique: true }],
      ["on an expression", { has_expressions: true, expressions: "(lower(id::text))" }],
      ["on another column", { key_columns: ["source_url"] }],
    ])("rejects a held_fields index that is %s", (_label, change) => {
      expect(indexMatches(heldFields, { ...heldFieldsCatalog, ...change })).toBe(false);
    });

    it.each([
      ["not unique", { is_unique: false }],
      ["not partial", { is_partial: false, predicate: null }],
      ["on another predicate", { predicate: "(evidence_locator ? 'case_id'::text)" }],
      ["on another expression", { expressions: "(evidence_locator ->> 'case_id'::text)" }],
      ["on a plain column", { has_expressions: false, expressions: null, key_columns: ["id"] }],
    ])("rejects an agent-fact index that is %s", (_label, change) => {
      expect(indexMatches(agentFact, { ...agentFactCatalog, ...change })).toBe(false);
    });

    it("still refuses a partial, expression or unique index for the earlier operations", () => {
      const [, postalCode] = operations;
      const catalog = {
        index_def:
          "CREATE INDEX auction_sales_postal_code_idx ON public.auction_sales USING btree (postal_code)",
        access_method: "btree",
        key_columns: ["postal_code"],
        is_partial: false,
        has_expressions: false,
        is_unique: false,
      };
      expect(indexMatches(postalCode, catalog)).toBe(true);
      expect(indexMatches(postalCode, { ...catalog, is_unique: true })).toBe(false);
      expect(
        indexMatches(postalCode, {
          ...catalog,
          is_partial: true,
          predicate: "(postal_code IS NOT NULL)",
        }),
      ).toBe(false);
    });
  });

  it("accepts only the exact listing addresses index", () => {
    const operation = operations.find(
      (item) => item.indexName === "auction_sales_contact_addresses_idx",
    );
    const expressions =
      "app_private.information_agent_sale_addresses(lawyer_contact, description, raw_payload)";
    const catalog = {
      index_def: `CREATE INDEX auction_sales_contact_addresses_idx ON public.auction_sales USING gin (${expressions})`,
      access_method: "gin",
      key_columns: [],
      is_partial: false,
      has_expressions: true,
      is_unique: false,
      predicate: null,
      expressions,
    };
    expect(indexMatches(operation, catalog)).toBe(true);
    for (const change of [
      { access_method: "btree" },
      { is_partial: true, predicate: "(status = 'upcoming'::text)" },
      { expressions: expressions.replace("description, ", "") },
    ]) {
      expect(indexMatches(operation, { ...catalog, ...change })).toBe(false);
    }
  });

  it("accepts only exact catalog definitions for the reviewed operation", () => {
    const [operation] = operations;
    expect(
      indexMatches(operation, {
        index_def:
          "CREATE INDEX auction_sales_source_urls_gin_idx ON public.auction_sales USING gin (source_urls)",
        access_method: "gin",
        key_columns: ["source_urls"],
        is_partial: false,
        has_expressions: false,
      }),
    ).toBe(true);
    expect(
      indexMatches(operation, {
        index_def:
          "CREATE INDEX auction_sales_source_urls_gin_idx ON public.auction_sales (postal_code)",
        access_method: "btree",
        key_columns: ["postal_code"],
        is_partial: false,
        has_expressions: false,
      }),
    ).toBe(false);
  });

  it("accepts only the exact (insee_code, property_type, sale_date) index for the DVF commune market", () => {
    const operation = operations.find(
      (item) => item.indexName === "dvf_transactions_insee_type_sale_date_idx",
    );
    expect(operation.operationKey).toBe("20261109130000:dvf_transactions_insee_type_sale_date_idx");
    expect(operation.createSql).toContain('"public"."dvf_transactions"');
    const catalog = (keyColumns) => ({
      index_def: `CREATE INDEX dvf_transactions_insee_type_sale_date_idx ON public.dvf_transactions USING btree (${keyColumns.join(", ")})`,
      access_method: "btree",
      key_columns: keyColumns,
      is_partial: false,
      has_expressions: false,
    });
    expect(indexMatches(operation, catalog(["insee_code", "property_type", "sale_date"]))).toBe(
      true,
    );
    expect(indexMatches(operation, catalog(["property_type", "insee_code", "sale_date"]))).toBe(
      false,
    );
    expect(indexMatches(operation, catalog(["insee_code", "sale_date"]))).toBe(false);
  });

  it("reads every registered operation but runs only the allowlisted ones", async () => {
    const queries = [];
    const clientFactory = () => {
      const sql = (strings) => {
        queries.push(strings.join("?"));
        return Promise.resolve([
          {
            operation_key: "20990101000000:unknown_idx",
            schema_name: "public",
            table_name: "t",
            index_name: "unknown_idx",
            create_sql: "drop table public.auction_sales",
          },
        ]);
      };
      sql.unsafe = () => Promise.reject(new Error("no SQL may be executed from a database row"));
      sql.end = async () => {};
      return sql;
    };
    await withEnvironment({ POSTGRES_SSL: undefined }, async () => {
      // Aucune ligne enregistrée ne correspond à la liste blanche : chaque opération est signalée manquante, et le
      // SQL de la ligne inconnue n'est jamais exécuté.
      await expect(
        runConcurrentIndexOperations({
          databaseUrl: "postgres://user:password@127.0.0.1:5432/postgres",
          clientFactory,
        }),
      ).rejects.toThrow("operation row is missing");
    });
    const registryRead = queries.find((query) => query.includes("operation_key ~"));
    expect(registryRead).toContain("operation_key ~ '^[0-9]{14}:");
    expect(registryRead).not.toContain("like '20261008102334:%'");
  });

  // Base de remplacement : garde chaque instruction dans l'ordre ; un index existe une fois construit.
  // `states` : état du catalogue d'un index, au lieu de celui d'une construction finie.
  function buildingClient(statements, built = new Map(), states = {}) {
    const catalog = (operation) => ({
      indisvalid: true,
      indisready: true,
      index_def: operation.expectedFragments.join(" "),
      access_method: operation.accessMethod,
      key_columns: operation.keyColumns,
      is_partial: Boolean(operation.predicate),
      has_expressions: Boolean(operation.expressions),
      is_unique: Boolean(operation.unique),
      predicate: operation.predicate ?? null,
      expressions: operation.expressions ?? null,
      statistics_target: built.get(operation.indexName),
      ...states[operation.indexName],
    });
    return () => {
      const sql = async (strings, ...values) => {
        const text = strings.join("?").trim();
        statements.push(text);
        if (text.includes("from app_private.concurrent_index_operations")) {
          return operations.map((operation) => ({
            operation_key: operation.operationKey,
            schema_name: operation.schemaName,
            table_name: operation.tableName,
            index_name: operation.indexName,
            create_sql: operation.createSql,
          }));
        }
        const read = operations.find((operation) => values.includes(operation.indexName));
        return read && built.has(read.indexName) ? [catalog(read)] : [];
      };
      sql.unsafe = async (statement) => {
        statements.push(statement);
        const created = operations.find((operation) => operation.createSql === statement);
        if (created) built.set(created.indexName, -1);
        const altered = operations.find((operation) =>
          statement.startsWith(`alter index "public"."${operation.indexName}"`),
        );
        if (altered) built.set(altered.indexName, 0);
      };
      sql.end = async () => {};
      return sql;
    };
  }
  const run = (clientFactory, { checkOnly = false } = {}) =>
    withEnvironment({ POSTGRES_SSL: undefined }, () =>
      runConcurrentIndexOperations({
        checkOnly,
        databaseUrl: "postgres://user:password@127.0.0.1:5432/postgres",
        clientFactory,
      }),
    );

  it("builds without the timeouts of the role, even when the session is cut between two indexes", async () => {
    const built = new Map([["auction_sales_postal_code_idx", 0]]);
    const connect = buildingClient([], built, {
      auction_sales_postal_code_idx: { indisvalid: false },
    });
    const sessions = [];
    const executed = [];
    const clientFactory = () => {
      const client = connect();
      let timeouts = {};
      const sql = (strings, ...values) => {
        const setting = /^set (\w+) = 0$/.exec(strings.join("?").trim());
        if (setting) timeouts[setting[1]] = 0;
        // Toute lecture ou mise à jour se fait dans une session rouverte, sans les réglages précédents.
        else timeouts = {};
        return client(strings, ...values);
      };
      sql.unsafe = (statement) => {
        executed.push(statement.split(" ")[0]);
        sessions.push({ ...timeouts });
        return client.unsafe(statement);
      };
      sql.end = client.end;
      return sql;
    };
    // L'index invalide du catalogue de remplacement le reste après sa reconstruction.
    await expect(run(clientFactory)).rejects.toThrow("did not pass post-build");
    expect(executed.filter((verb) => verb === "create")).toHaveLength(operations.length);
    expect(executed).toEqual(expect.arrayContaining(["drop", "alter"]));
    expect(sessions).toEqual(executed.map(() => ({ statement_timeout: 0, lock_timeout: 0 })));
  });

  it("never sends a build again after a cut connection", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const statements = [];
    const connect = buildingClient(statements);
    const clientFactory = () => {
      const client = connect();
      return Object.assign((...args) => client(...args), {
        end: client.end,
        unsafe: async (statement) => {
          await client.unsafe(statement);
          if (statement === operations[0].createSql) {
            throw Object.assign(new Error("write CONNECTION_CLOSED"), {
              code: "CONNECTION_CLOSED",
            });
          }
        },
      });
    };
    await withEnvironment({ SUPABASE_MIGRATION_CONNECT_RETRIES: "3" }, () =>
      expect(run(clientFactory)).rejects.toThrow("CONNECTION_CLOSED"),
    );
    for (const { createSql } of operations) {
      expect(statements.filter((statement) => statement === createSql)).toHaveLength(1);
    }
    vi.restoreAllMocks();
  });

  it("turns the statistics off for the listing addresses index only, once, after its build", async () => {
    const statements = [];
    const built = new Map();
    const alters = () => statements.filter((statement) => statement.startsWith("alter "));
    await run(buildingClient(statements, built));
    expect(alters()).toEqual([
      'alter index "public"."auction_sales_contact_addresses_idx" alter column 1 set statistics 0',
    ]);
    expect(statements.indexOf(alters()[0])).toBeGreaterThan(
      statements.findIndex((statement) => statement.includes("information_agent_sale_addresses")),
    );
    await run(buildingClient(statements, built));
    expect(alters()).toHaveLength(1);
  });

  it("rejects a matching table with the wrong composite-column order", () => {
    const [, , operation] = operations;
    expect(
      indexMatches(operation, {
        index_def:
          "CREATE INDEX auction_collection_items_run_source_url_idx ON public.auction_collection_items (source_url, run_id)",
        access_method: "btree",
        key_columns: ["source_url", "run_id"],
        is_partial: false,
        has_expressions: false,
      }),
    ).toBe(false);
  });

  it("normalizes Supabase transaction-pooler URLs to the session port", () => {
    expect(
      new URL(
        withSessionConnectionUrl(
          "postgres://user:password@aws-0-eu-west-1.pooler.supabase.com:6543/postgres",
        ),
      ).port,
    ).toBe("5432");
    expect(() =>
      withSessionConnectionUrl("postgres://user:password@db.example:6543/postgres"),
    ).toThrow("transaction-pooler");
  });

  describe("--check, before a release", () => {
    const everyIndexBuilt = () => new Map(operations.map(({ indexName }) => [indexName, -1]));
    const check = (clientFactory) => run(clientFactory, { checkOnly: true });

    beforeEach(() => {
      vi.spyOn(console, "log").mockImplementation(() => {});
      vi.spyOn(console, "error").mockImplementation(() => {});
      vi.spyOn(console, "warn").mockImplementation(() => {});
    });
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it("passes when every index is built, and only reads the database", async () => {
      const statements = [];
      await check(buildingClient(statements, everyIndexBuilt()));
      expect(statements).toHaveLength(operations.length + 1);
      expect(statements.every((statement) => statement.startsWith("select "))).toBe(true);
    });

    it("names a missing index, and only that one", async () => {
      const statements = [];
      const built = everyIndexBuilt();
      built.delete("auction_sales_postal_code_idx");
      const failure = await check(buildingClient(statements, built)).catch((error) => error);
      expect(failure.message).toContain("Index auction_sales_postal_code_idx is missing.");
      expect(failure.message.trim().split("\n")).toHaveLength(2);
      expect(statements.every((statement) => statement.startsWith("select "))).toBe(true);
    });

    it.each([
      ["invalid", { indisvalid: false }],
      ["being built", { indisvalid: false, indisready: false }],
      ["not ready", { indisready: false }],
    ])("names an index that is %s, and leaves it as it is", async (_label, state) => {
      const statements = [];
      const states = { auction_sales_postal_code_idx: state };
      await expect(check(buildingClient(statements, everyIndexBuilt(), states))).rejects.toThrow(
        "Index auction_sales_postal_code_idx is not usable",
      );
      expect(statements.every((statement) => statement.startsWith("select "))).toBe(true);
    });

    it("refuses an index of the right name with another definition", async () => {
      const states = { auction_sales_postal_code_idx: { key_columns: ["city"] } };
      await expect(check(buildingClient([], everyIndexBuilt(), states))).rejects.toThrow(
        "auction_sales_postal_code_idx has an unexpected definition",
      );
    });

    it("names an operation that no migration registered, or registered with another SQL", async () => {
      const connect = buildingClient([], everyIndexBuilt());
      const clientFactory = () => {
        const client = connect();
        const sql = async (strings, ...values) => {
          const rows = await client(strings, ...values);
          if (!strings.join("").includes("from app_private.concurrent_index_operations"))
            return rows;
          return rows.slice(1).map((row, index) => (index ? row : { ...row, create_sql: "other" }));
        };
        return Object.assign(sql, { end: client.end });
      };
      const failure = await check(clientFactory).catch((error) => error);
      expect(failure.message.split("\n").slice(1)).toEqual([
        `${operations[0].operationKey}: operation row is missing`,
        expect.stringContaining(`Allowlist mismatch for ${operations[1].operationKey}`),
      ]);
    });

    // `failures` queries fail as when the database restarts, once `answered` have been answered.
    const restartingClient = (failures, { code = "57P03", answered = 0 } = {}) => {
      const calls = { failed: 0, answered: 0 };
      const connect = () => {
        const client = buildingClient([], everyIndexBuilt())();
        const sql = (...args) => {
          if (calls.answered < answered || calls.failed >= failures) {
            calls.answered += 1;
            return client(...args);
          }
          calls.failed += 1;
          return Promise.reject(Object.assign(new Error("starting up"), { code }));
        };
        return Object.assign(sql, { unsafe: client.unsafe, end: client.end });
      };
      return { calls, connect };
    };
    const retrying = (callback) =>
      withEnvironment(
        { SUPABASE_MIGRATION_CONNECT_RETRIES: "3", SUPABASE_MIGRATION_RETRY_DELAY: "5" },
        callback,
      );

    it.each([
      "53300",
      "57P01",
      "57P03",
      "EAI_AGAIN",
      "ECONNREFUSED",
      "ECONNRESET",
      "ETIMEDOUT",
      "CONNECT_TIMEOUT",
      "CONNECTION_CLOSED",
    ])("waits out a short outage of the database (%s)", async (code) => {
      vi.useFakeTimers();
      const { calls, connect } = restartingClient(2, { code });
      const done = retrying(() => check(connect));
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(done).resolves.toBeUndefined();
      expect(calls.failed).toBe(2);
    });

    it("starts the whole check again when the connection is cut between two indexes", async () => {
      vi.useFakeTimers();
      const { calls, connect } = restartingClient(1, { code: "CONNECTION_CLOSED", answered: 3 });
      const done = retrying(() => check(connect));
      await vi.advanceTimersByTimeAsync(5_000);
      await expect(done).resolves.toBeUndefined();
      expect(calls).toEqual({ failed: 1, answered: 3 + operations.length + 1 });
    });

    it("does not wait after an error that a new connection would not fix", async () => {
      const { calls, connect } = restartingClient(Infinity, { code: "42501" });
      await expect(retrying(() => check(connect))).rejects.toThrow("starting up");
      expect(calls.failed).toBe(1);
    });

    it("fails when the database stays unreachable", async () => {
      const { connect } = restartingClient(Infinity);
      await expect(check(connect)).rejects.toThrow("starting up");
    });
  });

  it("drops and builds again an index left invalid by a failed build", async () => {
    const statements = [];
    const built = new Map(operations.map(({ indexName }) => [indexName, 0]));
    const states = { auction_sales_postal_code_idx: { indisvalid: false } };
    // Le catalogue de remplacement garde l'index invalide : la vérification finale échoue, l'ordre des
    // instructions est ce que le test regarde.
    await expect(run(buildingClient(statements, built, states))).rejects.toThrow(
      "auction_sales_postal_code_idx did not pass post-build catalog verification",
    );
    const drop = statements.indexOf(
      'drop index concurrently if exists "public"."auction_sales_postal_code_idx"',
    );
    const create = statements.findIndex((statement) =>
      statement.startsWith(
        'create index concurrently if not exists "auction_sales_postal_code_idx"',
      ),
    );
    expect(drop).toBeGreaterThan(-1);
    expect(create).toBeGreaterThan(drop);
  });

  it("closes the pool when the initial history query fails", async () => {
    let closed = 0;
    let receivedOptions;
    const clientFactory = (_url, options) => {
      receivedOptions = options;
      const sql = () => Promise.reject(new Error("history query failed"));
      sql.end = async () => {
        closed += 1;
      };
      return sql;
    };

    await withEnvironment({ POSTGRES_SSL: undefined }, async () => {
      await expect(
        runConcurrentIndexOperations({
          databaseUrl: "postgres://user:password@127.0.0.1:5432/postgres",
          clientFactory,
        }),
      ).rejects.toThrow("history query failed");
    });
    expect(closed).toBe(1);
    expect(receivedOptions.ssl).toEqual({ rejectUnauthorized: true });
    // A long build must not have its connection recycled by the client.
    expect(receivedOptions.max_lifetime).toBeNull();
  });
});

describe("Supabase concurrent index connection failures", () => {
  const script = new URL("./apply-supabase-concurrent-index-operations.mjs", import.meta.url)
    .pathname;
  const run = (databaseUrl, env = {}) =>
    runScript(script, ["--check"], { SUPABASE_DB_URL: databaseUrl, ...env });

  it("masks the address of a refused connection and keeps its code", async () => {
    const port = await closedPort();
    expectMasked(await run(localDatabaseUrl(port)), "ECONNREFUSED", `port=${port}`);
  }, 20000);

  it("masks the user that the server quotes when it refuses the password", async () => {
    await withPasswordRefusingServer(async (port) =>
      expectMasked(
        await run(localDatabaseUrl(port), { POSTGRES_SSL: "disable" }),
        "PostgresError: password authentication failed for user",
        "code=28P01",
      ),
    );
  }, 20000);
});

describe("Supabase concurrent index operation failures", () => {
  const databaseUrl = `postgresql://${LEAK_USER}:${LEAK_PASSWORD}@${LEAK_HOST}:5432/postgres`;
  const readError = `connect ETIMEDOUT ${LEAK_ADDRESS}:5432`;

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = undefined;
  });

  // The registry rows match the allowlist; every index read and every state update then fails with a
  // network error that quotes the host or the address.
  function failingIndexClient(calls) {
    return () => {
      const sql = (strings, ...values) => {
        const text = strings.join("?");
        if (text.startsWith("set ")) return Promise.resolve([]);
        if (text.includes("from app_private.concurrent_index_operations")) {
          return Promise.resolve(
            operations.map((operation) => ({
              operation_key: operation.operationKey,
              schema_name: operation.schemaName,
              table_name: operation.tableName,
              index_name: operation.indexName,
              create_sql: operation.createSql,
            })),
          );
        }
        if (text.includes("update app_private.concurrent_index_operations")) {
          calls.updates.push(values);
          return Promise.reject(
            Object.assign(new Error(`getaddrinfo EAI_AGAIN ${LEAK_HOST}`), { code: "EAI_AGAIN" }),
          );
        }
        calls.reads += 1;
        return Promise.reject(
          Object.assign(new Error(readError), {
            code: "ETIMEDOUT",
            address: LEAK_ADDRESS,
            port: 5432,
          }),
        );
      };
      sql.unsafe = () => Promise.reject(new Error("no index may be built after a failed read"));
      sql.end = async () => {
        calls.closed += 1;
      };
      return sql;
    };
  }

  it("logs a masked report per operation, keeps the raw text in the registry and goes on", async () => {
    const calls = { reads: 0, updates: [], closed: 0 };
    postgresClient.factory = failingIndexClient(calls);
    vi.stubEnv("SUPABASE_DB_URL", databaseUrl);
    vi.stubEnv("POSTGRES_SSL", "");
    const logged = [];
    vi.spyOn(console, "error").mockImplementation((line) => logged.push(String(line)));
    vi.spyOn(console, "log").mockImplementation(() => {});

    await main();

    expect(process.exitCode).toBe(1);
    expect(calls.reads).toBe(operations.length);
    expect(calls.closed).toBe(1);
    // The private registry gets the raw message of each failed read.
    expect(calls.updates.map((values) => values.includes(readError))).toEqual(
      operations.map(() => true),
    );
    // One line per operation, then the final report: all masked, codes kept.
    expect(logged).toHaveLength(operations.length + 1);
    expect(logged.at(-1)).toContain("Concurrent index operations failed");
    expect(logged.at(-1)).toContain("failed-state update: Error: getaddrinfo EAI_AGAIN [masqué]");
    for (const line of logged) {
      for (const part of [LEAK_HOST, LEAK_ADDRESS, LEAK_USER, LEAK_PASSWORD])
        expect(line).not.toContain(part);
      expect(line).toContain("ETIMEDOUT");
    }
  });
});

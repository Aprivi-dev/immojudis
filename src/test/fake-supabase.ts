import { randomUUID } from "node:crypto";

/**
 * Faux client Supabase en mémoire pour les tests de route des données personnelles.
 *
 * Il applique vraiment les filtres (`eq`, `match`, `neq`, `in`, `is`, `not … is`, `gt`, `gte`, `lt`, `lte`,
 * et `or` d'une liste plate de ces comparaisons écrites à la PostgREST)
 * aux lignes des tables, sans politique RLS : une ligne d'un autre compte n'est écartée que si le
 * code filtre lui-même par propriétaire. Un test qui retire ce filtre du code voit donc la ligne
 * d'autrui lue, modifiée ou supprimée. `single()` sans ligne rend l'erreur PGRST116 de PostgREST (objet simple,
 * pas une `Error`), comme le vrai client ; `insert` d'une clé primaire déjà présente rend l'erreur 23505.
 */

export type FakeRow = Record<string, unknown>;
type FakeComparison = "eq" | "neq" | "in" | "is" | "notIs" | "gt" | "gte" | "lt" | "lte";
type FakeFilter =
  | { op: FakeComparison; column: string; value: unknown }
  | { op: "or"; column: ""; value: FakeFilter[] };
type FakeAction = "select" | "insert" | "update" | "delete" | "upsert";
type FakeQuery = {
  table: string;
  action: FakeAction;
  filters: FakeFilter[];
  payload?: unknown;
};
type FakeResult = {
  data: unknown;
  error: { code: string; message: string; details?: string; hint?: string | null } | null;
  count: number | null;
};
export type FakeRpcHandler = (name: string, args: Record<string, unknown>) => FakeResult;

export type FakeSupabase = {
  client: {
    from: (table: string) => FakeQueryBuilder;
    rpc: (name: string, args?: Record<string, unknown>) => FakeRpcBuilder;
    auth: { admin: { getUserById: (userId: string) => Promise<unknown> } };
  };
  tables: Record<string, FakeRow[]>;
  queries: FakeQuery[];
  rpcCalls: Array<{ name: string; args: Record<string, unknown> }>;
  /** Les lignes de `table` qui vérifient toutes les paires colonne/valeur de `match`. */
  rows: (table: string, match?: FakeRow) => FakeRow[];
};

const NO_ROWS_ERROR = {
  code: "PGRST116",
  details: "The result contains 0 rows",
  hint: null,
  message: "Cannot coerce the result to a single JSON object",
};

/** Insertion d'une clé primaire déjà présente : la clé primaire refuse la ligne, comme PostgreSQL. */
const DUPLICATE_KEY_ERROR = {
  code: "23505",
  details: "Key already exists.",
  hint: null,
  message: "duplicate key value violates unique constraint",
};

export function createFakeSupabase(
  seed: Record<string, FakeRow[]> = {},
  options: {
    rpc?: FakeRpcHandler;
    /** Comptes rendus par `auth.admin.getUserById`. */
    users?: Record<string, FakeRow>;
    /** Valeurs par défaut des colonnes à l'insertion (les `default` de la migration). */
    defaults?: Record<string, FakeRow>;
    /** Clé primaire d'une table quand ce n'est pas `id`. */
    primaryKeys?: Record<string, string>;
    /** Réponse imposée à toute requête sur une table : table absente, panne, lecture tronquée. */
    results?: Record<string, FakeResult>;
  } = {},
): FakeSupabase {
  const tables: Record<string, FakeRow[]> = Object.fromEntries(
    Object.entries(seed).map(([name, rows]) => [name, rows.map((row) => ({ ...row }))]),
  );
  const queries: FakeQuery[] = [];
  const rpcCalls: FakeSupabase["rpcCalls"] = [];
  const table = (name: string) => (tables[name] ??= []);

  const fake: FakeSupabase = {
    client: {
      from: (name: string) =>
        new FakeQueryBuilder(
          name,
          table(name),
          queries,
          options.defaults?.[name] ?? {},
          options.primaryKeys?.[name] ?? "id",
          options.results?.[name],
        ),
      rpc: (name: string, args: Record<string, unknown> = {}) => {
        rpcCalls.push({ name, args });
        return new FakeRpcBuilder(() =>
          options.rpc
            ? options.rpc(name, args)
            : { data: null, error: { code: "PGRST202", message: "rpc absent" }, count: null },
        );
      },
      auth: {
        admin: {
          getUserById: async (userId: string) => {
            const user = options.users?.[userId];
            return user
              ? { data: { user }, error: null }
              : { data: { user: null }, error: { message: "User not found" } };
          },
        },
      },
    },
    tables,
    queries,
    rpcCalls,
    rows: (name, match = {}) =>
      table(name).filter((row) =>
        Object.entries(match).every(([column, value]) => row[column] === value),
      ),
  };
  return fake;
}

type Mode = "many" | "single" | "maybeSingle";

class FakeQueryBuilder implements PromiseLike<FakeResult> {
  private action: FakeAction | null = null;
  private payload: unknown;
  private onConflict: string[] = ["id"];
  private columns = "*";
  private head = false;
  private filters: FakeFilter[] = [];
  private orderings: Array<{ column: string; ascending: boolean }> = [];
  private limitCount: number | null = null;
  private offset = 0;
  private mode: Mode = "many";

  constructor(
    private readonly name: string,
    private readonly rows: FakeRow[],
    private readonly queries: FakeQuery[],
    private readonly defaults: FakeRow,
    private readonly primaryKey: string,
    private readonly imposedResult?: FakeResult,
  ) {}

  select(columns = "*", options: { head?: boolean; count?: string } = {}) {
    this.action ??= "select";
    this.columns = columns;
    this.head = options.head === true;
    return this;
  }
  insert(payload: FakeRow | FakeRow[]) {
    this.action = "insert";
    this.payload = payload;
    return this;
  }
  update(payload: FakeRow) {
    this.action = "update";
    this.payload = payload;
    return this;
  }
  delete() {
    this.action = "delete";
    return this;
  }
  upsert(payload: FakeRow | FakeRow[], options: { onConflict?: string } = {}) {
    this.action = "upsert";
    this.payload = payload;
    if (options.onConflict) this.onConflict = options.onConflict.split(",").map((c) => c.trim());
    return this;
  }
  eq(column: string, value: unknown) {
    return this.filter("eq", column, value);
  }
  match(values: FakeRow) {
    for (const [column, value] of Object.entries(values)) this.filter("eq", column, value);
    return this;
  }
  neq(column: string, value: unknown) {
    return this.filter("neq", column, value);
  }
  in(column: string, value: unknown[]) {
    return this.filter("in", column, value);
  }
  is(column: string, value: unknown) {
    return this.filter("is", column, value);
  }
  /** Seul `not(colonne, "is", valeur)` est simulé ; un autre opérateur est une erreur du test. */
  not(column: string, operator: string, value: unknown) {
    if (operator !== "is") throw new Error(`not(${operator}) n'est pas simulé`);
    return this.filter("notIs", column, value);
  }
  /**
   * `or("col.op.valeur,col.op.valeur")` : liste plate de comparaisons `eq`, `neq`, `is`, `gt`, `gte`,
   * `lt`, `lte` (valeur `null`, `true`, `false` ou texte). Un groupe imbriqué est une erreur du test.
   */
  or(expression: string) {
    const conditions = expression.split(",").map((part): FakeFilter => {
      const match = /^([\w]+)\.(eq|neq|is|gt|gte|lt|lte)\.(.*)$/.exec(part.trim());
      if (!match || /[()]/.test(part)) throw new Error(`or(${expression}) n'est pas simulé`);
      const [, column, op, raw] = match;
      const literals: Record<string, unknown> = { null: null, true: true, false: false };
      const value = Object.hasOwn(literals, raw) ? literals[raw] : raw.replace(/^"(.*)"$/, "$1");
      return { op: op as FakeComparison, column, value };
    });
    this.filters.push({ op: "or", column: "", value: conditions });
    return this;
  }
  gt(column: string, value: unknown) {
    return this.filter("gt", column, value);
  }
  gte(column: string, value: unknown) {
    return this.filter("gte", column, value);
  }
  lt(column: string, value: unknown) {
    return this.filter("lt", column, value);
  }
  lte(column: string, value: unknown) {
    return this.filter("lte", column, value);
  }
  order(column: string, options: { ascending?: boolean } = {}) {
    this.orderings.push({ column, ascending: options.ascending !== false });
    return this;
  }
  limit(count: number) {
    this.limitCount = count;
    return this;
  }
  range(from: number, to: number) {
    this.offset = from;
    this.limitCount = to - from + 1;
    return this;
  }
  single() {
    this.mode = "single";
    return this;
  }
  maybeSingle() {
    this.mode = "maybeSingle";
    return this;
  }

  then<TResult1 = FakeResult, TResult2 = never>(
    onfulfilled?: ((value: FakeResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return Promise.resolve()
      .then(() => this.execute())
      .then(onfulfilled, onrejected);
  }

  private filter(op: FakeComparison, column: string, value: unknown) {
    this.filters.push({ op, column, value });
    return this;
  }

  private matches(row: FakeRow): boolean {
    return this.filters.every((filter) => matchesFilter(row, filter));
  }

  private execute(): FakeResult {
    const action = this.action ?? "select";
    this.queries.push({
      table: this.name,
      action,
      filters: [...this.filters],
      payload: this.payload,
    });
    if (this.imposedResult) return this.imposedResult;
    const now = new Date().toISOString();
    let result: FakeRow[];

    if (action === "insert" || action === "upsert") {
      const incoming = Array.isArray(this.payload) ? this.payload : [this.payload as FakeRow];
      if (
        action === "insert" &&
        incoming.some(
          (row) =>
            row[this.primaryKey] != null &&
            this.rows.some((other) => other[this.primaryKey] === row[this.primaryKey]),
        )
      ) {
        return { data: null, error: DUPLICATE_KEY_ERROR, count: null };
      }
      result = incoming.map((row) => {
        const existing =
          action === "upsert"
            ? this.rows.find((candidate) =>
                this.onConflict.every((column) => candidate[column] === row[column]),
              )
            : undefined;
        const defined = Object.fromEntries(
          Object.entries(row).filter(([, value]) => value !== undefined),
        );
        if (existing) return Object.assign(existing, defined, { updated_at: now });
        const created = {
          id: randomUUID(),
          created_at: now,
          updated_at: now,
          ...this.defaults,
          ...defined,
        };
        this.rows.push(created);
        return created;
      });
    } else {
      result = this.rows.filter((row) => this.matches(row));
      if (action === "update") {
        result.forEach((row) => Object.assign(row, this.payload as FakeRow));
      } else if (action === "delete") {
        for (const row of result) this.rows.splice(this.rows.indexOf(row), 1);
      }
    }

    for (const { column, ascending } of [...this.orderings].reverse()) {
      result = [...result].sort((a, b) => {
        const left = String(a[column] ?? "");
        const right = String(b[column] ?? "");
        return ascending ? left.localeCompare(right) : right.localeCompare(left);
      });
    }
    const count = result.length;
    if (this.limitCount != null) result = result.slice(this.offset, this.offset + this.limitCount);
    const data = result.map((row) => project({ ...row }, this.columns));

    if (this.head) return { data: null, error: null, count };
    if (this.mode === "single") {
      return data.length === 1
        ? { data: data[0], error: null, count }
        : { data: null, error: NO_ROWS_ERROR, count: null };
    }
    if (this.mode === "maybeSingle") {
      if (data.length > 1) return { data: null, error: NO_ROWS_ERROR, count: null };
      return { data: data[0] ?? null, error: null, count };
    }
    return { data, error: null, count };
  }
}

function matchesFilter(row: FakeRow, filter: FakeFilter): boolean {
  if (filter.op === "or") return filter.value.some((condition) => matchesFilter(row, condition));
  const { op, column, value } = filter;
  // Colonne absente de la ligne : NULL, comme une colonne jamais renseignée en base.
  const current = row[column] ?? null;
  switch (op) {
    case "eq":
      return current === value;
    case "neq":
      return current !== value;
    case "in":
      return (value as unknown[]).includes(current);
    case "is":
      return current === value;
    case "notIs":
      return current !== value;
    // Comme en SQL, une comparaison avec NULL n'est jamais vraie : la ligne est écartée.
    case "gt":
      return current !== null && String(current) > String(value);
    case "gte":
      return current !== null && String(current) >= String(value);
    case "lt":
      return current !== null && String(current) < String(value);
    case "lte":
      return current !== null && String(current) <= String(value);
  }
}

class FakeRpcBuilder implements PromiseLike<FakeResult> {
  private mode: Mode = "many";
  constructor(private readonly run: () => FakeResult) {}

  single() {
    this.mode = "single";
    return this;
  }
  maybeSingle() {
    this.mode = "maybeSingle";
    return this;
  }
  then<TResult1 = FakeResult, TResult2 = never>(
    onfulfilled?: ((value: FakeResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return Promise.resolve()
      .then(() => {
        const result = this.run();
        if (this.mode === "many" || result.error || !Array.isArray(result.data)) return result;
        return { ...result, data: result.data[0] ?? null };
      })
      .then(onfulfilled, onrejected);
  }
}

/** Projection des listes simples de colonnes ; une sélection avec alias ou jointure rend la ligne entière. */
function project(row: FakeRow, columns: string): FakeRow {
  if (columns.trim() === "*" || !/^[\w\s,]+$/.test(columns)) return row;
  return Object.fromEntries(
    columns
      .split(",")
      .map((column) => column.trim())
      .filter(Boolean)
      .map((column) => [column, row[column] ?? null]),
  );
}

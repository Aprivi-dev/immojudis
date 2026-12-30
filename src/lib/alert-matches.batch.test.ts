import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({
  userAlerts: [] as Row[],
  getSalesCalls: [] as Array<{ filters: Record<string, unknown>; limit: number; offset: number }>,
  salesPool: [] as Row[],
  /** Ventes que la lecture incrémentale ne rend pas (non modifiées) mais que la lecture par identifiant rend. */
  untouchedPool: [] as Row[],
  /** Colonnes lourdes relues par identifiant (blocs des sources, pièces). */
  salesDetails: {} as Record<string, Row>,
  detailCalls: [] as string[][],
  updates: [] as Row[],
  /** Accès Analyse venu de la seule offre de lancement (pas un droit durable). */
  launchOffer: false,
  upserts: [] as Row[][],
  /** Alertes dont l'écriture des correspondances échoue (erreur PostgREST, pas une Error). */
  failingAlerts: new Set<string>(),
  /** Ventes dont la ligne est verrouillée en écriture : `upsert_user_alert_matches` les saute sans attendre. */
  lockedSaleIds: new Set<string>(),
  /** Fonction `upsert_user_alert_matches` absente : l'erreur remonte, aucun repli sur la table. */
  upsertFunctionMissing: false,
  /** Appels de `upsert_user_alert_matches` (le reste de `rpcCalls` ne compte que les autres fonctions). */
  matchRpcCalls: 0,
  /** Liste publique des pépites (`list_public_pepite_sale_ids`) et les lectures faites par le client de service. */
  pepiteIds: [] as string[],
  pepiteError: null as unknown,
  rpcCalls: [] as string[],
  tablesRead: [] as string[],
  /** Compte sans accès Analyse : alertes gratuites (pré-filtre SQL sur la zone). */
  discovery: false,
  /** Date de l'accord aux alertes par email. */
  emailConsentedAt: null as string | null,
  /** Notifications déjà enregistrées (`user_alert_notifications`), lues par correspondance. */
  existingNotifications: [] as Row[],
  /** Lectures de `user_alert_notifications` : identifiants de correspondance demandés à chaque fois. */
  notificationReads: [] as string[][],
}));

function fakeClient() {
  return {
    async rpc(fn: string, args?: { p_rows?: Row[] }) {
      if (fn === "upsert_user_alert_matches") {
        state.matchRpcCalls += 1;
        if (state.upsertFunctionMissing) {
          return {
            data: null,
            error: { code: "PGRST202", message: "Could not find the function" },
          };
        }
        const sent = args?.p_rows ?? [];
        state.upserts.push(sent);
        if (state.failingAlerts.has(String(sent[0]?.alert_id))) {
          return {
            data: null,
            error: { message: "canceling statement due to statement timeout", code: "57014" },
          };
        }
        // Les ventes verrouillées sont sautées, les autres reviennent avec leur identifiant.
        return {
          data: sent
            .filter((row) => !state.lockedSaleIds.has(String(row.sale_id)))
            .map((row) => ({
              ...row,
              id: `match-${String(row.sale_id)}`,
              read_at: null,
              dismissed_at: null,
            })),
          error: null,
        };
      }
      state.rpcCalls.push(fn);
      return state.pepiteError
        ? { data: null, error: state.pepiteError }
        : { data: state.pepiteIds, error: null };
    },
    from(table: string) {
      state.tablesRead.push(table);
      const filters: Record<string, unknown> = {};
      const inFilters: Record<string, unknown[]> = {};
      let range: [number, number] | null = null;
      let op: "select" | "update" | "upsert" = "select";
      let patch: Row | null = null;
      let upserted: Row[] = [];
      let columns = "*";
      const chain: Record<string, unknown> = {
        select(value?: string) {
          if (value) columns = value;
          return chain;
        },
        eq(column: string, value: unknown) {
          filters[column] = value;
          return chain;
        },
        order: () => chain,
        in(column: string, values: unknown[]) {
          inFilters[column] = values;
          return chain;
        },
        range(from: number, to: number) {
          range = [from, to];
          return chain;
        },
        update(value: Row) {
          op = "update";
          patch = value;
          return chain;
        },
        upsert: (rows: Row[]) => {
          op = "upsert";
          upserted = rows;
          return chain;
        },
        then(resolve: (value: { data: unknown; error: unknown }) => void) {
          if (op === "upsert") {
            state.upserts.push(upserted);
            if (state.failingAlerts.has(String(upserted[0]?.alert_id))) {
              return resolve({
                data: null,
                error: { message: "canceling statement due to statement timeout", code: "57014" },
              });
            }
            // Les lignes enregistrées reviennent avec leur identifiant, comme PostgREST.
            return resolve({
              data: upserted.map((row) => ({
                ...row,
                id: `match-${String(row.sale_id)}`,
                read_at: null,
                dismissed_at: null,
              })),
              error: null,
            });
          }
          if (table === "user_alert_notifications" && op === "select") {
            const matchIds = (inFilters.match_id ?? []).map(String);
            state.notificationReads.push(matchIds);
            const rows = state.existingNotifications.filter(
              (row) => row.user_id === filters.user_id && matchIds.includes(String(row.match_id)),
            );
            return resolve({ data: rows, error: null });
          }
          if (table === "user_alerts" && op === "update") {
            state.updates.push({ ...patch, id: filters.id });
            return resolve({ data: null, error: null });
          }
          if (table === "user_alerts") {
            let rows = state.userAlerts.filter((row) => row.is_active === true);
            if (filters.user_id) rows = rows.filter((row) => row.user_id === filters.user_id);
            if (columns === "user_id") rows = rows.map((row) => ({ user_id: row.user_id }));
            if (range) rows = rows.slice(range[0], range[1] + 1);
            return resolve({ data: rows, error: null });
          }
          return resolve({ data: [], error: null });
        },
      };
      return chain;
    },
  };
}

vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: fakeClient() }));
vi.mock("@/lib/system-auth", () => ({
  systemAuthForUser: async (userId: string) => ({
    supabase: fakeClient(),
    userId,
    claims: {},
    accountTier: "free",
    userRole: "user",
    isAdmin: false,
  }),
}));
vi.mock("@/lib/notification-preferences", () => ({
  emailAlertConsentDate: async () => state.emailConsentedAt,
}));
vi.mock("@/lib/entitlements.server", () => ({
  resolvePlanEntitlements: async () => ({
    plan: "analyse",
    hasAnalysisAccess: !state.discovery,
    ...(state.launchOffer ? { launchOffer: true } : {}),
  }),
}));
vi.mock("@/lib/queries", () => ({
  getSalesForAlertEvaluation: async (
    filters: Record<string, unknown>,
    limit: number,
    offset: number,
  ) => {
    state.getSalesCalls.push({ filters, limit, offset });
    const ids = filters.ids as string[] | undefined;
    const pool = ids
      ? [...state.salesPool, ...state.untouchedPool].filter((sale) => ids.includes(String(sale.id)))
      : state.salesPool;
    // Copies : l'évaluation ajoute les colonnes relues aux ventes, comme aux lignes réelles.
    return pool.slice(offset, offset + limit).map((sale) => ({ ...sale }));
  },
  getSaleAlertDetails: async (ids: string[]) => {
    state.detailCalls.push(ids);
    return ids.map((id) => ({ id, ...state.salesDetails[id] }));
  },
}));
vi.mock("@/lib/sale-market-estimates", () => ({ getPrecomputedMarketEstimate: async () => null }));
const rents = vi.hoisted(() => ({
  calls: [] as string[][],
  sessions: 0,
  references: {} as Record<string, unknown>,
  /** « ANIL indisponible » : la lecture de la carte des loyers a échoué. */
  unavailable: false,
}));
vi.mock("@/lib/rent-reference.server", () => ({
  createRentLookupSession: () => {
    rents.sessions += 1;
    return {
      load: async (sales: Array<{ id: string }>) => {
        rents.calls.push(sales.map((sale) => sale.id));
        return (sale: { id: string }) => rents.references[sale.id] ?? null;
      },
      unavailable: () => rents.unavailable,
    };
  },
}));
const notified = vi.hoisted(() => ({
  saleIds: [] as string[],
  suppressedSaleIds: [] as string[],
  /** Ventes dont l'email n'est pas créé. */
  unavailableSaleIds: [] as string[],
  /** Fréquence transmise pour chaque notification créée (celle qui fixe le rythme des emails). */
  frequencies: [] as string[],
}));
vi.mock("@/lib/alert-notifications", () => ({
  createAlertNotificationsForMatches: async ({
    matches,
    alerts,
    unavailableSaleIds,
  }: {
    matches: Array<{ saleId: string }>;
    alerts: Array<{ alert_frequency: string }>;
    unavailableSaleIds: ReadonlySet<string>;
  }) => {
    notified.unavailableSaleIds.push(...unavailableSaleIds);
    notified.saleIds.push(...matches.map((match) => match.saleId));
    notified.frequencies.push(...alerts.map((alert) => alert.alert_frequency));
    return { notificationCount: matches.length };
  },
  suppressAlertNotificationsForMatches: async ({
    matches,
  }: {
    matches: Array<{ saleId: string }>;
  }) => {
    notified.suppressedSaleIds.push(...matches.map((match) => match.saleId));
    return { suppressedCount: matches.length };
  },
}));

import {
  SILENT_PASS_WINDOW_MS,
  assertSmartAlertBatchComplete,
  isDpeClassSilentPass,
  isRentBasisSilentPass,
  resetPepiteSaleIdsForAlertsCache,
  runSmartAlertEvaluationBatch,
} from "./alert-matches";

import { cityContainsPattern } from "./city-pattern";

function alertRow(index: number, overrides: Row = {}): Row {
  return {
    id: `alert-${index}`,
    user_id: `user-${index}`,
    name: `Alerte ${index}`,
    is_active: true,
    alert_frequency: "daily",
    last_evaluated_at: null,
    dpe_classes: [],
    advanced_criteria: {},
    ...overrides,
  };
}

describe("smart alert batch", () => {
  beforeEach(() => {
    state.userAlerts = [];
    state.salesPool = [];
    state.untouchedPool = [];
    state.salesDetails = {};
    state.detailCalls = [];
    state.getSalesCalls = [];
    state.updates = [];
    state.upserts = [];
    state.failingAlerts = new Set();
    state.lockedSaleIds = new Set();
    state.upsertFunctionMissing = false;
    state.matchRpcCalls = 0;
    state.pepiteIds = [];
    state.pepiteError = null;
    state.rpcCalls = [];
    state.tablesRead = [];
    state.discovery = false;
    state.launchOffer = false;
    state.existingNotifications = [];
    state.notificationReads = [];
    rents.calls = [];
    rents.sessions = 0;
    rents.references = {};
    notified.saleIds = [];
    notified.suppressedSaleIds = [];
    notified.unavailableSaleIds = [];
    state.emailConsentedAt = null;
    notified.frequencies = [];
    rents.unavailable = false;
    delete process.env.ALERT_RENT_BASIS_SWITCH_AT;
    delete process.env.ALERT_DPE_CLASS_SWITCH_AT;
    resetPepiteSaleIdsForAlertsCache();
  });

  it("évalue les 100 alertes de test en une exécution, sans plafond d'utilisateurs", async () => {
    state.userAlerts = Array.from({ length: 100 }, (_, index) => alertRow(index));

    const result = await runSmartAlertEvaluationBatch();

    expect(result.candidateUserCount).toBe(100);
    expect(result.evaluatedUserCount).toBe(100);
    expect(result.failedUserCount).toBe(0);
    expect(result.deferredUserCount).toBe(0);
    expect(state.updates).toHaveLength(100);
    expect(state.updates.every((update) => update.last_evaluated_at)).toBe(true);
  });

  it("lit toutes les pages de ventes d'une alerte jamais évaluée", async () => {
    state.userAlerts = [alertRow(1)];
    state.salesPool = Array.from({ length: 950 }, (_, index) => ({ id: `sale-${index}` }));

    await runSmartAlertEvaluationBatch();

    expect(state.getSalesCalls.map((call) => call.offset)).toEqual([0, 400, 800]);
    expect(state.getSalesCalls[0].filters.updated_since).toBeUndefined();
    // Les statuts de la recherche du catalogue : une vente reportée ou au statut inconnu alerte aussi.
    expect(state.getSalesCalls[0].filters.status_in).toEqual(["upcoming", "unknown", "postponed"]);
  });

  it("filtre une alerte gratuite par le code ET le nom du département, comme la recherche", async () => {
    state.discovery = true;
    state.userAlerts = [
      alertRow(1, {
        department: "33",
        alert_frequency: "weekly",
        city: null,
        advanced_criteria: {},
      }),
    ];
    state.salesPool = [];

    await runSmartAlertEvaluationBatch();

    expect(state.getSalesCalls[0].filters.departments).toEqual(["33"]);
    expect(state.getSalesCalls[0].filters.department).toBeUndefined();
  });

  it.each([
    ["St-Étienne", "SAINT ETIENNE"],
    ["Saint-Étienne", "St Etienne"],
    ["Paris 12e", "PARIS 12EME ARRONDISSEMENT"],
    ["Lyon 3e", "Lyon Cedex 03"],
    ["Paris 12e", "Paris 11e et 12e"],
  ])(
    "lit et retient, pour l'alerte gratuite « %s », une vente écrite « %s »",
    async (wanted, stored) => {
      state.discovery = true;
      state.userAlerts = [alertRow(1, { city: wanted, alert_frequency: "weekly" })];
      state.salesPool = [
        { id: "sale-1", city: stored, postal_code: null },
        { id: "sale-2", city: "Bordeaux", postal_code: "33000" },
      ];

      await runSmartAlertEvaluationBatch();

      // Le filtre envoyé à la base laisse passer cette écriture ; la règle de l'alerte écarte les autres.
      const city = String(state.getSalesCalls[0].filters.city);
      expect(stored).toMatch(new RegExp(cityContainsPattern(city), "i"));
      expect(notified.saleIds).toEqual(["sale-1"]);
    },
  );

  it("lit et retient, pour une alerte gratuite par code postal, les deux écritures du code", async () => {
    state.discovery = true;
    state.userAlerts = [
      alertRow(1, { alert_frequency: "weekly", advanced_criteria: { postal_code: "33 000" } }),
    ];
    state.salesPool = [
      { id: "sale-1", postal_code: "33000" },
      { id: "sale-2", postal_code: "33 000" },
      { id: "sale-3", postal_code: "33800" },
    ];

    await runSmartAlertEvaluationBatch();

    expect(state.getSalesCalls[0].filters.postal_code).toBe("33000");
    expect(notified.saleIds).toEqual(["sale-1", "sale-2"]);
  });

  it("évalue en hebdomadaire l'alerte quotidienne d'un compte Découverte (créée pendant l'essai)", async () => {
    state.discovery = true;
    state.userAlerts = [
      alertRow(1, {
        department: "33",
        city: null,
        alert_frequency: "daily",
        last_evaluated_at: "2026-11-05T06:15:00.000Z",
      }),
    ];
    state.salesPool = [{ id: "sale-33", department: "33" }];

    const result = await runSmartAlertEvaluationBatch();

    expect(result.failedUserCount).toBe(0);
    expect(result.results[0]).toMatchObject({ alertCount: 1, matchCount: 1 });
    expect(notified.saleIds).toEqual(["sale-33"]);
    // Notifications au rythme hebdomadaire, et fréquence enregistrée remise en hebdomadaire : sans elle, le
    // déclencheur de quota refuserait la date d'évaluation d'une alerte gratuite quotidienne.
    expect(notified.frequencies).toEqual(["weekly"]);
    expect(state.updates).toEqual([
      expect.objectContaining({ id: "alert-1", alert_frequency: "weekly", last_match_count: 1 }),
    ]);
  });

  it("ne notifie pas une seconde fois, en hebdomadaire, une vente déjà notifiée pendant l'essai", async () => {
    state.discovery = true;
    state.userAlerts = [
      alertRow(1, {
        department: "33",
        alert_frequency: "daily",
        last_evaluated_at: "2026-11-05T06:15:00.000Z",
      }),
    ];
    state.salesPool = [
      { id: "sale-deja", department: "33" },
      { id: "sale-nouvelle", department: "33" },
    ];
    // Notification quotidienne de l'essai : la clé d'unicité (genre compris) ne bloque pas l'hebdomadaire.
    state.existingNotifications = [
      {
        user_id: "user-1",
        match_id: "match-sale-deja",
        notification_kind: "daily_digest",
        delivery_channel: "email",
        delivery_status: "sent",
      },
      // Même correspondance chez un autre compte : jamais lue pour celui-ci.
      { user_id: "user-2", match_id: "match-sale-nouvelle", notification_kind: "daily_digest" },
    ];

    const result = await runSmartAlertEvaluationBatch();

    expect(result.failedUserCount).toBe(0);
    expect(state.notificationReads).toEqual([["match-sale-deja", "match-sale-nouvelle"]]);
    expect(notified.saleIds).toEqual(["sale-nouvelle"]);
    expect(result.results[0]).toMatchObject({ matchCount: 2, notificationCount: 1 });
    // L'alerte avance quand même : correspondances enregistrées, fréquence remise en hebdomadaire.
    expect(state.updates).toEqual([
      expect.objectContaining({ id: "alert-1", alert_frequency: "weekly", last_match_count: 2 }),
    ]);
  });

  describe("compte Découverte, accord aux emails donné le 20 décembre", () => {
    const row = { user_id: "user-1", notification_kind: "weekly_digest" };
    const inApp = (id: string, created_at: string) => ({
      ...row,
      match_id: `match-${id}`,
      delivery_channel: "in_app",
      created_at,
    });
    beforeEach(() => {
      state.discovery = true;
      state.emailConsentedAt = "2026-12-20T10:00:00.000Z";
      state.userAlerts = [alertRow(1, { department: "33", alert_frequency: "weekly" })];
    });

    it("prépare l'email d'une vente revenue : sa notification dans l'application ne la bloque pas", async () => {
      state.salesPool = ["retiree", "annulee"].map((id) => ({ id, department: "33" }));
      const since = "2026-12-21T06:15:00.000Z";
      state.existingNotifications = [
        inApp("retiree", since),
        inApp("annulee", since),
        { ...row, match_id: "match-annulee", delivery_channel: "email", created_at: since },
      ];
      await runSmartAlertEvaluationBatch();
      expect(notified.saleIds).toEqual(["retiree"]);
    });

    it("n'envoie pas les 120 ventes déjà montrées avant l'accord", async () => {
      const seen = Array.from({ length: 120 }, (_, index) => `vue-${index}`);
      state.salesPool = [...seen, "nouvelle"].map((id) => ({ id, department: "33" }));
      state.existingNotifications = seen.map((id) => inApp(id, "2026-12-19T06:15:00.000Z"));
      await runSmartAlertEvaluationBatch();
      expect(notified.saleIds).toEqual(["nouvelle"]);
    });
  });

  it("applique le même filtre à une alerte Découverte déjà hebdomadaire (passée en hebdomadaire pendant l'essai)", async () => {
    state.discovery = true;
    state.userAlerts = [alertRow(1, { department: "33", alert_frequency: "weekly" })];
    state.salesPool = [{ id: "sale-deja", department: "33" }];
    state.existingNotifications = [
      { user_id: "user-1", match_id: "match-sale-deja", notification_kind: "daily_digest" },
    ];

    await runSmartAlertEvaluationBatch();

    expect(notified.saleIds).toEqual([]);
    expect(state.updates).toHaveLength(1);
  });

  it("ne lit pas les notifications existantes d'un compte Analyse (la clé d'unicité suffit)", async () => {
    state.userAlerts = [alertRow(1, { department: "33" })];
    state.salesPool = [{ id: "sale-33", department: "33" }];

    await runSmartAlertEvaluationBatch();

    expect(state.notificationReads).toEqual([]);
    expect(notified.saleIds).toEqual(["sale-33"]);
  });

  it("borne à 7 jours la première fenêtre d'une alerte quotidienne après la fin de l'essai", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-20T06:15:00.000Z"));
    try {
      state.discovery = true;
      // Essai terminé le 01/11 : la dernière évaluation date de ce jour-là.
      state.userAlerts = [
        alertRow(1, {
          department: "33",
          alert_frequency: "daily",
          last_evaluated_at: "2026-11-01T06:15:00.000Z",
        }),
      ];

      await runSmartAlertEvaluationBatch();

      expect(state.getSalesCalls[0].filters.updated_since).toBe("2026-11-13T06:15:00.000Z");
    } finally {
      vi.useRealTimers();
    }
  });

  it("garde la fenêtre habituelle quand l'alerte quotidienne a été évaluée il y a moins de 7 jours", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-20T06:15:00.000Z"));
    try {
      state.discovery = true;
      state.userAlerts = [
        alertRow(1, {
          department: "33",
          alert_frequency: "daily",
          last_evaluated_at: "2026-11-18T06:15:00.000Z",
        }),
      ];

      await runSmartAlertEvaluationBatch();

      expect(state.getSalesCalls[0].filters.updated_since).toBe("2026-11-18T05:15:00.000Z");
    } finally {
      vi.useRealTimers();
    }
  });

  it("ne borne pas la fenêtre d'une alerte Découverte hebdomadaire ni d'un compte Analyse", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-20T06:15:00.000Z"));
    try {
      for (const [discovery, alert_frequency] of [
        [true, "weekly"],
        [false, "daily"],
      ] as const) {
        state.discovery = discovery;
        state.getSalesCalls = [];
        state.userAlerts = [
          alertRow(1, {
            department: "33",
            alert_frequency,
            last_evaluated_at: "2026-11-01T06:15:00.000Z",
          }),
        ];

        await runSmartAlertEvaluationBatch();

        expect(state.getSalesCalls[0].filters.updated_since).toBe("2026-11-01T05:15:00.000Z");
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("ne réécrit pas la fréquence d'une alerte Découverte déjà hebdomadaire", async () => {
    state.discovery = true;
    state.userAlerts = [alertRow(1, { department: "33", alert_frequency: "weekly" })];
    state.salesPool = [{ id: "sale-33", department: "33" }];

    await runSmartAlertEvaluationBatch();

    expect(notified.frequencies).toEqual(["weekly"]);
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0]).not.toHaveProperty("alert_frequency");
  });

  describe("retour en quotidien à la souscription (C1)", () => {
    it("marque l'alerte quotidienne repassée en hebdomadaire à la fin de l'essai", async () => {
      state.discovery = true;
      state.userAlerts = [
        alertRow(1, { department: "33", alert_frequency: "daily", frequency_downgraded_at: null }),
      ];
      state.salesPool = [{ id: "sale-33", department: "33" }];

      await runSmartAlertEvaluationBatch();

      expect(state.updates).toEqual([
        expect.objectContaining({
          id: "alert-1",
          alert_frequency: "weekly",
          frequency_downgraded_at: expect.any(String),
        }),
      ]);
    });

    it("remet en quotidien l'alerte marquée d'un compte abonné", async () => {
      state.userAlerts = [
        alertRow(1, {
          department: "33",
          alert_frequency: "weekly",
          frequency_downgraded_at: "2026-11-01T06:00:00.000Z",
        }),
      ];
      state.salesPool = [{ id: "sale-33", department: "33" }];

      await runSmartAlertEvaluationBatch();

      expect(state.updates).toEqual([
        expect.objectContaining({
          id: "alert-1",
          alert_frequency: "daily",
          frequency_downgraded_at: null,
        }),
      ]);
    });

    it("ne touche pas une alerte hebdomadaire choisie par la personne (sans marqueur)", async () => {
      state.userAlerts = [
        alertRow(1, { department: "33", alert_frequency: "weekly", frequency_downgraded_at: null }),
      ];
      state.salesPool = [{ id: "sale-33", department: "33" }];

      await runSmartAlertEvaluationBatch();

      expect(state.updates[0]).not.toHaveProperty("alert_frequency");
      expect(state.updates[0]).not.toHaveProperty("frequency_downgraded_at");
    });

    it("attend un droit durable : la seule offre de lancement ne remet pas le quotidien", async () => {
      state.launchOffer = true;
      state.userAlerts = [
        alertRow(1, {
          department: "33",
          alert_frequency: "weekly",
          frequency_downgraded_at: "2026-11-01T06:00:00.000Z",
        }),
      ];
      state.salesPool = [{ id: "sale-33", department: "33" }];

      await runSmartAlertEvaluationBatch();

      expect(state.updates[0]).not.toHaveProperty("alert_frequency");
    });
  });

  it("garde quotidienne l'alerte d'un compte Analyse", async () => {
    state.userAlerts = [alertRow(1, { department: "33", alert_frequency: "daily" })];
    state.salesPool = [{ id: "sale-33", department: "33" }];

    await runSmartAlertEvaluationBatch();

    expect(notified.frequencies).toEqual(["daily"]);
    expect(state.updates[0]).not.toHaveProperty("alert_frequency");
  });

  it("exclut toujours d'un compte Découverte l'alerte quotidienne à critère avancé", async () => {
    state.discovery = true;
    state.userAlerts = [
      alertRow(1, { department: "33", alert_frequency: "daily", min_yield_pct: 6 }),
      alertRow(2, {
        user_id: "user-1",
        department: "33",
        alert_frequency: "daily",
        dpe_classes: ["C"],
      }),
    ];
    state.salesPool = [{ id: "sale-33", department: "33" }];

    const result = await runSmartAlertEvaluationBatch();

    expect(result.results.every((entry) => entry.alertCount === 0)).toBe(true);
    expect(state.getSalesCalls).toHaveLength(0);
    expect(notified.saleIds).toEqual([]);
    expect(state.updates).toEqual([]);
  });

  it("garde l'égalité stricte pour un département que le catalogue ne connaît pas", async () => {
    state.discovery = true;
    state.userAlerts = [
      alertRow(1, { department: "Atlantide", alert_frequency: "weekly", advanced_criteria: {} }),
    ];

    await runSmartAlertEvaluationBatch();

    expect(state.getSalesCalls[0].filters.department).toBe("Atlantide");
    expect(state.getSalesCalls[0].filters.departments).toBeUndefined();
  });

  it("retient une vente dont la colonne département contient le nom au lieu du code", async () => {
    state.userAlerts = [alertRow(1, { department: "33" })];
    state.salesPool = [
      { id: "sale-nom", department: "Gironde" },
      { id: "sale-code", department: "33" },
      { id: "sale-autre", department: "Landes" },
    ];

    await runSmartAlertEvaluationBatch();

    expect(
      state.upserts
        .flat()
        .map((row) => row.sale_id)
        .sort(),
    ).toEqual(["sale-code", "sale-nom"]);
  });

  it("ne relit que les ventes modifiées depuis la dernière évaluation", async () => {
    state.userAlerts = [alertRow(1, { last_evaluated_at: "2026-10-08T06:15:00.000Z" })];

    await runSmartAlertEvaluationBatch();

    const since = String(state.getSalesCalls[0].filters.updated_since);
    // One hour of overlap before the previous evaluation.
    expect(since).toBe("2026-10-08T05:15:00.000Z");
  });

  it("reporte les utilisateurs restants quand le budget de temps est épuisé", async () => {
    state.userAlerts = Array.from({ length: 6 }, (_, index) => alertRow(index));

    const result = await runSmartAlertEvaluationBatch({ timeBudgetMs: -1 });

    expect(result.deferredUserCount).toBe(6);
    expect(result.evaluatedUserCount).toBe(0);
    expect(state.updates).toHaveLength(0);
  });

  it("n'applique à une alerte « 26 » que les ventes de la Drôme", async () => {
    state.userAlerts = [
      alertRow(1, { advanced_criteria: { source: "sales_search", query: "26" } }),
    ];
    state.salesPool = [
      { id: "sale-26", department: "26" },
      { id: "sale-33", department: "33" },
      { id: "sale-07", department: "07" },
    ];

    await runSmartAlertEvaluationBatch();

    expect(state.upserts.flat().map((row) => row.sale_id)).toEqual(["sale-26"]);
  });

  it("« 66, 65, 05 » : seules les ventes de ces trois départements", async () => {
    state.userAlerts = [
      alertRow(1, { advanced_criteria: { source: "sales_search", query: "66, 65, 05" } }),
    ];
    state.salesPool = [
      { id: "sale-66", department: "66" },
      { id: "sale-33", department: "33" },
      { id: "sale-05", department: "05" },
      { id: "sale-65", department: "65" },
    ];

    await runSmartAlertEvaluationBatch();

    expect(state.upserts.flat().map((row) => row.sale_id)).toEqual([
      "sale-66",
      "sale-05",
      "sale-65",
    ]);
  });

  it("ne relit les blocs et les pièces que des ventes retenues sur les autres critères", async () => {
    state.userAlerts = [
      alertRow(1, { advanced_criteria: { source: "sales_search", query: "26" } }),
    ];
    state.salesPool = [
      { id: "sale-26", department: "26" },
      { id: "sale-33", department: "33" },
    ];
    state.salesDetails = { "sale-26": { documents_rich: [{ url: "https://x/cahier.pdf" }] } };

    await runSmartAlertEvaluationBatch();

    expect(state.detailCalls).toEqual([["sale-26"]]);
    const snapshot = state.upserts.flat()[0]?.match_snapshot as { sale: Row };
    expect(snapshot.sale.documentCount).toBe(1);
  });

  it("lit la classe DPE dans les blocs relus pour un critère DPE", async () => {
    state.userAlerts = [alertRow(1, { department: "26", dpe_classes: ["D"] })];
    state.salesPool = [
      { id: "sale-d", department: "26" },
      { id: "sale-f", department: "26" },
      { id: "sale-33", department: "33" },
    ];
    state.salesDetails = {
      "sale-d": { source_blocks: { dpe: "D" } },
      "sale-f": { source_blocks: { dpe: "F" } },
    };

    await runSmartAlertEvaluationBatch();

    expect(state.detailCalls).toEqual([["sale-d", "sale-f"]]);
    const rows = state.upserts.flat();
    expect(rows.map((row) => row.sale_id)).toEqual(["sale-d"]);
    expect((rows[0].match_snapshot as { sale: Row }).sale.dpe).toBe("D");
  });

  it("aucune relecture quand aucune vente n'est retenue", async () => {
    state.userAlerts = [alertRow(1, { department: "26" })];
    state.salesPool = [{ id: "sale-33", department: "33" }];

    await runSmartAlertEvaluationBatch();

    expect(state.detailCalls).toEqual([]);
  });

  describe("loyers de la carte ANIL", () => {
    const home = (id: string, department = "23") => ({
      id,
      department,
      property_type: "apartment",
      starting_price_eur: 100_000,
      app_surface_m2: 50,
      app_surface_kind: "habitable",
    });
    const reference = (rentPerM2: number) => ({
      rentPerM2,
      source: "anil_commune",
      reliability: "reliable",
      segment: "apt_all",
      communeCode: "23096",
      lowPerM2: null,
      highPerM2: null,
      observations: 100,
      vintage: 2025,
      sourceUpdatedOn: "2025-12-11",
    });

    it("évalue le rendement minimal avec le loyer de la commune, lu pour les seules ventes candidates", async () => {
      state.userAlerts = [alertRow(1, { department: "23", min_yield_pct: 6 })];
      state.salesPool = [home("sale-a"), home("sale-b"), home("sale-33", "33")];
      rents.references = { "sale-a": reference(12), "sale-b": reference(6) };

      await runSmartAlertEvaluationBatch();

      // Department 23 has no department rent: only the commune rent can make a sale match.
      expect(state.upserts.flat().map((row) => row.sale_id)).toEqual(["sale-a"]);
      // The department filter leaves two candidates; sale-33 is never read.
      expect(rents.calls).toEqual([["sale-a", "sale-b"]]);
      const snapshot = state.upserts.flat()[0].match_snapshot as { sale: Row };
      expect(snapshot.sale.grossYieldPct).toBeCloseTo(6.2, 1);
    });

    it("un bien occupé n'a pas de rendement : ni correspondance, ni chiffre dans le résumé", async () => {
      state.userAlerts = [
        alertRow(1, { department: "23", min_yield_pct: 6 }),
        alertRow(2, { department: "23" }),
      ];
      state.salesPool = [
        { ...home("loue"), occupancy_status: "rented" },
        { ...home("occupe"), occupancy_status: "occupied" },
      ];
      rents.references = { loue: reference(12), occupe: reference(12) };

      await runSmartAlertEvaluationBatch();

      const rows = state.upserts.flat().map((row) => ({
        alert: row.alert_id,
        sale: row.sale_id,
        yield: (row.match_snapshot as { sale: Row }).sale.grossYieldPct != null,
      }));
      expect(rows.filter((row) => row.yield).map((row) => row.sale)).toEqual(["loue", "loue"]);
      expect(rows.filter((row) => !row.yield).map((row) => row.sale)).toEqual(["occupe"]);
    });

    it("une alerte sans critère de rendement ne lit les loyers que des ventes retenues, pour son résumé", async () => {
      state.userAlerts = [alertRow(1, { department: "23" })];
      state.salesPool = [home("sale-a"), home("sale-33", "33")];
      rents.references = { "sale-a": reference(12) };

      await runSmartAlertEvaluationBatch();

      expect(rents.calls).toEqual([["sale-a"]]);
      const snapshot = state.upserts.flat()[0].match_snapshot as { sale: Row };
      expect(snapshot.sale.grossYieldPct).toBeCloseTo(6.2, 1);
    });
  });

  describe("un seul chargement des loyers par exécution", () => {
    it("partage la session entre tous les comptes et toutes les alertes", async () => {
      const home = (id: string) => ({
        id,
        department: "23",
        property_type: "apartment",
        starting_price_eur: 100_000,
        app_surface_m2: 50,
        app_surface_kind: "habitable",
      });
      state.userAlerts = [
        alertRow(1, { department: "23", min_yield_pct: 6 }),
        alertRow(2, { department: "23", min_yield_pct: 6 }),
      ];
      state.salesPool = [home("sale-a")];

      await runSmartAlertEvaluationBatch();

      expect(rents.sessions).toBe(1);
    });
  });

  describe("base silencieuse du changement de loyers de référence", () => {
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    const home = (id: string, department: string) => ({
      id,
      department,
      property_type: "apartment",
      starting_price_eur: 100_000,
      app_surface_m2: 50,
      app_surface_kind: "habitable",
    });
    const reference = (rentPerM2: number) => ({
      rentPerM2,
      source: "anil_commune",
      reliability: "reliable",
      segment: "apt_all",
      communeCode: "23096",
      lowPerM2: null,
      highPerM2: null,
      observations: 100,
      vintage: 2025,
      sourceUpdatedOn: "2025-12-11",
    });
    // Le département 23 n'a aucun repère départemental : une vente n'y correspond que grâce à l'ANIL.
    // Le 33 a un repère (14 EUR/m², environ 7,5 %) : sa vente correspondait déjà.
    const arrange = (alert: Row) => {
      state.userAlerts = [alert];
      state.salesPool = [home("sale-new", "23"), home("sale-old", "33")];
      rents.references = { "sale-new": reference(12), "sale-old": reference(12) };
    };

    it("enregistre sans notifier les correspondances dues au seul changement de loyers, la première fois", async () => {
      process.env.ALERT_RENT_BASIS_SWITCH_AT = hoursAgo(1);
      arrange(alertRow(1, { min_yield_pct: 6, last_evaluated_at: hoursAgo(5) }));

      await runSmartAlertEvaluationBatch();

      expect(
        state.upserts
          .flat()
          .map((row) => row.sale_id)
          .sort(),
      ).toEqual(["sale-new", "sale-old"]);
      // Celle qui existait avec le loyer départemental reste notifiée, comme avant.
      expect(notified.saleIds).toEqual(["sale-old"]);
      // La tue est consignée (notification « cancelled ») pour bloquer toute notification ultérieure.
      expect(notified.suppressedSaleIds).toEqual(["sale-new"]);
    });

    it("lecture de l'ANIL en échec : l'alerte à critère de rendement n'avance pas et ne consomme pas la fenêtre", async () => {
      process.env.ALERT_RENT_BASIS_SWITCH_AT = hoursAgo(1);
      arrange(alertRow(1, { min_yield_pct: 6, last_evaluated_at: hoursAgo(5) }));
      rents.unavailable = true;

      const result = await runSmartAlertEvaluationBatch();

      expect(result.failedUserCount).toBe(1);
      expect(state.updates).toEqual([]);
      expect(state.upserts).toEqual([]);
      expect(notified.saleIds).toEqual([]);
      expect(notified.suppressedSaleIds).toEqual([]);

      // Une fois l'ANIL revenue, l'alerte est toujours dans la fenêtre silencieuse (sa date n'a pas bougé).
      rents.unavailable = false;
      await runSmartAlertEvaluationBatch();
      expect(notified.suppressedSaleIds).toEqual(["sale-new"]);
      expect(notified.saleIds).toEqual(["sale-old"]);
    });

    it("une alerte sans critère de rendement ne dépend pas de la lecture de l'ANIL", async () => {
      arrange(alertRow(1, { last_evaluated_at: hoursAgo(5) }));
      rents.unavailable = true;
      const result = await runSmartAlertEvaluationBatch();
      expect(result.failedUserCount).toBe(0);
      expect(state.updates).toHaveLength(1);
    });

    it("ne tait rien sans le marqueur, hors des 48 heures, ni pour une alerte déjà évaluée depuis", async () => {
      const cases: Array<[string, () => void]> = [
        [
          "sans marqueur",
          () => arrange(alertRow(1, { min_yield_pct: 6, last_evaluated_at: hoursAgo(5) })),
        ],
        [
          "après 48 heures",
          () => {
            process.env.ALERT_RENT_BASIS_SWITCH_AT = hoursAgo(60);
            arrange(alertRow(1, { min_yield_pct: 6, last_evaluated_at: hoursAgo(70) }));
          },
        ],
        [
          "alerte évaluée après le changement",
          () => {
            process.env.ALERT_RENT_BASIS_SWITCH_AT = hoursAgo(2);
            arrange(alertRow(1, { min_yield_pct: 6, last_evaluated_at: hoursAgo(1) }));
          },
        ],
        [
          "alerte jamais évaluée (créée ou modifiée)",
          () => {
            process.env.ALERT_RENT_BASIS_SWITCH_AT = hoursAgo(1);
            arrange(alertRow(1, { min_yield_pct: 6, last_evaluated_at: null }));
          },
        ],
        [
          "alerte sans critère de rendement",
          () => {
            process.env.ALERT_RENT_BASIS_SWITCH_AT = hoursAgo(1);
            arrange(alertRow(1, { last_evaluated_at: hoursAgo(5) }));
          },
        ],
      ];
      for (const [label, setUp] of cases) {
        delete process.env.ALERT_RENT_BASIS_SWITCH_AT;
        notified.saleIds = [];
        state.upserts = [];
        setUp();

        await runSmartAlertEvaluationBatch();

        // Aucune n'est tue : les deux correspondances sont notifiées.
        expect([...notified.saleIds].sort(), label).toEqual(["sale-new", "sale-old"]);
      }
    });
  });

  describe("passe silencieuse de la clé DPE d'Avoventes (`dpe_class`)", () => {
    const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
    // Trois ventes classées E : l'une par la seule clé `dpe_class` (Avoventes, lue depuis la bascule), une autre
    // par `dpe_classe` (lue avant), la dernière apparue après la bascule avec `dpe`.
    const arrange = (alert: Row) => {
      state.userAlerts = [alert];
      state.salesPool = [
        { id: "sale-avoventes" },
        { id: "sale-old" },
        { id: "sale-fresh", created_at: hoursAgo(0.5) },
      ];
      state.salesDetails = {
        "sale-avoventes": { source_blocks: { dpe_class: "E" } },
        "sale-old": { source_blocks: { dpe_classe: "E" } },
        "sale-fresh": { source_blocks: { dpe: "E" } },
      };
    };

    it("enregistre sans notifier la vente classée par `dpe_class` seule, notifie les autres", async () => {
      process.env.ALERT_DPE_CLASS_SWITCH_AT = hoursAgo(1);
      arrange(alertRow(1, { dpe_classes: ["E"], last_evaluated_at: hoursAgo(5) }));

      await runSmartAlertEvaluationBatch();

      expect(
        state.upserts
          .flat()
          .map((row) => row.sale_id)
          .sort(),
      ).toEqual(["sale-avoventes", "sale-fresh", "sale-old"]);
      // La correspondance qui existait avec l'ancienne lecture et la vente apparue depuis restent notifiées.
      expect([...notified.saleIds].sort()).toEqual(["sale-fresh", "sale-old"]);
      // Celle qui n'existe que par `dpe_class` est consignée « cancelled », jamais notifiée ensuite.
      expect(notified.suppressedSaleIds).toEqual(["sale-avoventes"]);
    });

    it("notifie la vente classée par `dpe_class` hors des 48 heures", async () => {
      process.env.ALERT_DPE_CLASS_SWITCH_AT = hoursAgo(60);
      arrange(alertRow(1, { dpe_classes: ["E"], last_evaluated_at: hoursAgo(70) }));

      await runSmartAlertEvaluationBatch();

      expect([...notified.saleIds].sort()).toEqual(["sale-avoventes", "sale-fresh", "sale-old"]);
      expect(notified.suppressedSaleIds).toEqual([]);
    });

    it("ne tait rien sans le marqueur, pour une alerte évaluée depuis, jamais évaluée, ou sans critère DPE", async () => {
      const cases: Array<[string, string | null, Row]> = [
        ["sans marqueur", null, { dpe_classes: ["E"], last_evaluated_at: hoursAgo(5) }],
        [
          "alerte évaluée après la bascule",
          hoursAgo(2),
          { dpe_classes: ["E"], last_evaluated_at: hoursAgo(1) },
        ],
        [
          "alerte jamais évaluée (créée ou modifiée)",
          hoursAgo(1),
          { dpe_classes: ["E"], last_evaluated_at: null },
        ],
        ["alerte sans critère DPE", hoursAgo(1), { last_evaluated_at: hoursAgo(5) }],
      ];
      for (const [label, switchAt, alert] of cases) {
        if (switchAt) process.env.ALERT_DPE_CLASS_SWITCH_AT = switchAt;
        else delete process.env.ALERT_DPE_CLASS_SWITCH_AT;
        notified.saleIds = [];
        notified.suppressedSaleIds = [];
        arrange(alertRow(1, alert));

        await runSmartAlertEvaluationBatch();

        expect([...notified.saleIds].sort(), label).toEqual([
          "sale-avoventes",
          "sale-fresh",
          "sale-old",
        ]);
        expect(notified.suppressedSaleIds, label).toEqual([]);
      }
    });

    it("la bascule des loyers ne tait pas une correspondance d'une alerte DPE sans rendement", async () => {
      // Seule la passe des loyers est ouverte : l'alerte DPE (sans rendement) notifie normalement.
      process.env.ALERT_RENT_BASIS_SWITCH_AT = hoursAgo(1);
      arrange(alertRow(1, { dpe_classes: ["E"], last_evaluated_at: hoursAgo(5) }));
      await runSmartAlertEvaluationBatch();
      expect(notified.suppressedSaleIds).toEqual([]);
    });
  });

  it("écrit les correspondances par lots de 200", async () => {
    state.userAlerts = [alertRow(1)];
    state.salesPool = Array.from({ length: 450 }, (_, index) => ({ id: `sale-${index}` }));

    const result = await runSmartAlertEvaluationBatch();

    expect(state.upserts.map((rows) => rows.length)).toEqual([200, 200, 50]);
    expect(result.totalMatchCount).toBe(450);
  });
});

describe("alertes en échec isolées", () => {
  beforeEach(() => {
    state.userAlerts = [];
    state.salesPool = [{ id: "sale-1" }];
    state.getSalesCalls = [];
    state.updates = [];
    state.upserts = [];
    state.failingAlerts = new Set();
    state.lockedSaleIds = new Set();
    state.upsertFunctionMissing = false;
    state.matchRpcCalls = 0;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  const sameUser = (alerts: string[]) =>
    alerts.map((id) => alertRow(1, { id, user_id: "user-1", name: `Alerte ${id}` }));

  it("une alerte en échec ne fait pas échouer le compte ni les autres alertes", async () => {
    state.userAlerts = sameUser(["a", "b", "c"]);
    state.failingAlerts = new Set(["b"]);

    const result = await runSmartAlertEvaluationBatch();

    expect(result.failedUserCount).toBe(0);
    expect(result.evaluatedUserCount).toBe(1);
    expect(result.failedAlertCount).toBe(1);
    expect(result.alertFailures).toEqual([
      {
        userId: "user-1",
        alertId: "b",
        error: "canceling statement due to statement timeout (57014)",
      },
    ]);
    // L'alerte en échec garde son ancienne date d'évaluation : le passage suivant la reprend.
    expect(state.updates.map((update) => update.id).sort()).toEqual(["a", "c"]);
    expect(() => assertSmartAlertBatchComplete(result)).not.toThrow();
  });

  it("une vente verrouillée en écriture est sautée sans attente : l'alerte est reprise à la passe suivante", async () => {
    state.salesPool = [{ id: "sale-1" }, { id: "sale-2" }];
    state.userAlerts = sameUser(["a", "b"]);
    state.lockedSaleIds = new Set(["sale-2"]);

    const result = await runSmartAlertEvaluationBatch();

    // Les deux alertes ont écrit la vente libre, et aucune n'est marquée évaluée (leur date n'avance pas).
    expect(state.upserts.flat().map((row) => row.sale_id)).toEqual([
      "sale-1",
      "sale-2",
      "sale-1",
      "sale-2",
    ]);
    expect(result.failedAlertCount).toBe(2);
    expect(result.alertFailures[0].error).toBe(
      "1 alert match(es) deferred: sale locked or gone (55P03)",
    );
    expect(state.updates).toHaveLength(0);
    // Un seul appel par alerte et par lot : aucun rejeu qui attendrait le verrou.
    expect(state.matchRpcCalls).toBe(2);
  });

  it("fonction d'écriture absente : l'alerte échoue et n'est pas marquée évaluée, sans repli", async () => {
    state.salesPool = [{ id: "sale-1" }];
    state.userAlerts = sameUser(["a"]);
    state.upsertFunctionMissing = true;

    const result = await runSmartAlertEvaluationBatch();

    expect(result.failedAlertCount).toBe(1);
    expect(state.matchRpcCalls).toBe(1);
    expect(state.upserts.flat()).toEqual([]);
    expect(state.updates).toHaveLength(0);
  });

  it("journalise le message et le code d'une erreur qui n'est pas une Error", async () => {
    state.userAlerts = sameUser(["a", "b"]);
    state.failingAlerts = new Set(["a"]);

    await runSmartAlertEvaluationBatch();

    const logged = vi.mocked(console.error).mock.calls.map(([line]) => JSON.parse(String(line)));
    expect(logged).toContainEqual(
      expect.objectContaining({
        outcome: "alert_failed",
        alertId: "a",
        code: "57014",
        message: "canceling statement due to statement timeout",
      }),
    );
  });

  it("le compte échoue, avec le vrai motif, quand toutes ses alertes échouent", async () => {
    state.userAlerts = sameUser(["a", "b"]);
    state.failingAlerts = new Set(["a", "b"]);

    const result = await runSmartAlertEvaluationBatch();

    expect(result.failedUserCount).toBe(1);
    expect(result.failedAlertCount).toBe(2);
    expect(result.results[0].error).toBe(
      "2 alerte(s) en échec : canceling statement due to statement timeout (57014)",
    );
    expect(() => assertSmartAlertBatchComplete(result)).toThrow(/57014/);
    expect(state.updates).toHaveLength(0);
  });
});

describe("passage des alertes intelligentes : échecs partiels", () => {
  const result = (analysed: number, failed: number, error: string | null = "boom") => ({
    analysedUserCount: analysed,
    failedUserCount: failed,
    results: Array.from({ length: failed }, (_, index) => ({
      userId: `user-${index}`,
      ok: false,
      alertCount: 0,
      saleCount: 0,
      matchCount: 0,
      notificationCount: 0,
      failedAlertCount: 0,
      error,
    })),
  });

  it("réussit quand aucun compte n'a échoué ou qu'aucun n'a été analysé", () => {
    expect(() => assertSmartAlertBatchComplete(result(50, 0))).not.toThrow();
    expect(() => assertSmartAlertBatchComplete(result(0, 0))).not.toThrow();
  });

  it("réussit sous 20 % de comptes en échec", () => {
    expect(() => assertSmartAlertBatchComplete(result(10, 1))).not.toThrow();
    expect(() => assertSmartAlertBatchComplete(result(100, 19))).not.toThrow();
  });

  it("échoue à 20 % de comptes en échec ou plus, avec la première erreur", () => {
    expect(() => assertSmartAlertBatchComplete(result(10, 2))).toThrow(
      "Alertes intelligentes : 2 compte(s) en échec sur 10 analysé(s) (seuil 20 %) ; première erreur : boom.",
    );
    expect(() => assertSmartAlertBatchComplete(result(100, 20, null))).toThrow(
      "Alertes intelligentes : 20 compte(s) en échec sur 100 analysé(s) (seuil 20 %).",
    );
  });

  it("accepte un vrai passage sans échec", async () => {
    state.userAlerts = Array.from({ length: 5 }, (_, index) => alertRow(index));
    const run = await runSmartAlertEvaluationBatch();
    expect(run.failedUserCount).toBe(0);
    expect(() => assertSmartAlertBatchComplete(run)).not.toThrow();
  });
});

describe("alertes « Seulement les pépites »", () => {
  beforeEach(() => {
    state.userAlerts = [];
    state.salesPool = [];
    state.untouchedPool = [];
    state.salesDetails = {};
    state.detailCalls = [];
    state.getSalesCalls = [];
    state.updates = [];
    state.upserts = [];
    state.failingAlerts = new Set();
    state.lockedSaleIds = new Set();
    state.upsertFunctionMissing = false;
    state.matchRpcCalls = 0;
    state.pepiteIds = [];
    state.pepiteError = null;
    state.rpcCalls = [];
    state.tablesRead = [];
    state.discovery = false;
    state.existingNotifications = [];
    resetPepiteSaleIdsForAlertsCache();
  });

  const pepiteAlert = (index: number, overrides: Row = {}) =>
    alertRow(index, {
      advanced_criteria: { source: "sales_search", pepite_only: true },
      ...overrides,
    });

  it("ne retient que les ventes de la liste publique des pépites, avec la mention en texte", async () => {
    state.userAlerts = [pepiteAlert(1)];
    state.pepiteIds = ["sale-b"];
    state.salesPool = [{ id: "sale-a" }, { id: "SALE-B" }, { id: "sale-c" }];

    await runSmartAlertEvaluationBatch();

    const rows = state.upserts.flat();
    expect(rows.map((row) => row.sale_id)).toEqual(["SALE-B"]);
    expect(rows[0].match_reasons).toContain("pépite");
    // Aucun montant dans le résumé enregistré.
    expect(JSON.stringify(rows[0])).not.toMatch(/plafond|ceiling|probable|referenceCeiling/i);
  });

  it("compte Découverte : critères publics et mention « pépite », dans le résumé et dans l'instantané", async () => {
    state.discovery = true;
    state.userAlerts = [pepiteAlert(1, { alert_frequency: "weekly" })];
    state.pepiteIds = ["sale-b"];
    state.salesPool = [{ id: "sale-a" }, { id: "sale-b" }];

    await runSmartAlertEvaluationBatch();

    const rows = state.upserts.flat();
    expect(rows.map((row) => row.sale_id)).toEqual(["sale-b"]);
    const reasons = ["Critères publics correspondants", "pépite"];
    expect(rows[0].match_reasons).toEqual(reasons);
    expect(rows[0].match_snapshot).toMatchObject({
      audience: "discovery",
      match: { reasons },
    });
  });

  it("lit la liste PUBLIQUE (vide hors mode « on »), jamais la table privée, une seule fois pour tous les comptes", async () => {
    state.userAlerts = [pepiteAlert(1), pepiteAlert(2), alertRow(3)];
    state.pepiteIds = ["sale-b"];
    state.salesPool = [{ id: "sale-b" }];

    await runSmartAlertEvaluationBatch();

    expect(state.rpcCalls.filter((fn) => fn === "list_public_pepite_sale_ids")).toHaveLength(1);
    expect(state.tablesRead).not.toContain("auction_sale_pepites");
  });

  it("en mode shadow (liste vide) : aucune correspondance, et la lecture suit l'évaluation précédente", async () => {
    state.userAlerts = [pepiteAlert(1, { last_evaluated_at: "2026-10-08T06:15:00.000Z" })];
    state.pepiteIds = [];
    state.salesPool = [{ id: "sale-a" }];

    await runSmartAlertEvaluationBatch();

    expect(state.upserts.flat()).toEqual([]);
    expect(state.getSalesCalls[0].filters.updated_since).toBe("2026-10-08T05:15:00.000Z");
  });

  it("garde la fenêtre incrémentale et ajoute les pépites par identifiant : une vente le devient sans que sa ligne change", async () => {
    state.userAlerts = [pepiteAlert(1, { last_evaluated_at: "2026-10-08T06:15:00.000Z" })];
    state.pepiteIds = ["sale-b"];
    state.untouchedPool = [{ id: "sale-b" }, { id: "sale-c" }];

    await runSmartAlertEvaluationBatch();

    // Pas de relecture complète : la première lecture reste incrémentale.
    expect(state.getSalesCalls[0].filters.updated_since).toBe("2026-10-08T05:15:00.000Z");
    expect(state.getSalesCalls[0].filters.ids).toBeUndefined();
    expect(state.getSalesCalls[1].filters).toMatchObject({ ids: ["sale-b"] });
    expect(state.getSalesCalls).toHaveLength(2);
    expect(state.upserts.flat().map((row) => row.sale_id)).toEqual(["sale-b"]);
  });

  it("une alerte d'un autre critère du même compte ne relit rien de plus et n'évalue pas ces ventes", async () => {
    state.userAlerts = [
      pepiteAlert(1, { user_id: "user-1", last_evaluated_at: "2026-10-08T06:15:00.000Z" }),
      alertRow(2, { user_id: "user-1", last_evaluated_at: "2026-10-08T06:15:00.000Z" }),
    ];
    state.pepiteIds = ["sale-b"];
    state.untouchedPool = [{ id: "sale-b" }];
    state.salesPool = [{ id: "sale-new" }];

    await runSmartAlertEvaluationBatch();

    // Une seule lecture complète n'a eu lieu : la fenêtre incrémentale, puis les pépites par identifiant.
    expect(state.getSalesCalls.filter((call) => !call.filters.ids)).toHaveLength(1);
    expect(state.getSalesCalls[0].filters.updated_since).toBe("2026-10-08T05:15:00.000Z");
    const bySale = new Map<string, string[]>();
    for (const row of state.upserts.flat()) {
      bySale.set(String(row.sale_id), [
        ...(bySale.get(String(row.sale_id)) ?? []),
        String(row.alert_id),
      ]);
    }
    // sale-b (pépite, non modifiée) : seulement l'alerte « pépites » ; sale-new : seulement l'alerte plain.
    expect(bySale.get("sale-b")).toEqual(["alert-1"]);
    expect(bySale.get("sale-new")).toEqual(["alert-2"]);
  });

  it("sans pépite hors de la fenêtre, aucune lecture par identifiant", async () => {
    state.userAlerts = [pepiteAlert(1, { last_evaluated_at: "2026-10-08T06:15:00.000Z" })];
    state.pepiteIds = ["sale-b"];
    state.salesPool = [{ id: "sale-b" }];

    await runSmartAlertEvaluationBatch();

    expect(state.getSalesCalls).toHaveLength(1);
    expect(state.upserts.flat().map((row) => row.sale_id)).toEqual(["sale-b"]);
  });

  it("n'appelle pas la liste pour des alertes qui ne la demandent pas", async () => {
    state.userAlerts = [alertRow(1, { last_evaluated_at: "2026-10-08T06:15:00.000Z" })];

    await runSmartAlertEvaluationBatch();

    expect(state.rpcCalls).toEqual([]);
    expect(state.getSalesCalls[0].filters.updated_since).toBe("2026-10-08T05:15:00.000Z");
  });

  it("une liste illisible fait échouer l'alerte, qui garde sa date d'évaluation (reprise au passage suivant)", async () => {
    state.userAlerts = [pepiteAlert(1)];
    state.pepiteError = { code: "57014", message: "timeout" };
    state.salesPool = [{ id: "sale-b" }];
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    const result = await runSmartAlertEvaluationBatch();

    expect(result.failedAlertCount).toBe(1);
    expect(state.updates).toEqual([]);
    expect(state.upserts.flat()).toEqual([]);
  });

  it("une fonction absente fait échouer l'alerte, sans correspondance enregistrée", async () => {
    state.userAlerts = [pepiteAlert(1)];
    state.pepiteError = { code: "PGRST202", message: "absente" };
    state.salesPool = [{ id: "sale-b" }];

    const result = await runSmartAlertEvaluationBatch();

    expect(result.failedAlertCount).toBe(1);
    expect(state.upserts.flat()).toEqual([]);
  });
});

describe("isDpeClassSilentPass", () => {
  const switchAt = "2026-12-11T08:00:00.000Z";
  const env = { ALERT_DPE_CLASS_SWITCH_AT: switchAt };
  const dpeAlert = { dpe_classes: ["E"], last_evaluated_at: "2026-12-11T06:00:00.000Z" };

  it("suit la règle commune : première évaluation d'une alerte à critère DPE, dans les 48 heures", () => {
    expect(isDpeClassSilentPass(dpeAlert, "2026-12-11T09:00:00.000Z", env)).toBe(true);
    expect(isDpeClassSilentPass(dpeAlert, "2026-12-13T07:59:00.000Z", env)).toBe(true);
    expect(
      isDpeClassSilentPass(
        dpeAlert,
        new Date(Date.parse(switchAt) + SILENT_PASS_WINDOW_MS).toISOString(),
        env,
      ),
    ).toBe(false);
    expect(isDpeClassSilentPass(dpeAlert, "2026-12-11T07:00:00.000Z", env)).toBe(false);
    expect(isDpeClassSilentPass(dpeAlert, "2026-12-11T09:00:00.000Z", {})).toBe(false);
    expect(
      isDpeClassSilentPass(dpeAlert, "2026-12-11T09:00:00.000Z", {
        ALERT_DPE_CLASS_SWITCH_AT: "à la mise en ligne",
      }),
    ).toBe(false);
  });

  it("exclut une alerte sans critère DPE, jamais évaluée, ou déjà évaluée après la bascule", () => {
    const now = "2026-12-11T09:00:00.000Z";
    expect(isDpeClassSilentPass({ ...dpeAlert, dpe_classes: [] }, now, env)).toBe(false);
    expect(isDpeClassSilentPass({ ...dpeAlert, last_evaluated_at: null }, now, env)).toBe(false);
    expect(
      isDpeClassSilentPass(
        { ...dpeAlert, last_evaluated_at: "2026-12-11T08:30:00.000Z" },
        now,
        env,
      ),
    ).toBe(false);
  });

  it("ne lit pas la date de bascule des loyers, et inversement", () => {
    const now = "2026-12-11T09:00:00.000Z";
    expect(isDpeClassSilentPass(dpeAlert, now, { ALERT_RENT_BASIS_SWITCH_AT: switchAt })).toBe(
      false,
    );
    expect(
      isRentBasisSilentPass(
        { min_yield_pct: 6, last_evaluated_at: dpeAlert.last_evaluated_at },
        now,
        env,
      ),
    ).toBe(false);
  });
});

describe("isRentBasisSilentPass", () => {
  const switchAt = "2026-11-10T08:00:00.000Z";
  const env = { ALERT_RENT_BASIS_SWITCH_AT: switchAt };
  const yieldAlert = { min_yield_pct: 6, last_evaluated_at: "2026-11-10T06:00:00.000Z" };

  it("ne vaut que pour la première évaluation d'une alerte à rendement, dans les 48 heures", () => {
    expect(isRentBasisSilentPass(yieldAlert, "2026-11-10T09:00:00.000Z", env)).toBe(true);
    expect(isRentBasisSilentPass(yieldAlert, "2026-11-12T07:59:00.000Z", env)).toBe(true);
    // Hors fenêtre, avant le changement, sans marqueur ou avec un marqueur illisible.
    expect(
      isRentBasisSilentPass(
        yieldAlert,
        new Date(Date.parse(switchAt) + SILENT_PASS_WINDOW_MS).toISOString(),
        env,
      ),
    ).toBe(false);
    expect(isRentBasisSilentPass(yieldAlert, "2026-11-10T07:00:00.000Z", env)).toBe(false);
    expect(isRentBasisSilentPass(yieldAlert, "2026-11-10T09:00:00.000Z", {})).toBe(false);
    expect(
      isRentBasisSilentPass(yieldAlert, "2026-11-10T09:00:00.000Z", {
        ALERT_RENT_BASIS_SWITCH_AT: "bientôt",
      }),
    ).toBe(false);
  });

  it("exclut une alerte sans rendement, jamais évaluée, ou déjà évaluée après le changement", () => {
    const now = "2026-11-10T09:00:00.000Z";
    expect(isRentBasisSilentPass({ ...yieldAlert, min_yield_pct: null }, now, env)).toBe(false);
    expect(isRentBasisSilentPass({ ...yieldAlert, last_evaluated_at: null }, now, env)).toBe(false);
    expect(
      isRentBasisSilentPass(
        { ...yieldAlert, last_evaluated_at: "2026-11-10T08:30:00.000Z" },
        now,
        env,
      ),
    ).toBe(false);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;

const db = vi.hoisted(() => ({
  prefs: null as Row | null,
  activeAlerts: [] as Row[],
  /** Ventes relues avant l'envoi ; une vente absente d'ici n'est plus au catalogue. */
  sales: [] as Row[],
  /** Lectures de ventes qui échouent, dans l'ordre ; les suivantes réussissent. */
  failingSaleReads: 0,
  /** Une lecture qui demande cette vente échoue toujours. */
  unreadableSaleId: null as string | null,
  saleReads: 0,
  /** Lignes supprimées de la file, avec les conditions de la suppression. */
  deletes: [] as Array<Record<string, unknown>>,
  /** Notification dont l'écriture échoue. */
  unwritableId: null as string | null,
  updates: [] as Array<{ table: string; patch: Row; filters: Record<string, unknown> }>,
  plan: { hasAnalysisAccess: true },
  user: { email: "client@example.test", email_confirmed_at: "2026-09-01T09:00:00Z" } as Row,
  /** Liste publique des pépites lue au moment de l'envoi (`list_public_pepite_sale_ids`). */
  pepiteIds: [] as string[],
  pepiteError: null as unknown,
  rpcCalls: [] as string[],
  /** Écritures du journal des envois (`record_email_send`), comptées à part des lectures de pépites. */
  sendLogCalls: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/integrations/supabase/client.server", () => {
  const client = {
    async rpc(fn: string, args?: Record<string, unknown>) {
      if (fn === "record_email_send") {
        db.sendLogCalls.push(args ?? {});
        return { data: "log-1", error: null };
      }
      db.rpcCalls.push(fn);
      return db.pepiteError
        ? { data: null, error: db.pepiteError }
        : { data: db.pepiteIds, error: null };
    },
    auth: {
      admin: {
        getUserById: async () => ({ data: { user: db.user }, error: null }),
      },
    },
    from(table: string) {
      const filters: Record<string, unknown> = {};
      let patch: Row | null = null;
      let deleting = false;
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq(column: string, value: unknown) {
          filters[column] = value;
          return chain;
        },
        in(column: string, values: unknown[]) {
          filters[column] = values;
          return chain;
        },
        delete() {
          deleting = true;
          return chain;
        },
        update(value: Row) {
          patch = value;
          return chain;
        },
        maybeSingle: async () => ({
          data: table === "user_notification_preferences" ? db.prefs : null,
          error: null,
        }),
        then(resolve: (value: { data: unknown; error: unknown }) => void) {
          if (table === "auction_sales") {
            db.saleReads += 1;
            const ids = filters.id as unknown[];
            const failing =
              db.saleReads <= db.failingSaleReads || ids.includes(db.unreadableSaleId);
            return resolve(
              failing
                ? { data: null, error: { code: "57014", message: "statement timeout" } }
                : { data: db.sales.filter((sale) => ids.includes(sale.id)), error: null },
            );
          }
          if (patch && filters.id === db.unwritableId) {
            return resolve({ data: null, error: { code: "57014", message: "timeout" } });
          }
          if (deleting) db.deletes.push({ ...filters });
          if (patch) db.updates.push({ table, patch, filters: { ...filters } });
          return resolve({ data: table === "user_alerts" ? db.activeAlerts : [], error: null });
        },
      };
      return chain;
    },
  };
  return { supabaseAdmin: client };
});
vi.mock("@/lib/entitlements.server", () => ({ resolvePlanEntitlements: async () => db.plan }));
vi.mock("@/lib/system-auth", () => ({
  systemAuthForUser: async (userId: string) => ({ userId, supabase: {}, claims: {} }),
}));

import { dispatchQueuedEmailAlertNotifications, readUserEmail } from "./email-alerts";

const env = {
  RESEND_API_KEY: "re_test",
  ALERT_EMAIL_FROM: "Immojudis <alertes@immojudis.fr>",
  NEXT_PUBLIC_APP_URL: "https://immojudis.example",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-test-key",
};
const userId = "7d335032-e935-4550-9347-ed22b0f63449";
const alertId = "11111111-2222-4333-8444-555555555555";

/** Vente au tribunal, à venir et sans prix d'adjudication. */
function currentSale(index: number, extra: Row = {}): Row {
  return {
    id: `sale-${index}`,
    status: "upcoming",
    sale_date: "2099-11-12T13:00:00+00:00",
    starting_price_eur: 95_000,
    adjudication_price_eur: null,
    sale_venue_type: "tribunal",
    sale_window: null,
    sale_session: null,
    sale_timezone: null,
    ...extra,
  };
}

function notification(index: number) {
  return {
    id: `6b6b42a1-b719-48cc-9c9f-f0c9f707e1${index}0`,
    user_id: userId,
    alert_id: alertId,
    sale_id: `sale-${index}`,
    notification_kind: "daily_digest",
    created_at: "2026-12-20T06:15:00.000Z",
    notification_snapshot: {
      alert: { id: alertId, name: "Bordeaux" },
      sale: { id: `sale-${index}`, title: `Vente ${index}`, city: "Bordeaux" },
      match: { reasons: ["Budget respecté"] },
    },
  } as never;
}

describe("dispatch des emails d'alerte", () => {
  beforeEach(() => {
    db.prefs = {
      alert_email_enabled: true,
      alert_email_consented_at: "2026-09-01T10:00:00Z",
    };
    db.activeAlerts = [{ id: alertId }];
    db.updates = [];
    db.deletes = [];
    db.unwritableId = null;
    db.sales = [1, 2, 3].map((index) => currentSale(index));
    db.failingSaleReads = 0;
    db.unreadableSaleId = null;
    db.saleReads = 0;
    db.plan = { hasAnalysisAccess: true };
    db.user = { email: "client@example.test", email_confirmed_at: "2026-09-01T09:00:00Z" };
    db.pepiteIds = [];
    db.pepiteError = null;
    db.rpcCalls = [];
    db.sendLogCalls = [];
  });

  it("n'écrit pas à une adresse non confirmée : rien n'est envoyé, les envois sont marqués en échec", async () => {
    db.user = { email: "client@example.test", email_confirmed_at: null };
    const fetchMock = vi.fn(async () => Response.json({ id: "email_1" }));

    const summary = await dispatchQueuedEmailAlertNotifications({
      notifications: [notification(1)],
      env,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(summary.sentCount).toBe(0);
    expect(summary.failedCount).toBe(1);
    expect(db.updates.filter((update) => update.patch.delivery_status === "failed")).toHaveLength(
      1,
    );
  });

  it("envoie un seul email pour N ventes trouvées pour un même utilisateur", async () => {
    const fetchMock = vi.fn(async () => Response.json({ id: "email_1" }));

    const summary = await dispatchQueuedEmailAlertNotifications({
      notifications: [notification(1), notification(2), notification(3)],
      env,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(summary.sentCount).toBe(3);
    expect(db.updates.filter((update) => update.patch.delivery_status === "sent")).toHaveLength(3);
  });

  it("annule les emails d'un utilisateur désinscrit entre-temps, sans rien envoyer", async () => {
    db.prefs = { alert_email_enabled: false, alert_email_consented_at: "2026-09-01T10:00:00Z" };
    const fetchMock = vi.fn(async () => Response.json({ id: "email_1" }));

    const summary = await dispatchQueuedEmailAlertNotifications({
      notifications: [notification(1), notification(2)],
      env,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(summary.sentCount).toBe(0);
    expect(summary.skippedCount).toBe(2);
    expect(db.updates).toContainEqual(
      expect.objectContaining({
        patch: expect.objectContaining({ delivery_status: "cancelled" }),
        filters: expect.objectContaining({ user_id: userId, delivery_status: "queued" }),
      }),
    );
  });

  it("annule les emails quand l'abonnement Analyse a pris fin", async () => {
    db.plan = { hasAnalysisAccess: false };
    const fetchMock = vi.fn(async () => Response.json({ id: "email_1" }));

    const summary = await dispatchQueuedEmailAlertNotifications({
      notifications: [notification(1)],
      env,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(summary.skippedCount).toBe(1);
  });

  it("envoie au compte Découverte son récapitulatif public, jamais une analyse en attente", async () => {
    db.plan = { hasAnalysisAccess: false };
    const fetchMock = vi.fn(async () => Response.json({ id: "email_1" }));
    const discovery = notification(1) as unknown as { notification_snapshot: Row };
    discovery.notification_snapshot = { ...discovery.notification_snapshot, audience: "discovery" };

    const summary = await dispatchQueuedEmailAlertNotifications({
      notifications: [discovery as never, notification(2)],
      env,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(summary.sentCount).toBe(1);
    expect(summary.skippedCount).toBe(1);
  });

  it("sans configuration d'envoi, ne part rien et nomme les variables manquantes", async () => {
    const fetchMock = vi.fn(async () => Response.json({ id: "email_1" }));
    const {
      RESEND_API_KEY: _key,
      ALERT_EMAIL_FROM: _from,
      ...withoutResend
    } = env as Record<string, string>;

    const summary = await dispatchQueuedEmailAlertNotifications({
      notifications: [notification(1), notification(2)],
      env: withoutResend,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ configured: false, candidateCount: 2, skippedCount: 2 });
    expect(summary.missing).toEqual(expect.arrayContaining(["RESEND_API_KEY", "ALERT_EMAIL_FROM"]));
  });

  it("une fois configuré, ne signale aucune variable manquante", async () => {
    const fetchMock = vi.fn(async () => Response.json({ id: "email_1" }));
    const summary = await dispatchQueuedEmailAlertNotifications({
      notifications: [notification(1)],
      env,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(summary).toMatchObject({ configured: true, missing: [] });
  });

  it("annule sans l'envoyer un email en file depuis plus de six jours, et envoie le récent", async () => {
    const now = new Date("2026-11-10T09:30:00.000Z");
    const old = { ...(notification(1) as object), scheduled_for: "2026-11-04T09:00:00.000Z" };
    const recent = { ...(notification(2) as object), scheduled_for: "2026-11-09T09:00:00.000Z" };
    const fetchMock = vi.fn(async () => Response.json({ id: "email_1" }));

    const summary = await dispatchQueuedEmailAlertNotifications({
      notifications: [old, recent] as never,
      now,
      env,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(summary.sentCount).toBe(1);
    expect(summary.skippedCount).toBe(1);
    expect(
      db.updates.filter((update) => update.patch.delivery_status === "cancelled"),
    ).toHaveLength(1);
  });

  it("ne notifie pas pour une alerte supprimée ou en pause", async () => {
    db.activeAlerts = [];
    const fetchMock = vi.fn(async () => Response.json({ id: "email_1" }));

    const summary = await dispatchQueuedEmailAlertNotifications({
      notifications: [notification(1)],
      env,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(summary.skippedCount).toBe(1);
  });
});

describe("readUserEmail", () => {
  it("ne rend que l'adresse d'un compte qui l'a confirmée", async () => {
    db.user = { email: " client@example.test ", email_confirmed_at: "2026-09-01T09:00:00Z" };
    await expect(readUserEmail(userId)).resolves.toBe("client@example.test");
    db.user = { email: "client@example.test", email_confirmed_at: null };
    await expect(readUserEmail(userId)).resolves.toBeNull();
    db.user = { email: null, email_confirmed_at: "2026-09-01T09:00:00Z" };
    await expect(readUserEmail(userId)).resolves.toBeNull();
  });
});

describe("mention « pépite » au moment de l'envoi", () => {
  const pepiteNotification = (index: number) => {
    const base = notification(index) as unknown as { notification_snapshot: Row };
    base.notification_snapshot = {
      ...base.notification_snapshot,
      match: { reasons: ["pépite", "Budget respecté"] },
    };
    return base as never;
  };
  const sentBody = (fetchMock: ReturnType<typeof vi.fn>) =>
    JSON.parse(String((fetchMock.mock.calls[0] as unknown[][])[1]?.["body" as never] ?? "{}")) as {
      text: string;
      html: string;
    };

  beforeEach(() => {
    db.prefs = {
      alert_email_enabled: true,
      alert_email_consented_at: "2026-09-01T10:00:00Z",
    };
    db.activeAlerts = [{ id: alertId }];
    db.updates = [];
    db.deletes = [];
    db.unwritableId = null;
    db.sales = [1, 2, 3].map((index) => currentSale(index));
    db.failingSaleReads = 0;
    db.unreadableSaleId = null;
    db.saleReads = 0;
    db.plan = { hasAnalysisAccess: true };
    db.user = { email: "client@example.test", email_confirmed_at: "2026-09-01T09:00:00Z" };
    db.pepiteIds = [];
    db.pepiteError = null;
    db.rpcCalls = [];
    db.sendLogCalls = [];
  });

  async function send(notifications: unknown[]) {
    const fetchMock = vi.fn(async () => Response.json({ id: "email_1" }));
    await dispatchQueuedEmailAlertNotifications({
      notifications: notifications as never,
      env,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    return sentBody(fetchMock as never);
  }

  it("garde la mention quand la vente est toujours dans la liste publique des pépites", async () => {
    db.pepiteIds = ["sale-1"];
    const body = await send([pepiteNotification(1)]);
    expect(body.text).toContain("Pépite : Repère calculé automatiquement");
    expect(db.rpcCalls).toEqual(["list_public_pepite_sale_ids"]);
    // L'envoi est journalisé au gabarit « alert », rattaché au compte, sans corps.
    expect(db.sendLogCalls).toHaveLength(1);
    expect(db.sendLogCalls[0]).toMatchObject({
      p_template_key: "alert",
      p_category: "alert",
      p_mode: "on",
    });
    expect(JSON.stringify(db.sendLogCalls[0])).not.toContain("Pépite : Repère");
  });

  it("retire la mention quand la vente n'est plus une pépite (arrêt d'urgence, mode shadow)", async () => {
    db.pepiteIds = [];
    const body = await send([pepiteNotification(1)]);
    expect(body.text).not.toMatch(/pépite/i);
    expect(body.html).not.toMatch(/pépite/i);
    // Les autres critères restent.
    expect(body.text).toContain("Budget respecté");
  });

  it("retire la mention quand la liste est illisible : on n'affirme rien qu'on n'a pas vérifié", async () => {
    db.pepiteError = { code: "57014" };
    const body = await send([pepiteNotification(1)]);
    expect(body.text).not.toMatch(/pépite/i);
  });

  const journalOf = () =>
    db.updates
      .filter((update) => update.table === "user_alert_notifications")
      .map(
        (update) =>
          (update.patch.notification_snapshot as { emailDelivery: Row }).emailDelivery
            .pepiteMentioned,
      );

  it("journalise la mention réellement envoyée, pas celle du résumé d'origine", async () => {
    db.pepiteIds = ["sale-1"];
    await send([pepiteNotification(1), pepiteNotification(2), notification(3)]);
    expect(journalOf()).toEqual([true, false, false]);
  });

  it("journalise « sans mention » quand la vente a quitté la liste publique", async () => {
    db.pepiteIds = [];
    await send([pepiteNotification(1)]);
    expect(journalOf()).toEqual([false]);
  });

  it("ne lit pas la liste pour une notification sans mention", async () => {
    await send([notification(1)]);
    expect(db.rpcCalls).toEqual([]);
  });
});

describe("ventes relues avant l'envoi", () => {
  beforeEach(() => {
    db.prefs = { alert_email_enabled: true, alert_email_consented_at: "2026-09-01T10:00:00Z" };
    db.activeAlerts = [{ id: alertId }];
    db.updates = [];
    db.deletes = [];
    db.unwritableId = null;
    db.sales = [];
    db.failingSaleReads = 0;
    db.unreadableSaleId = null;
    db.saleReads = 0;
    db.plan = { hasAnalysisAccess: true };
    db.user = { email: "client@example.test", email_confirmed_at: "2026-09-01T09:00:00Z" };
    db.pepiteIds = [];
    db.pepiteError = null;
  });

  const now = new Date("2026-12-28T07:30:00Z");

  function detected(index: number, sale: Row = {}, match: Row = {}, extra: Row = {}) {
    const base = notification(index) as unknown as { notification_snapshot: Record<string, Row> };
    return {
      ...base,
      ...extra,
      notification_snapshot: {
        ...base.notification_snapshot,
        sale: {
          ...base.notification_snapshot.sale,
          saleDate: "2027-01-12T13:00:00+00:00",
          startingPriceEur: 95_000,
          ...sale,
        },
        match: { ...base.notification_snapshot.match, ...match },
      },
    };
  }

  async function dispatch(notifications: unknown[], at = now) {
    const fetchMock = vi.fn(async () => Response.json({ id: "email_1" }));
    const summary = await dispatchQueuedEmailAlertNotifications({
      notifications: notifications as never,
      now: at,
      env,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const bodies = (fetchMock.mock.calls as unknown as Array<[string, { body: string }]>).map(
      ([, init]) => JSON.parse(init.body) as { subject: string; text: string; html: string },
    );
    return { summary, bodies };
  }
  const statuses = () => db.updates.map(({ patch }) => patch.delivery_status);

  it.each([
    ["annulée", { status: "cancelled" }],
    ["retirée", { status: "withdrawn" }],
    ["adjugée", { status: "adjudicated" }],
    ["au prix d'adjudication connu", { adjudication_price_eur: 120_000 }],
    ["passée", { sale_date: "2026-12-27T13:00:00+00:00" }],
    [
      "close",
      {
        sale_date: "2026-12-28T06:00:00Z",
        sale_venue_type: "notary",
        sale_window: { opens_at: "2026-12-20T09:00:00Z", closes_at: "2026-12-28T06:00:00Z" },
      },
    ],
    ["masquée puis annulée", { status: "cancelled", catalogue_quarantined: true }],
  ])("écarte une vente %s sans envoyer d'email vide", async (_name, extra) => {
    db.sales = [currentSale(1, extra)];
    const { summary, bodies } = await dispatch([detected(1)]);
    expect(bodies).toEqual([]);
    expect(summary).toMatchObject({ sentCount: 0, failedCount: 0, skippedCount: 1 });
    // Retirée de la file, pas annulée : redatée, elle s'annonce.
    expect(statuses()).toEqual([]);
    expect(db.deletes).toHaveLength(1);
  });

  it("annonce une vente reportée avec sa nouvelle date, et elle seule", async () => {
    db.sales = [
      currentSale(1, {
        status: "postponed",
        sale_date: "2027-03-12T13:30:00+00:00",
        sale_date_role: "new_hearing",
      }),
    ];
    const { summary, bodies } = await dispatch([detected(1)]);
    expect(summary).toMatchObject({ sentCount: 1, skippedCount: 0 });
    expect(bodies[0].subject).toContain("audience le 12 mars 2027");
    expect(bodies[0].text).toContain("Audience : 12 mars 2027 à 14 h 30");
    for (const part of [bodies[0].text, bodies[0].html]) {
      expect(part).not.toContain("12 janvier 2027");
      expect(part).not.toMatch(/report[ée]|à confirmer/i);
    }
  });

  it("écarte une vente qui n'existe plus et garde les autres", async () => {
    db.sales = [currentSale(2)];
    const { summary, bodies } = await dispatch([detected(1), detected(2)]);
    expect(summary).toMatchObject({ sentCount: 1, skippedCount: 1 });
    expect(bodies[0].subject).toContain("Vente 2");
    expect(bodies[0].text).not.toContain("Vente 1");
  });

  it("écrit la date et la mise à prix du jour, sans l'écart calculé sur l'ancien prix", async () => {
    db.sales = [
      currentSale(1, { sale_date: "2027-02-03T13:00:00+00:00", starting_price_eur: 80_000 }),
    ];
    const { bodies } = await dispatch([
      detected(
        1,
        {},
        { marketDiscountPct: 34, reasons: ["écart marché", "prix au m²", "terrain"] },
      ),
    ]);
    const { subject, text, html } = bodies[0];
    expect(subject).toContain("audience le 3 février 2027");
    expect(text).toMatch(/Audience : 3 février 2027 à 14 h 00 · Mise à prix : 80\s000\s€/);
    for (const part of [text, html]) {
      expect(part).not.toContain("12 janvier 2027");
      expect(part).not.toMatch(/95\s000/);
      expect(part).not.toContain("référence DVF");
      expect(part).not.toContain("prix au m²");
    }
    expect(text).toContain("Critères détectés : terrain");
  });

  it("garde l'écart avec le marché tant que la mise à prix n'a pas changé", async () => {
    db.sales = [currentSale(1)];
    const { bodies } = await dispatch([detected(1, {}, { marketDiscountPct: 34 })]);
    expect(bodies[0].text).toContain("référence DVF");
  });

  it("écrit l'heure du lieu pour une vente d'outre-mer", async () => {
    // 20 h le 14 janvier à Cayenne, déjà le 15 à Paris.
    db.sales = [
      currentSale(1, { sale_date: "2027-01-14T23:00:00+00:00", sale_timezone: "America/Cayenne" }),
    ];
    const { bodies } = await dispatch([detected(1)]);
    expect(bodies[0].subject).toContain("audience le 14 janvier 2027");
    expect(bodies[0].text).toContain("Audience : 14 janvier 2027 à 20 h 00 (heure locale)");
  });

  it("nomme l'ouverture et la clôture d'une vente ouverte sur plusieurs jours", async () => {
    const sale_window = { opens_at: "2027-01-10T09:00:00Z", closes_at: "2027-01-14T15:00:00Z" };
    db.sales = [
      currentSale(1, {
        sale_date: "2027-01-14T15:00:00+00:00",
        sale_venue_type: "notary",
        sale_window,
      }),
    ];
    const { bodies } = await dispatch([detected(1)]);
    expect(bodies[0].subject).toContain("clôture le 14 janvier 2027");
    expect(bodies[0].text).toContain(
      "Ouverture : 10 janvier 2027 à 10 h 00 · Clôture : 14 janvier 2027 à 16 h 00",
    );
    expect(bodies[0].html).toContain("Clôture");
    expect(bodies[0].text).not.toContain("Audience");
  });

  it("écrit « Date de vente » hors du tribunal, sans heure quand elle n'est pas connue", async () => {
    db.sales = [
      currentSale(1, { sale_date: "2027-01-14T00:00:00+00:00", sale_venue_type: "notary" }),
    ];
    const { bodies } = await dispatch([detected(1)]);
    expect(bodies[0].subject).toContain("vente le 14 janvier 2027");
    expect(bodies[0].text).toContain("Date de vente : 14 janvier 2027 · Mise à prix");
  });

  const idOf = (row: unknown) => (row as { id: string }).id;

  it.each([
    ["reportée", { status: "postponed" }],
    ["reportée, à la date déjà passée", { status: "postponed", sale_date: "2026-12-01T13:00:00Z" }],
    [
      "reportée à une nouvelle date, passée elle aussi",
      { status: "postponed", sale_date: "2026-12-01T13:00:00Z", sale_date_role: "new_hearing" },
    ],
    ["masquée", { catalogue_quarantined: true }],
    ["masquée par son statut", { status: "quarantined" }],
  ])("retire de la file, sans l'annuler, l'email d'une vente %s", async (_name, extra) => {
    db.sales = [currentSale(1, extra)];
    const { summary, bodies } = await dispatch([detected(1)]);
    expect(bodies).toEqual([]);
    expect(summary).toMatchObject({ sentCount: 0, failedCount: 0, skippedCount: 1 });
    expect(db.updates).toEqual([]);
    // Jamais la notification dans l'application, ni un email déjà parti.
    expect(db.deletes).toEqual([
      { id: [idOf(detected(1))], delivery_channel: "email", delivery_status: "queued" },
    ]);
  });

  it("annule l'email d'une vente reportée quand l'alerte est en pause", async () => {
    db.activeAlerts = [];
    db.sales = [currentSale(1, { status: "postponed" })];
    await dispatch([detected(1)]);
    expect(statuses()).toEqual(["cancelled"]);
    expect(db.deletes).toEqual([]);
  });

  it("ne marque en échec que les ventes de l'email qui n'a pas pu partir", async () => {
    db.user = { email: "client@example.test", email_confirmed_at: null };
    db.sales = [currentSale(1, { status: "postponed" }), currentSale(2)];
    const { summary } = await dispatch([detected(1), detected(2)]);
    expect(summary).toMatchObject({ failedCount: 1, skippedCount: 1 });
    expect(statuses()).toEqual(["failed"]);
  });

  it.each([
    ["la mise à prix du jour dépasse le budget", { max_price_eur: 90_000 }, {}],
    [
      "la date du jour sort de la période",
      { advanced_criteria: { max_sale_date: "2027-01-31" } },
      { sale_date: "2027-02-03T13:00:00+00:00" },
    ],
  ])("n'annonce pas une vente quand %s", async (_name, criteria, extra) => {
    db.activeAlerts = [{ id: alertId, ...criteria }];
    db.sales = [currentSale(1, extra)];
    const { bodies } = await dispatch([detected(1)]);
    expect(bodies).toEqual([]);
    // Ses valeurs peuvent encore changer : elle n'est pas annulée.
    expect(db.updates).toEqual([]);
    expect(db.deletes).toHaveLength(1);
  });

  it("sert les comptes suivants quand une écriture échoue, et marque les autres ventes du compte", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const other = "7d335032-e935-4550-9347-ed22b0f63450";
    db.sales = [currentSale(1), currentSale(2), currentSale(3)];
    db.unwritableId = idOf(detected(1));
    const { summary, bodies } = await dispatch([
      detected(1),
      detected(2),
      detected(3, {}, {}, { user_id: other }),
    ]);
    expect(bodies).toHaveLength(2);
    expect(summary).toMatchObject({ sentCount: 1, leftInQueueCount: 2 });
    const sent = db.updates.filter(({ patch }) => patch.delivery_status === "sent");
    expect(sent.map(({ filters }) => filters.id)).toEqual([idOf(detected(2)), idOf(detected(3))]);
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  it("garde dans l'historique les valeurs écrites dans l'email", async () => {
    db.sales = [
      currentSale(1, { sale_date: "2027-02-03T13:00:00+00:00", starting_price_eur: 80_000 }),
    ];
    await dispatch([
      detected(1, {}, { marketDiscountPct: 34, reasons: ["prix au m²", "terrain"] }),
    ]);
    expect(db.updates[0].patch).toMatchObject({
      delivery_status: "sent",
      notification_snapshot: {
        sale: { saleDate: "2027-02-03T13:00:00+00:00", startingPriceEur: 80_000 },
        match: { marketDiscountPct: null, reasons: ["terrain"] },
        emailDelivery: { status: "sent" },
      },
    });
  });

  it("range les ventes par date, la plus proche d'abord, et cache les plus lointaines", async () => {
    const days = [20, 5, 12, 3, 18, 7, 9, 14, 16, 1, 22];
    db.sales = days.map((day, index) =>
      currentSale(index, { sale_date: `2027-01-${String(day).padStart(2, "0")}T13:00:00+00:00` }),
    );
    db.sales.push(currentSale(11, { sale_date: null }));
    const { bodies } = await dispatch([11, ...days.keys()].map((index) => detected(index)));
    const shown = [...bodies[0].text.matchAll(/Audience : (\d+)(?:er)? janvier/g)].map(([, day]) =>
      Number(day),
    );
    expect(shown).toEqual([1, 3, 5, 7, 9, 12, 14, 16, 18, 20]);
    expect(bodies[0].text).toContain("… et 2 autres ventes");
  });

  it("relit une seconde fois un paquet en échec", async () => {
    db.sales = [currentSale(1)];
    db.failingSaleReads = 1;
    const { summary } = await dispatch([detected(1)]);
    expect(summary).toMatchObject({ sentCount: 1, leftInQueueCount: 0 });
  });

  it("ne laisse en file que le compte dont une vente n'a pas pu être lue", async () => {
    const other = "7d335032-e935-4550-9347-ed22b0f63450";
    // La vente illisible est dans le premier paquet de cent, celle de l'autre compte dans le second.
    const first = Array.from({ length: 100 }, (_, index) => detected(index));
    const second = detected(100, {}, {}, { user_id: other });
    db.sales = [currentSale(100)];
    db.unreadableSaleId = "sale-42";
    const { summary, bodies } = await dispatch([...first, second]);
    expect(bodies).toHaveLength(1);
    expect(summary).toMatchObject({ sentCount: 1, failedCount: 0, leftInQueueCount: 100 });
    expect(statuses()).toEqual(["sent"]);
  });

  it("lit chaque vente une seule fois pour tous les comptes", async () => {
    db.sales = [currentSale(1), currentSale(2)];
    const other = "7d335032-e935-4550-9347-ed22b0f63450";
    const { bodies } = await dispatch([
      detected(1),
      detected(2),
      detected(1, {}, {}, { user_id: other }),
      detected(2, {}, {}, { user_id: other }),
    ]);
    expect(bodies).toHaveLength(2);
    expect(db.saleReads).toBe(1);
  });
});

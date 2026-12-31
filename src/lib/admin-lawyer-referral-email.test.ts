import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock("@/lib/admin-auth.server", () => ({
  assertAdminAuth: async () => ({ isAdmin: true, userId: "admin" }),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: mocks.from, rpc: async () => ({ data: null, error: null }) },
}));

import {
  adminLawyerReferralUpdateInputSchema,
  updateAdminLawyerReferralRequest,
} from "@/lib/admin-lawyer-referrals";
import { lawyerEmailOutstanding, readLawyerEmailTrace } from "@/lib/lawyer-referral-delivery";

const REQUEST_ID = "11111111-1111-4111-8111-111111111111";
const A = "22222222-2222-4222-8222-222222222222";
const B = "33333333-3333-4333-8333-333333333333";

type Row = Record<string, unknown> & { metadata: Record<string, unknown> };
/** Panne simulée d'une opération de la base, une fois. */
type Fault = "read-lawyer" | "write-trace" | null;

let row: Row;
let version: number;
/** Comme l'API : microsecondes et décalage horaire, plus précis qu'une date JavaScript. */
const updatedAt = () => `2026-07-06T10:00:00.12345${version}+00:00`;
let fault: Fault;
/** Emails réellement partis, par clé d'idempotence, et réponse imposée au prochain appel. */
let sent: Map<string, { id: string; to: string }>;
let nextResponse: (() => Response | Promise<Response>) | null;

/** `metadata->a->>b` ou `colonne`. */
function readPath(source: Row, path: string): unknown {
  return path
    .split(/->>?/)
    .reduce<unknown>((value, key) => (value as Record<string, unknown> | null)?.[key], source);
}

function table(name: string) {
  const filters: Array<[string, unknown]> = [];
  let update: Record<string, unknown> | null = null;
  async function run() {
    if (name === "referenced_lawyers") {
      const id = filters.find(([column]) => column === "id")?.[1];
      // La vérification d'éligibilité passe ; la lecture de l'adresse, elle, demande `email`.
      if (fault === "read-lawyer" && selected.includes("email")) {
        fault = null;
        return { data: null, error: new Error("lecture impossible") };
      }
      return {
        data: {
          id,
          display_name: id === A ? "Me A" : "Me B",
          email: id === A ? "a@example.test" : "b@example.test",
          status: "active",
          paid_placement_status: "active",
          accepts_judicial_auctions: true,
          paid_placement_starts_at: null,
          paid_placement_ends_at: null,
        },
        error: null,
      };
    }
    if (update && !("status" in update) && fault === "write-trace") {
      fault = null;
      return { data: null, error: new Error("écriture impossible") };
    }
    const matches = filters.every(([path, value]) => readPath(row, path) === value);
    if (!matches) return { data: null, error: null };
    if (update) {
      version += 1;
      row = structuredClone({ ...row, ...update, updated_at: updatedAt() }) as Row;
    }
    return { data: structuredClone(row), error: null };
  }
  let selected = "";
  const builder = {
    select: (columns: string) => ((selected = columns), builder),
    update: (values: Record<string, unknown>) => ((update = values), builder),
    eq: (column: string, value: unknown) => (filters.push([column, value]), builder),
    is: (column: string, value: unknown) => (filters.push([column, value]), builder),
    in: async () => ({ data: [], error: null }),
    single: run,
    maybeSingle: run,
  };
  return builder;
}

/** Enregistre depuis la version en base, comme un écran à jour ; `updatedAt` en impose une autre. */
const save = (fields: Record<string, unknown> = {}) =>
  updateAdminLawyerReferralRequest({
    authToken: "token",
    input: adminLawyerReferralUpdateInputSchema.parse({
      id: REQUEST_ID,
      updatedAt: row.updated_at,
      status: "sent_to_lawyer",
      requestedLawyerId: A,
      ...fields,
    }),
  });

const outstanding = () =>
  lawyerEmailOutstanding({
    status: String(row.status),
    lawyerId: row.requested_lawyer_id as string,
    sentAt: row.sent_at as string,
    trace: readLawyerEmailTrace(row.metadata),
  });
/** Une autre écriture passe : comme en base, la version change avec elle. */
const writeElsewhere = (fields: Partial<Row>) => {
  version += 1;
  row = { ...row, ...fields, updated_at: updatedAt() };
};
const previousDeliveries = () => row.metadata.previous_lawyer_deliveries;
/** Ligne de journal d'un email parti à A sans trace écrite : elle ne porte que des identifiants. */
const unrecorded = (code: string, messageId: string) =>
  JSON.stringify({
    scope: "admin.lawyer-referrals.sent-email-not-recorded",
    code,
    requestId: REQUEST_ID,
    lawyerId: A,
    messageId,
  });
const recipients = () => [...sent.values()].map((email) => email.to);

beforeEach(() => {
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("ALERT_EMAIL_FROM", "Immojudis <alertes@example.test>");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://immojudis.example");
  fault = null;
  version = 0;
  sent = new Map();
  nextResponse = null;
  row = {
    id: REQUEST_ID,
    status: "manual_review",
    matching_status: "matched",
    requested_lawyer_id: A,
    requester_email: "acheteur@example.test",
    preferred_contact_method: "email",
    sale_snapshot: { title: "Appartement" },
    assigned_at: null,
    sent_at: null,
    responded_at: null,
    metadata: {},
    updated_at: updatedAt(),
  };
  mocks.from.mockImplementation(table);
  // Resend : une clé déjà utilisée rend le premier envoi, sans en faire un second.
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const forced = nextResponse;
    nextResponse = null;
    if (forced) return forced();
    const key = (init.headers as Record<string, string>)["idempotency-key"];
    const email = sent.get(key) ?? {
      id: `email-${sent.size + 1}`,
      to: JSON.parse(String(init.body)).to[0],
    };
    sent.set(key, email);
    return Response.json({ id: email.id });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("email d'une mise en relation : panne puis reprise", () => {
  it("lecture de l'avocat en échec : rien n'est dit envoyé, la reprise envoie", async () => {
    fault = "read-lawyer";
    const first = await save();
    expect(first.emailDelivery).toMatchObject({ status: "failed", lawyer_id: A });
    expect(recipients()).toEqual([]);
    expect(outstanding()).toBe(true);

    const second = await save();
    expect(second.emailDelivery?.status).toBe("sent");
    expect(recipients()).toEqual(["a@example.test"]);
    expect(outstanding()).toBe(false);
  });

  it("trace non écrite après l'envoi : incident au journal, demande à confirmer, un seul email à la reprise", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    fault = "write-trace";
    await expect(save()).rejects.toThrow("écriture impossible");
    expect(log.mock.calls).toEqual([[unrecorded("Error", "email-1")]]);
    expect(row.status).toBe("sent_to_lawyer");
    expect(readLawyerEmailTrace(row.metadata)).toEqual({ status: "pending", lawyer_id: A });
    expect(outstanding()).toBe(true);

    const second = await save();
    expect(second.emailDelivery).toMatchObject({ status: "sent", messageId: "email-1" });
    expect(recipients()).toEqual(["a@example.test"]);
  });

  it("réassignation interrompue : l'envoi au premier avocat ne vaut pas pour le second", async () => {
    await save();
    fault = "write-trace";
    nextResponse = () => Promise.reject(new Error("réseau"));
    await expect(save({ requestedLawyerId: B })).rejects.toThrow();
    expect(outstanding()).toBe(true);

    await save({ requestedLawyerId: B });
    expect(recipients()).toEqual(["a@example.test", "b@example.test"]);
    expect(readLawyerEmailTrace(row.metadata)).toEqual({ status: "sent", lawyer_id: B });
  });

  it("réassignation sous un autre statut : le nouvel avocat reste à prévenir", async () => {
    await save();
    await save({ status: "manual_review", requestedLawyerId: B });
    expect(recipients()).toEqual(["a@example.test"]);
    await save({ requestedLawyerId: B });
    expect(recipients()).toEqual(["a@example.test", "b@example.test"]);
  });

  it("réassignation d'une demande antérieure aux traces : le nouvel avocat reste à prévenir", async () => {
    row = { ...row, status: "sent_to_lawyer", sent_at: "2026-06-01T10:00:00.000Z" };
    await save({ status: "manual_review", requestedLawyerId: B });
    await save({ requestedLawyerId: B });
    expect(recipients()).toEqual(["b@example.test"]);
  });

  it("la date d'envoi est celle où l'email part, pas celle du premier essai", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-07-31T20:00:00.000Z") });
    fault = "read-lawyer";
    await save();
    vi.setSystemTime(new Date("2026-08-01T09:00:00.000Z"));
    await save();
    expect(row.sent_at).toBe("2026-08-01T09:00:00.000Z");
    vi.setSystemTime(new Date("2026-08-02T09:00:00.000Z"));
    await save({ adminNotes: "À rappeler" });
    expect(row.sent_at).toBe("2026-08-01T09:00:00.000Z");
  });

  it("sauvegarder une demande déjà envoyée n'envoie rien et ne dit pas l'avoir fait", async () => {
    await save();
    const again = await save({ adminNotes: "À rappeler" });
    expect(again.emailDelivery).toBeNull();
    expect(recipients()).toHaveLength(1);
  });
});

describe("envois aux avocats précédents", () => {
  const JUNE = "2026-06-30T10:00:00.000Z";
  const JULY = "2026-07-02T10:00:00.000Z";
  const AUGUST = "2026-08-03T10:00:00.000Z";
  const saveAt = (at: string, fields: Record<string, unknown> = {}) => {
    vi.setSystemTime(new Date(at));
    return save(fields);
  };
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));

  it.each(["sent_to_lawyer", "manual_review"])(
    "réassignation au statut %s : garde l'envoi au premier avocat, à sa date et sans donnée du demandeur",
    async (status) => {
      await saveAt(JUNE);
      const { request } = await saveAt(JULY, { status, requestedLawyerId: B });
      expect(previousDeliveries()).toEqual([{ status: "sent", lawyer_id: A, sent_at: JUNE }]);
      expect(request.previousDeliveries).toEqual([
        { lawyerName: null, status: "sent", sentAt: JUNE },
      ]);
    },
  );

  it("garde chaque envoi quand la demande change plusieurs fois d'avocat", async () => {
    await saveAt(JUNE);
    await saveAt(JULY, { requestedLawyerId: B });
    await saveAt(AUGUST);
    expect(previousDeliveries()).toEqual([
      { status: "sent", lawyer_id: A, sent_at: JUNE },
      { status: "sent", lawyer_id: B, sent_at: JULY },
    ]);
  });

  it("retirer l'avocat sans en choisir un autre garde aussi son envoi", async () => {
    await saveAt(JUNE);
    await saveAt(JULY, { status: "manual_review", requestedLawyerId: null });
    expect(previousDeliveries()).toEqual([{ status: "sent", lawyer_id: A, sent_at: JUNE }]);
  });

  it("une note ou une reprise pour le même avocat n'ajoute rien", async () => {
    nextResponse = () => Promise.reject(new Error("réseau"));
    await saveAt(JUNE);
    await saveAt(JULY);
    await saveAt(AUGUST, { adminNotes: "À rappeler" });
    expect(previousDeliveries()).toBeUndefined();
  });

  it("un envoi échoué au premier avocat ne devient pas un envoi précédent", async () => {
    nextResponse = () => Promise.reject(new Error("réseau"));
    await saveAt(JUNE);
    await saveAt(JULY, { requestedLawyerId: B });
    expect(previousDeliveries()).toBeUndefined();
  });

  it("un envoi parti mais non enregistré reste à confirmer après la réattribution", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fault = "write-trace";
    await expect(saveAt(JUNE)).rejects.toThrow("écriture impossible");
    const { request } = await saveAt(JULY, { requestedLawyerId: B });
    expect(previousDeliveries()).toEqual([{ status: "pending", lawyer_id: A, sent_at: JUNE }]);
    expect(request.previousDeliveries).toEqual([
      { lawyerName: null, status: "pending", sentAt: JUNE },
    ]);
  });

  it.each([
    [
      "abouti",
      () => Response.json({ id: "email-a" }),
      [{ status: "sent", lawyer_id: A, sent_at: JUNE }],
    ],
    ["échoué", () => Promise.reject(new Error("réseau")), []],
  ])("un envoi %s après la réattribution n'est plus à confirmer", async (_label, answer, kept) => {
    nextResponse = () => {
      writeElsewhere({
        requested_lawyer_id: B,
        metadata: {
          previous_lawyer_deliveries: [{ status: "pending", lawyer_id: A, sent_at: JUNE }],
        },
      });
      return answer();
    };
    await saveAt(JUNE);
    expect(previousDeliveries()).toEqual(kept);
  });

  it("un avocat assigné sans envoi ne devient pas un envoi précédent", async () => {
    await saveAt(JUNE);
    await saveAt(JULY, { status: "manual_review", requestedLawyerId: B });
    await saveAt(AUGUST);
    expect(previousDeliveries()).toEqual([{ status: "sent", lawyer_id: A, sent_at: JUNE }]);
  });

  it("une demande sans trace d'envoi n'en gagne pas une à la réassignation", async () => {
    row = { ...row, status: "sent_to_lawyer", sent_at: JUNE };
    await saveAt(JULY, { requestedLawyerId: B });
    expect(previousDeliveries()).toBeUndefined();
  });
});

describe("mise en relation enregistrée depuis un écran ancien", () => {
  it("refuse sans rien écrire ni envoyer quand quelqu'un d'autre a modifié la demande", async () => {
    const displayed = row.updated_at;
    await save({ status: "cancelled", adminNotes: "Ne pas transmettre" });
    const saved = structuredClone(row);

    await expect(save({ updatedAt: displayed, adminNotes: null })).rejects.toMatchObject({
      status: 409,
    });
    expect(row).toEqual(saved);
    expect(recipients()).toEqual([]);
  });

  it("refuse avant de juger l'avocat choisi : seule la version ancienne est en cause", async () => {
    await expect(
      save({ updatedAt: "2026-07-06T10:00:00.123449+00:00", requestedLawyerId: null }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("une même personne enchaîne essai manqué, reprise et note avec les versions rendues", async () => {
    nextResponse = () => Promise.reject(new Error("réseau"));
    const first = await save();
    expect(first.emailDelivery?.status).toBe("failed");
    const second = await save({ updatedAt: first.request.updatedAt });
    expect(second.emailDelivery?.status).toBe("sent");
    await save({ updatedAt: second.request.updatedAt, adminNotes: "À rappeler" });
    expect(row.admin_notes).toBe("À rappeler");
    expect(recipients()).toEqual(["a@example.test"]);
  });

  it.each([undefined, null, "", "hier", 0])("refuse une version illisible : %s", (updatedAt) => {
    const { success } = adminLawyerReferralUpdateInputSchema.safeParse({
      id: REQUEST_ID,
      status: "closed",
      updatedAt,
    });
    expect(success).toBe(false);
  });
});

describe("email d'une mise en relation : deux essais en même temps", () => {
  const conflict = () => Response.json({ message: "concurrent" }, { status: 409 });

  it("un envoi parti que la demande, sans cesse modifiée, n'a pas pu enregistrer laisse un incident", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const access = mocks.from.getMockImplementation()!;
    nextResponse = () => {
      mocks.from.mockImplementation((name: string) => {
        if (name === "lawyer_referral_requests") writeElsewhere({});
        return access(name);
      });
      return Response.json({ id: "email-a" });
    };
    await expect(save()).rejects.toMatchObject({ status: 409 });
    expect(log.mock.calls).toEqual([[unrecorded("PublicApiError", "email-a")]]);
  });

  it("un envoi échoué que la demande n'a pas pu enregistrer n'est pas dit parti", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    fault = "write-trace";
    nextResponse = () => Promise.reject(new Error("réseau"));
    await expect(save()).rejects.toThrow("écriture impossible");
    expect(log).not.toHaveBeenCalled();
  });

  it("refuse d'écrire sur une demande modifiée depuis sa lecture, sans envoyer d'email", async () => {
    const readThenChanged = mocks.from.getMockImplementation()!;
    let reads = 0;
    mocks.from.mockImplementation((name: string) => {
      // Une autre modification s'intercale entre la lecture et l'écriture.
      if (name === "lawyer_referral_requests" && (reads += 1) === 2) {
        row = { ...row, status: "cancelled", updated_at: "2026-07-06T10:00:00.123499+00:00" };
      }
      return readThenChanged(name);
    });
    await expect(save()).rejects.toMatchObject({ status: 409 });
    expect(row.status).toBe("cancelled");
    expect(recipients()).toEqual([]);
  });

  it("l'échec d'un essai n'efface pas la trace de l'essai qui a pris le relais", async () => {
    const next = { status: "pending", lawyer_id: A, attemptedAt: "essai suivant" };
    nextResponse = () => {
      writeElsewhere({ metadata: { lawyer_email_delivery: next } });
      return Promise.reject(new Error("réseau"));
    };
    await save();
    expect(row.metadata.lawyer_email_delivery).toEqual(next);
  });

  it("l'envoi à un avocat remplacé entre-temps ne vaut pas pour le nouveau", async () => {
    const next = { status: "pending", lawyer_id: B, attemptedAt: "essai suivant" };
    nextResponse = () => {
      writeElsewhere({ requested_lawyer_id: B, metadata: { lawyer_email_delivery: next } });
      return Response.json({ id: "email-a" });
    };
    await save();
    expect(row.metadata.lawyer_email_delivery).toEqual(next);
    expect(outstanding()).toBe(true);
    expect(previousDeliveries()).toEqual([
      { status: "sent", lawyer_id: A, sent_at: expect.any(String) },
    ]);
  });

  it("l'échec d'un envoi à un avocat remplacé entre-temps ne laisse aucune trace d'envoi", async () => {
    nextResponse = () => {
      writeElsewhere({ requested_lawyer_id: B, metadata: {} });
      return Promise.reject(new Error("réseau"));
    };
    await save();
    expect(row.metadata).toEqual({});
  });

  it("un envoi qui aboutit garde les traces écrites pendant qu'il partait", async () => {
    const previous = [{ status: "sent", lawyer_id: B, sent_at: "2026-07-06T09:00:00.000Z" }];
    nextResponse = () => {
      writeElsewhere({ metadata: { ...row.metadata, previous_lawyer_deliveries: previous } });
      return Response.json({ id: "email-a" });
    };
    const { emailDelivery } = await save();
    expect(emailDelivery?.status).toBe("sent");
    expect(previousDeliveries()).toEqual(previous);
  });

  it("un 409 laisse l'issue à confirmer, jamais « échec »", async () => {
    nextResponse = conflict;
    const { emailDelivery } = await save();
    expect(emailDelivery?.status).toBe("pending");
    expect(outstanding()).toBe(true);
  });

  it.each([
    ["409", conflict],
    ["une panne réseau", () => Promise.reject(new Error("réseau"))],
  ])("%s ne remplace pas un envoi réussi entre-temps", async (_label, answer) => {
    nextResponse = () => {
      writeElsewhere({
        metadata: { lawyer_email_delivery: { status: "sent", lawyer_id: A, attemptedAt: "x" } },
      });
      return answer();
    };
    const { emailDelivery } = await save();
    expect(emailDelivery?.status).toBe("sent");
    expect(outstanding()).toBe(false);
  });
});

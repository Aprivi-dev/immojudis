import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  rows: {} as Record<string, Array<{ id: string; metadata: unknown; updated_at?: string }>>,
  concurrent: null as Record<string, unknown> | null,
  updates: [] as Array<{ table: string; id: string; metadata: unknown }>,
  selectedWith: [] as Array<{ table: string; column: string; value: string }>,
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => ({
      select: () => ({
        eq: (column: string, value: string) => {
          db.selectedWith.push({ table, column, value });
          return {
            limit: async () => ({
              data: (db.rows[table] ?? []).map((row) => ({ ...row })),
              error: null,
            }),
          };
        },
      }),
      update: (values: { metadata: unknown }) => ({
        eq: (_id: string, id: string) => ({
          eq: (_updatedAt: string, updatedAt: string) => ({
            select: async () => {
              const row = db.rows[table]?.find((candidate) => candidate.id === id);
              // Une autre écriture passe entre la lecture et celle-ci.
              if (row && db.concurrent) {
                row.metadata = db.concurrent;
                row.updated_at = "later";
                db.concurrent = null;
              }
              if (!row || row.updated_at !== updatedAt) return { data: [], error: null };
              db.updates.push({ table, id, metadata: values.metadata });
              return { data: [{ id }], error: null };
            },
          }),
        }),
      }),
    }),
  },
}));

import { markInformationAgentCaseDelivery } from "./case-delivery";

beforeEach(() => {
  db.rows = {
    information_agent_cases: [{ id: "case-1", metadata: { keep: true } }],
    information_agent_missions: [{ id: "mission-1", metadata: {} }],
  };
  db.updates = [];
  db.selectedWith = [];
});

describe("état de remise du dossier et de la mission", () => {
  it("marque le dossier et la mission du message rebondi, sans perdre leurs métadonnées", async () => {
    const marked = await markInformationAgentCaseDelivery({
      emailId: "email-9",
      status: "bounced",
      at: "2026-11-02T10:00:00.000Z",
    });

    expect(marked).toBe(2);
    expect(db.selectedWith).toEqual([
      { table: "information_agent_cases", column: "provider_message_id", value: "email-9" },
      { table: "information_agent_missions", column: "provider_message_id", value: "email-9" },
    ]);
    expect(db.updates).toEqual([
      {
        table: "information_agent_cases",
        id: "case-1",
        metadata: { keep: true, delivery: { status: "bounced", at: "2026-11-02T10:00:00.000Z" } },
      },
      {
        table: "information_agent_missions",
        id: "mission-1",
        metadata: { delivery: { status: "bounced", at: "2026-11-02T10:00:00.000Z" } },
      },
    ]);
  });

  it("garde ce qu'une réponse reçue au même instant vient d'inscrire", async () => {
    db.rows = {
      information_agent_cases: [],
      information_agent_missions: [{ id: "mission-1", metadata: {}, updated_at: "before" }],
    };
    db.concurrent = { reply_pause_days: 90, reply_awaits_review: true };
    expect(
      await markInformationAgentCaseDelivery({ emailId: "e", status: "delivered", at: "t" }),
    ).toBe(1);
    expect(db.updates.map(({ metadata }) => metadata)).toEqual([
      {
        reply_pause_days: 90,
        reply_awaits_review: true,
        delivery: { status: "delivered", at: "t" },
      },
    ]);
  });

  it("ne rétrograde jamais un rebond définitif ou une plainte déjà posés", async () => {
    db.rows = {
      information_agent_cases: [
        {
          id: "case-1",
          metadata: { delivery: { status: "bounced", at: "2026-11-01T00:00:00.000Z" } },
        },
      ],
      information_agent_missions: [
        {
          id: "mission-1",
          metadata: { delivery: { status: "complained", at: "2026-11-01T00:00:00.000Z" } },
        },
      ],
    };

    // Évènement passager en retard : ni le dossier (rebondi) ni la mission (plainte) ne changent.
    await markInformationAgentCaseDelivery({
      emailId: "email-9",
      status: "bounced_temporary",
      at: "2026-11-02T00:00:00.000Z",
    });
    // Un rebond définitif ne remplace pas une plainte.
    await markInformationAgentCaseDelivery({
      emailId: "email-9",
      status: "bounced",
      at: "2026-11-02T00:00:00.000Z",
    });
    expect(db.updates).toEqual([]);

    // Un état plus grave remplace un état moins grave.
    await markInformationAgentCaseDelivery({
      emailId: "email-9",
      status: "complained",
      at: "2026-11-03T00:00:00.000Z",
    });
    expect(db.updates.map((update) => update.table)).toEqual(["information_agent_cases"]);
  });

  it("garde le type brut du rebond à côté de l'état, et rien sans type", async () => {
    await markInformationAgentCaseDelivery({
      emailId: "email-9",
      status: "bounced_temporary",
      at: "2026-11-02T10:00:00.000Z",
      bounceType: "Transient",
    });
    expect(db.updates[1]).toEqual({
      table: "information_agent_missions",
      id: "mission-1",
      metadata: {
        delivery: {
          status: "bounced_temporary",
          at: "2026-11-02T10:00:00.000Z",
          bounce_type: "Transient",
        },
      },
    });
  });

  it("« remis » se place entre le rebond passager et le rebond définitif", async () => {
    db.rows = {
      information_agent_cases: [
        { id: "temporary", metadata: { delivery: { status: "bounced_temporary" } } },
        { id: "bounced", metadata: { delivery: { status: "bounced" } } },
        { id: "complained", metadata: { delivery: { status: "complained" } } },
        { id: "unknown", metadata: {} },
      ],
      information_agent_missions: [],
    };
    await markInformationAgentCaseDelivery({ emailId: "e", status: "delivered", at: "t" });
    // Un rebond passager suivi d'une remise devient « remis » ; un rebond définitif ou une plainte restent.
    expect(db.updates.map((update) => update.id)).toEqual(["temporary", "unknown"]);

    db.updates = [];
    db.rows.information_agent_cases = [
      { id: "delivered", metadata: { delivery: { status: "delivered" } } },
    ];
    await markInformationAgentCaseDelivery({ emailId: "e", status: "bounced", at: "t" });
    await markInformationAgentCaseDelivery({ emailId: "e", status: "bounced_temporary", at: "t" });
    await markInformationAgentCaseDelivery({ emailId: "e", status: "failed", at: "t" });
    // Un rebond définitif arrivé après la remise la remplace ; un passager ou un échec, non.
    expect(db.updates).toEqual([
      {
        table: "information_agent_cases",
        id: "delivered",
        metadata: { delivery: { status: "bounced", at: "t" } },
      },
    ]);
  });

  it("ne fait rien sans identifiant de message", async () => {
    expect(
      await markInformationAgentCaseDelivery({ emailId: " ", status: "bounced", at: "x" }),
    ).toBe(0);
    expect(db.selectedWith).toEqual([]);
  });

  it("ignore un message inconnu (envoi d'un autre outil du même compte)", async () => {
    db.rows = {};
    expect(
      await markInformationAgentCaseDelivery({
        emailId: "email-x",
        status: "bounced_temporary",
        at: "x",
      }),
    ).toBe(0);
    expect(db.updates).toEqual([]);
  });
});

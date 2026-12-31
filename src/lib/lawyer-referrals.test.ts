import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import {
  createLawyerReferralRequest,
  lawyerReferralRequestInputSchema,
  listLawyerReferralRequests,
  previewLawyerReferralRecipient,
} from "@/lib/lawyer-referrals";
import { resolvePlanEntitlements } from "@/lib/entitlements.server";
import { recordFeatureUsageEvent } from "@/lib/usage";

const { serverFrom, serverRpc, dailyLimits, notifyReceived } = vi.hoisted(() => ({
  notifyReceived: vi.fn(async () => undefined),
  serverFrom: vi.fn(),
  serverRpc: vi.fn(),
  dailyLimits: vi.fn(async () => undefined),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: serverFrom, rpc: serverRpc },
}));

vi.mock("@/lib/rate-limit", () => ({ enforceDailyOperationLimits: dailyLimits }));

vi.mock("@/lib/lawyer-referral-operator-notice", () => ({
  notifyLawyerReferralReceived: notifyReceived,
}));

vi.mock("@/lib/entitlements.server", () => ({
  resolvePlanEntitlements: vi.fn(),
}));

vi.mock("@/lib/usage", () => ({
  recordFeatureUsageEvent: vi.fn(async () => undefined),
}));

const request = new Request("https://example.test/api/lawyer-referrals", { method: "POST" });

const USER_ID = "11111111-1111-4111-8111-111111111111";
const SALE_ID = "22222222-2222-4222-8222-222222222222";
const LAWYER_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_LAWYER_ID = "66666666-6666-4666-8666-666666666666";

describe("lawyer referrals", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Le tour de rôle de la base : ici, le premier avocat reçu.
    serverRpc.mockImplementation(async (_name: string, args: { p_lawyer_ids: string[] }) => ({
      data: args.p_lawyer_ids[0] ?? null,
      error: null,
    }));
  });

  it("locks referral requests for Decouverte users", async () => {
    vi.mocked(resolvePlanEntitlements).mockResolvedValue(planEntitlements("decouverte"));
    const auth = {
      userId: USER_ID,
      claims: { sub: USER_ID, email: "buyer@example.test" },
      supabase: {
        from() {
          throw new Error("No database query should run for a locked feature.");
        },
      },
    } as unknown as SupabaseAuthContext;

    await expect(
      createLawyerReferralRequest({
        auth,
        request,
        input: {
          saleId: SALE_ID,
          preferredContactMethod: "email",
          dataSharingConfirmed: true,
        },
      }),
    ).rejects.toThrow("Mise en relation avocat réservée à l’offre Analyse.");

    expect(recordFeatureUsageEvent).not.toHaveBeenCalled();
  });

  it("applique le plafond journalier après le droit d'accès, avant toute création", async () => {
    // Sans droit : aucun plafond consommé.
    vi.mocked(resolvePlanEntitlements).mockResolvedValue(planEntitlements("decouverte"));
    await expect(
      createLawyerReferralRequest({ auth: fakeReferralAuth(), input: confirmedInput(), request }),
    ).rejects.toThrow("réservée à l’offre Analyse");
    expect(dailyLimits).not.toHaveBeenCalled();

    // Abonné : plafond du compte, hors part de l'offre de lancement.
    vi.mocked(resolvePlanEntitlements).mockResolvedValue(planEntitlements("analyse"));
    await createLawyerReferralRequest({
      auth: fakeReferralAuth(),
      input: confirmedInput(),
      request,
    });
    expect(dailyLimits).toHaveBeenLastCalledWith({
      request,
      userId: USER_ID,
      operation: "lawyerReferralCreate",
      launchOffer: false,
    });

    // Offre de lancement : le compteur propre à l'offre est aussi consommé.
    vi.mocked(resolvePlanEntitlements).mockResolvedValue({
      ...planEntitlements("analyse"),
      launchOffer: true,
    });
    await createLawyerReferralRequest({
      auth: fakeReferralAuth(),
      input: confirmedInput(),
      request,
    });
    expect(dailyLimits).toHaveBeenLastCalledWith(
      expect.objectContaining({ operation: "lawyerReferralCreate", launchOffer: true }),
    );

    // Plafond atteint : refus avant l'écriture.
    dailyLimits.mockRejectedValueOnce(new Error("Limite quotidienne atteinte"));
    const refused = fakeReferralAuth();
    await expect(
      createLawyerReferralRequest({ auth: refused, input: confirmedInput(), request }),
    ).rejects.toThrow("Limite quotidienne atteinte");
    expect(refused.inserts).toHaveLength(0);
  });

  it("matches only Immojudis referenced lawyers, not source-site lawyer contacts", async () => {
    vi.mocked(resolvePlanEntitlements).mockResolvedValue(planEntitlements("analyse"));
    const auth = fakeReferralAuth();

    const response = await createLawyerReferralRequest({
      auth,
      request,
      input: {
        saleId: SALE_ID,
        shownLawyerId: LAWYER_ID,
        preferredContactMethod: "either",
        dataSharingConfirmed: true,
      },
    });

    expect(response).toMatchObject({
      status: "new",
      matchingStatus: "matched",
      matchedLawyer: {
        id: LAWYER_ID,
        displayName: "Me Référencé",
        firmName: "Cabinet Immojudis",
      },
      reusedExisting: false,
    });

    expect(auth.calls.map((call) => call.table)).toEqual([
      "auction_sales",
      "lawyer_referral_requests",
      "referenced_lawyers",
      "lawyer_referral_requests",
    ]);
    // lawyer_name is read only to exclude the prosecuting lawyer; it is never copied nor shared.
    expect(auth.calls[0]?.selected).toContain("lawyer_name");
    expect(auth.calls[0]?.selected).not.toContain("lawyer_contact");
    // Ni la mise en avant payante, ni la priorité d'affichage ne filtrent ou ne rangent les avocats.
    expect(auth.calls[2]).toEqual({
      table: "referenced_lawyers",
      selected: expect.not.stringContaining("priority_weight"),
      filters: { status: "active", accepts_judicial_auctions: true, id: LAWYER_ID },
    });
    expect(auth.inserts).toHaveLength(1);
    expect(auth.inserts[0]).toMatchObject({
      requester_id: USER_ID,
      requester_email: "buyer@example.test",
      sale_id: SALE_ID,
      requested_lawyer_id: LAWYER_ID,
      matching_status: "matched",
      preferred_contact_method: "either",
      metadata: {
        source: "sale_detail",
        matching_basis: "tribunal_bar_association",
        sale_bar_association: "Bordeaux",
        shared_with_lawyer: ["requester_email", "sale_reference", "preferred_contact_method"],
        data_sharing_confirmed_at: expect.any(String),
      },
    });
    // Nothing beyond what the recap shows is stored for the lawyer.
    for (const column of ["phone", "message", "financing_ready", "max_bid_eur"]) {
      expect(auth.inserts[0]).not.toHaveProperty(column);
    }
    expect(auth.inserts[0]?.sale_snapshot).not.toHaveProperty("lawyer_name");
    expect(auth.inserts[0]?.sale_snapshot).not.toHaveProperty("lawyer_contact");
    expect(recordFeatureUsageEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        auth,
        eventKey: "lawyer.referral_requested",
        subjectType: "lawyer_referral_request",
      }),
    );
  });

  it("prévient l'exploitation d'une nouvelle demande, sans rien dire de l'acheteur ni de l'avocat", async () => {
    vi.mocked(resolvePlanEntitlements).mockResolvedValue(planEntitlements("analyse"));
    // L'envoi ne finit jamais : l'acheteur a quand même sa réponse.
    notifyReceived.mockReturnValueOnce(new Promise<undefined>(() => {}));

    const response = await createLawyerReferralRequest({
      auth: fakeReferralAuth(),
      input: confirmedInput({ shownLawyerId: LAWYER_ID }),
      request,
    });

    expect(notifyReceived.mock.calls).toEqual([
      [
        response.requestId,
        {
          saleTitle: "Appartement judiciaire",
          tribunal: "Tribunal judiciaire de Bordeaux",
          saleDate: "2026-07-20",
          lawyerProposed: true,
        },
      ],
    ]);
  });

  it("n'écrit pas le code du tribunal dans l'email quand son nom manque", async () => {
    vi.mocked(resolvePlanEntitlements).mockResolvedValue(planEntitlements("analyse"));
    await createLawyerReferralRequest({
      auth: fakeReferralAuth({ saleRow: { tribunal: " " } }),
      input: confirmedInput(),
      request,
    });
    expect(notifyReceived).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ tribunal: null }),
    );
  });

  it("ne prévient pas l'exploitation quand une demande est déjà ouverte pour cette vente", async () => {
    vi.mocked(resolvePlanEntitlements).mockResolvedValue(planEntitlements("analyse"));

    const response = await createLawyerReferralRequest({
      auth: fakeReferralAuth({
        openRequest: {
          id: "55555555-5555-4555-8555-555555555555",
          status: "new",
          matching_status: "manual_review",
          requested_lawyer_id: null,
        },
      }),
      input: confirmedInput(),
      request,
    });

    expect(response.reusedExisting).toBe(true);
    expect(notifyReceived).not.toHaveBeenCalled();
  });

  it("sans choix, propose l'avocat désigné par le tour de rôle, payant ou non", async () => {
    vi.mocked(resolvePlanEntitlements).mockResolvedValue(planEntitlements("analyse"));
    serverRpc.mockResolvedValue({ data: OTHER_LAWYER_ID, error: null });
    const auth = fakeReferralAuth({
      referencedLawyerRows: [
        referencedLawyerRow({ paid_placement_status: "active" }),
        referencedLawyerRow({ id: "lyon", bar_association: "Lyon" }),
        referencedLawyerRow({ id: "poursuivant", display_name: "Me Source" }),
        referencedLawyerRow({
          id: OTHER_LAWYER_ID,
          display_name: "Me Sans Mise En Avant",
          paid_placement_status: "not_started",
        }),
      ],
    });

    const response = await previewLawyerReferralRecipient({ auth, query: { saleId: SALE_ID } });

    // Seuls les avocats éligibles entrent dans le tour de rôle.
    expect(serverRpc.mock.calls).toEqual([
      ["next_lawyer_for_referral", { p_lawyer_ids: [LAWYER_ID, OTHER_LAWYER_ID] }],
    ]);
    expect(response.recipient).toMatchObject({ id: OTHER_LAWYER_ID, placement: "none" });
  });

  it.each([
    ["l'écran disait qu'aucun avocat n'est disponible", { shownLawyerId: null }],
    ["la page n'a pas dit quel avocat elle montrait", {}],
  ])("met la demande en examen manuel, sans désigner personne, quand %s", async (_label, shown) => {
    vi.mocked(resolvePlanEntitlements).mockResolvedValue(planEntitlements("analyse"));
    const auth = fakeReferralAuth();

    const response = await createLawyerReferralRequest({
      auth,
      input: lawyerReferralRequestInputSchema.parse(confirmedInput(shown)),
      request,
    });

    expect(response).toMatchObject({
      status: "manual_review",
      matchingStatus: "manual_review",
      matchedLawyer: null,
    });
    expect(serverRpc).not.toHaveBeenCalled();
    expect(auth.inserts[0]).toMatchObject({
      requested_lawyer_id: null,
      metadata: { matching_basis: "manual_review", sale_bar_association: "Bordeaux" },
    });
  });

  it("donne la demande à l'avocat nommé par le récapitulatif, même si le tour de rôle a avancé", async () => {
    vi.mocked(resolvePlanEntitlements).mockResolvedValue(planEntitlements("analyse"));
    serverRpc.mockResolvedValue({ data: OTHER_LAWYER_ID, error: null });
    const auth = fakeReferralAuth();

    const response = await createLawyerReferralRequest({
      auth,
      input: confirmedInput({ shownLawyerId: LAWYER_ID }),
      request,
    });

    expect(response.matchedLawyer?.id).toBe(LAWYER_ID);
    expect(serverRpc).not.toHaveBeenCalled();
    // L'acheteur n'a rien choisi : la demande ne se dit pas venue de l'annuaire.
    expect(auth.inserts[0]).toMatchObject({
      metadata: { source: "sale_detail", selected_lawyer_id: null },
    });
  });

  it("requires the explicit data-sharing confirmation", () => {
    const base = { saleId: SALE_ID, preferredContactMethod: "email" as const };
    expect(lawyerReferralRequestInputSchema.safeParse(base).success).toBe(false);
    expect(
      lawyerReferralRequestInputSchema.safeParse({ ...base, dataSharingConfirmed: false }).success,
    ).toBe(false);
    expect(
      lawyerReferralRequestInputSchema.safeParse({ ...base, dataSharingConfirmed: true }).success,
    ).toBe(true);
  });

  it("drops any field the recap does not show (phone, message, financing, maximum bid)", () => {
    const parsed = lawyerReferralRequestInputSchema.parse({
      saleId: SALE_ID,
      dataSharingConfirmed: true,
      phone: "06 00 00 00 00",
      message: "Bonjour",
      financingReady: true,
      maxBidEur: 126_000,
    });
    expect(parsed).toEqual({
      saleId: SALE_ID,
      preferredContactMethod: "email",
      dataSharingConfirmed: true,
    });
  });

  it("previews the lawyer who would receive the request, without creating anything", async () => {
    vi.mocked(resolvePlanEntitlements).mockResolvedValue(planEntitlements("analyse"));
    const auth = fakeReferralAuth({
      referencedLawyerRows: [referencedLawyerRow({ paid_placement_status: "trial" })],
    });

    const response = await previewLawyerReferralRecipient({
      auth,
      query: { saleId: SALE_ID },
    });

    expect(response.recipient).toMatchObject({
      id: LAWYER_ID,
      displayName: "Me Référencé",
      firmName: "Cabinet Immojudis",
      placement: "trial",
    });
    expect(auth.inserts).toHaveLength(0);
    expect(auth.calls.map((call) => call.table)).toEqual(["auction_sales", "referenced_lawyers"]);
    expect(recordFeatureUsageEvent).not.toHaveBeenCalled();
  });

  it("previews an active paid placement", async () => {
    vi.mocked(resolvePlanEntitlements).mockResolvedValue(planEntitlements("analyse"));
    const preview = await previewLawyerReferralRecipient({
      auth: fakeReferralAuth(),
      query: { saleId: SALE_ID },
    });

    expect(preview.recipient).toMatchObject({ id: LAWYER_ID, placement: "active" });
  });

  it("previews a lawyer chosen by hand and flags a placement that is not paid", async () => {
    vi.mocked(resolvePlanEntitlements).mockResolvedValue(planEntitlements("analyse"));
    const unpaid = await previewLawyerReferralRecipient({
      auth: fakeReferralAuth({
        referencedLawyerRows: [referencedLawyerRow({ paid_placement_status: "cancelled" })],
      }),
      query: { saleId: SALE_ID, lawyerId: LAWYER_ID },
    });
    expect(unpaid.recipient).toMatchObject({ id: LAWYER_ID, placement: "none" });

    const expired = await previewLawyerReferralRecipient({
      auth: fakeReferralAuth({
        referencedLawyerRows: [
          referencedLawyerRow({
            paid_placement_status: "active",
            paid_placement_ends_at: "2025-12-31T23:59:59.999Z",
          }),
        ],
      }),
      query: { saleId: SALE_ID, lawyerId: LAWYER_ID },
    });
    expect(expired.recipient).toMatchObject({ id: LAWYER_ID, placement: "none" });
  });

  it("previews no recipient when no lawyer can be determined", async () => {
    vi.mocked(resolvePlanEntitlements).mockResolvedValue(planEntitlements("analyse"));
    const auth = fakeReferralAuth({
      referencedLawyerRows: [
        referencedLawyerRow({ id: "other", display_name: "Me Lyonnais", bar_association: "Lyon" }),
      ],
    });

    const response = await previewLawyerReferralRecipient({ auth, query: { saleId: SALE_ID } });

    expect(response.recipient).toBeNull();
    expect(auth.inserts).toHaveLength(0);
  });

  it("applies the eligibility rules to the preview of a lawyer chosen by hand", async () => {
    vi.mocked(resolvePlanEntitlements).mockResolvedValue(planEntitlements("analyse"));
    const auth = fakeReferralAuth({
      saleRow: { lawyer_name: "Me Référencé" },
      referencedLawyerRows: [referencedLawyerRow()],
    });

    await expect(
      previewLawyerReferralRecipient({ auth, query: { saleId: SALE_ID, lawyerId: LAWYER_ID } }),
    ).rejects.toThrow("n'est pas proposé pour cette vente");
    // Refus métier typé : son statut ne dépend pas du texte.
    await expect(
      previewLawyerReferralRecipient({ auth, query: { saleId: SALE_ID, lawyerId: LAWYER_ID } }),
    ).rejects.toMatchObject({ name: "PublicApiError", status: 400 });
  });

  it("keeps the preview for the plans that include the referral", async () => {
    vi.mocked(resolvePlanEntitlements).mockResolvedValue(planEntitlements("decouverte"));
    await expect(
      previewLawyerReferralRecipient({
        auth: fakeReferralAuth(),
        query: { saleId: SALE_ID },
      }),
    ).rejects.toThrow("Mise en relation avocat réservée à l’offre Analyse.");
  });

  it("never proposes the prosecuting lawyer of the sale, even in the right bar", async () => {
    vi.mocked(resolvePlanEntitlements).mockResolvedValue(planEntitlements("analyse"));
    const auth = fakeReferralAuth({
      saleRow: { lawyer_name: "Maître Jean-Paul Poursuivant" },
      referencedLawyerRows: [
        referencedLawyerRow({
          id: "prosecuting",
          display_name: "Me Jean-Paul Poursuivant",
          firm_name: "SCP Poursuivant & Associés",
        }),
        referencedLawyerRow({ id: LAWYER_ID, display_name: "Me Référencé" }),
      ],
    });

    const response = await previewLawyerReferralRecipient({ auth, query: { saleId: SALE_ID } });

    expect(response.recipient?.id).toBe(LAWYER_ID);
  });

  it("refuses a lawyer chosen by hand who is the prosecuting lawyer or in another bar", async () => {
    vi.mocked(resolvePlanEntitlements).mockResolvedValue(planEntitlements("analyse"));

    const prosecuting = fakeReferralAuth({
      saleRow: { lawyer_name: "Me Référencé" },
      referencedLawyerRows: [referencedLawyerRow()],
    });
    await expect(
      createLawyerReferralRequest({
        auth: prosecuting,
        request,
        input: confirmedInput({ lawyerId: LAWYER_ID }),
      }),
    ).rejects.toThrow("n'est pas proposé pour cette vente");
    expect(prosecuting.inserts).toHaveLength(0);

    const otherBar = fakeReferralAuth({
      referencedLawyerRows: [referencedLawyerRow({ bar_association: "Lyon" })],
    });
    await expect(
      createLawyerReferralRequest({
        auth: otherBar,
        request,
        input: confirmedInput({ lawyerId: LAWYER_ID }),
      }),
    ).rejects.toThrow("n'est pas proposé pour cette vente");
    expect(otherBar.inserts).toHaveLength(0);
  });

  it("accepts a lawyer chosen by hand when he belongs to the bar of the tribunal", async () => {
    vi.mocked(resolvePlanEntitlements).mockResolvedValue(planEntitlements("analyse"));
    const auth = fakeReferralAuth();

    const response = await createLawyerReferralRequest({
      auth,
      request,
      input: confirmedInput({ lawyerId: LAWYER_ID }),
    });

    expect(response.matchedLawyer?.id).toBe(LAWYER_ID);
    expect(auth.inserts[0]).toMatchObject({
      metadata: { source: "lawyer_directory", selected_lawyer_id: LAWYER_ID },
    });
  });

  it("does not fall back to the city, postal code or department of the sale", async () => {
    vi.mocked(resolvePlanEntitlements).mockResolvedValue(planEntitlements("analyse"));
    // The tribunal label does not name a seat and no tribunal code: the bar is unknown, so no lawyer
    // is proposed even though one sits in the sale's own city.
    const auth = fakeReferralAuth({
      saleRow: { tribunal: "Cour d'appel", tribunal_code: null, city: "BORDEAUX" },
    });

    const response = await previewLawyerReferralRecipient({ auth, query: { saleId: SALE_ID } });

    expect(response.recipient).toBeNull();
    expect(auth.calls.map((call) => call.table)).not.toContain("referenced_lawyer_coverage");
  });

  it.each([
    ["échoué", { lawyer_email_delivery: { status: "failed", detail: "timeout" } }],
    ["non parti", { lawyer_email_delivery: { status: "skipped", detail: "clé absente" } }],
    ["en cours", { lawyer_email_delivery: { status: "pending", lawyer_id: LAWYER_ID } }],
    ["parti à un autre avocat", { lawyer_email_delivery: { status: "sent", lawyer_id: "autre" } }],
    [
      "en cours après un premier avocat",
      {
        lawyer_email_delivery: { status: "pending", lawyer_id: LAWYER_ID },
        previous_lawyer_deliveries: [
          { status: "sent", lawyer_id: "premier-avocat", sent_at: "2026-06-01T10:00:00.000Z" },
        ],
      },
    ],
  ])("n'annonce pas la transmission quand l'email à l'avocat est %s", async (_label, metadata) => {
    const auth = fakeReferralListAuth(metadata);
    serverFrom.mockImplementation((table: string) =>
      (auth.supabase as unknown as { from: (name: string) => unknown }).from(table),
    );

    const response = await listLawyerReferralRequests({
      auth,
      query: { saleId: SALE_ID, limit: 1 },
    });

    expect(response.requests[0]).toMatchObject({
      statusLabel: "Transmission en attente",
      nextStep:
        "La transmission à l'avocat référencé n'est pas encore confirmée. Immojudis suit cet envoi.",
      sentAt: null,
    });
    // L'issue technique de l'envoi reste côté serveur.
    expect(JSON.stringify(response)).not.toMatch(
      /timeout|clé absente|lawyer_email_delivery|previous_lawyer|premier-avocat/,
    );
  });

  it("tient pour transmise une demande antérieure aux traces d'envoi", async () => {
    const auth = fakeReferralListAuth({});
    serverFrom.mockImplementation((table: string) =>
      (auth.supabase as unknown as { from: (name: string) => unknown }).from(table),
    );
    const { requests } = await listLawyerReferralRequests({
      auth,
      query: { saleId: SALE_ID, limit: 1 },
    });
    expect(requests[0].statusLabel).toBe("Transmise à l'avocat référencé");
  });

  describe("avocat qui n'est plus proposé", () => {
    const list = (options: Parameters<typeof fakeReferralListAuth>[1], sent = true) => {
      const auth = fakeReferralListAuth(
        { lawyer_email_delivery: { status: sent ? "sent" : "failed", lawyer_id: LAWYER_ID } },
        { availableRows: [], ...options },
      );
      serverFrom.mockImplementation((table: string) =>
        (auth.supabase as unknown as { from: (name: string) => unknown }).from(table),
      );
      return listLawyerReferralRequests({ auth, query: { saleId: SALE_ID, limit: 1 } });
    };
    const former = { ...referencedLawyerRow(), status: "paused", email: "ref@cabinet-test.fr" };

    it("reste nommé pour la demande qu'il a reçue", async () => {
      const { requests } = await list({ formerRows: [former] });
      expect(requests[0]).toMatchObject({
        matchedLawyer: { id: LAWYER_ID, displayName: "Me Référencé" },
        lawyerNameWithheld: false,
      });
      expect(JSON.stringify(requests)).not.toContain("ref@cabinet-test.fr");
    });

    it("n'est pas nommé tant que la demande ne lui est pas parvenue", async () => {
      const { requests } = await list({ formerRows: [former] }, false);
      expect(requests[0]).toMatchObject({ matchedLawyer: null, lawyerNameWithheld: false });
    });

    it.each([
      ["sa fiche est archivée", { formerRows: [{ ...former, status: "archived" }] }],
      ["son adresse est opposée", { formerRows: [former], contactOpposed: true }],
      [
        "son identité est opposée",
        {
          formerRows: [{ ...former, email: null, display_name: "Me Jean Référencé" }],
          opposedKeys: ["lawyer|bordeaux|jean reference"],
        },
      ],
    ])("n'est pas réaffiché quand %s", async (_label, options) => {
      const response = await list(options);
      expect(response.requests[0]).toMatchObject({ matchedLawyer: null, lawyerNameWithheld: true });
      expect(JSON.stringify(response)).not.toContain("Référencé");
    });
  });

  it("lists buyer referral status without exposing source-site lawyer contacts", async () => {
    const auth = fakeReferralListAuth();
    serverFrom.mockImplementation((table: string) =>
      (auth.supabase as unknown as { from: (name: string) => unknown }).from(table),
    );

    const response = await listLawyerReferralRequests({
      auth,
      query: { saleId: SALE_ID, limit: 1 },
    });

    expect(response.requests).toHaveLength(1);
    expect(response.requests[0]).toMatchObject({
      id: "55555555-5555-4555-8555-555555555555",
      status: "sent_to_lawyer",
      statusLabel: "Transmise à l'avocat référencé",
      nextStep: "L'avocat référencé a reçu les éléments utiles et peut revenir vers vous.",
      sentAt: "2026-07-06T10:00:00.000Z",
      requestedLawyerId: LAWYER_ID,
      matchedLawyer: {
        id: LAWYER_ID,
        displayName: "Me Référencé",
        firmName: "Cabinet Immojudis",
      },
      sale: {
        id: SALE_ID,
        title: "Appartement judiciaire",
        tribunal: "Tribunal judiciaire de Bordeaux",
      },
    });
    expect(JSON.stringify(response)).not.toContain("source@example.test");
    expect(JSON.stringify(response)).not.toContain("Me Source");
    expect(auth.calls.map((call) => call.table)).toEqual([
      "lawyer_referral_requests",
      "referenced_lawyers",
    ]);
    expect(auth.calls[0]).toMatchObject({
      filters: {
        requester_id: USER_ID,
        sale_id: SALE_ID,
      },
    });
  });
});

function confirmedInput(overrides: Record<string, unknown> = {}) {
  return {
    saleId: SALE_ID,
    preferredContactMethod: "email" as const,
    dataSharingConfirmed: true as const,
    ...overrides,
  };
}

function planEntitlements(plan: "decouverte" | "analyse") {
  return {
    plan,
    label: plan,
    limits: {},
    features: {},
  } as Awaited<ReturnType<typeof resolvePlanEntitlements>>;
}

function fakeReferralAuth(
  options: {
    referencedLawyerRows?: Array<Record<string, unknown>>;
    saleRow?: Record<string, unknown>;
    openRequest?: Record<string, unknown>;
  } = {},
): SupabaseAuthContext & {
  calls: Array<{ table: string; selected: string | null; filters: Record<string, unknown> }>;
  inserts: Array<Record<string, unknown>>;
} {
  const calls: Array<{ table: string; selected: string | null; filters: Record<string, unknown> }> =
    [];
  const inserts: Array<Record<string, unknown>> = [];
  const referencedLawyerRows = options.referencedLawyerRows ?? [referencedLawyerRow()];

  const auth = {
    userId: USER_ID,
    claims: { sub: USER_ID, email: "buyer@example.test" },
    calls,
    inserts,
    supabase: {
      from(table: string) {
        const call = {
          table,
          selected: null as string | null,
          filters: {} as Record<string, unknown>,
        };
        calls.push(call);
        let insertPayload: Record<string, unknown> | null = null;

        const builder = {
          select(columns?: string) {
            call.selected = columns ?? null;
            return builder;
          },
          eq(column: string, value: unknown) {
            call.filters[column] = value;
            return builder;
          },
          ilike(column: string, value: unknown) {
            call.filters[`ilike:${column}`] = value;
            return builder;
          },
          in(column: string, value: unknown) {
            call.filters[column] = value;
            return builder;
          },
          order() {
            return builder;
          },
          limit() {
            return builder;
          },
          insert(payload: Record<string, unknown>) {
            insertPayload = payload;
            inserts.push(payload);
            return builder;
          },
          async maybeSingle() {
            if (table === "auction_sales") {
              return {
                data: {
                  id: SALE_ID,
                  title: "Appartement judiciaire",
                  city: "Bordeaux",
                  department: "33",
                  postal_code: "33000",
                  address: "1 rue Test",
                  tribunal: "Tribunal judiciaire de Bordeaux",
                  tribunal_code: "TJ-BDX",
                  sale_date: "2026-07-20",
                  starting_price_eur: 92_000,
                  property_type: "apartment",
                  lawyer_name: "Me Source",
                  lawyer_contact: "source@example.test",
                  ...options.saleRow,
                },
                error: null,
              };
            }

            if (table === "lawyer_referral_requests" && !insertPayload) {
              return { data: options.openRequest ?? null, error: null };
            }

            if (table === "referenced_lawyers") {
              return {
                data: referencedLawyerRows[0] ?? null,
                error: null,
              };
            }

            if (table === "tribunals") return { data: null, error: null };

            return { data: null, error: new Error(`Unexpected maybeSingle on ${table}`) };
          },
          async single() {
            if (table === "lawyer_referral_requests" && insertPayload) {
              return {
                data: {
                  id: "44444444-4444-4444-8444-444444444444",
                  status: insertPayload.status,
                  matching_status: insertPayload.matching_status,
                },
                error: null,
              };
            }

            return { data: null, error: new Error(`Unexpected single on ${table}`) };
          },
          then(resolve: (value: { data: Array<Record<string, unknown>>; error: null }) => void) {
            if (table === "referenced_lawyer_coverage") {
              resolve({ data: [{ lawyer_id: LAWYER_ID }], error: null });
              return;
            }

            if (table === "referenced_lawyers") {
              resolve({ data: referencedLawyerRows, error: null });
              return;
            }

            resolve({ data: [], error: null });
          },
        };

        return builder;
      },
    },
  };

  serverFrom.mockImplementation((table: string) => auth.supabase.from(table));

  return auth as unknown as SupabaseAuthContext & {
    calls: Array<{ table: string; selected: string | null; filters: Record<string, unknown> }>;
    inserts: Array<Record<string, unknown>>;
  };
}

function referencedLawyerRow(overrides: Record<string, unknown> = {}) {
  return {
    id: LAWYER_ID,
    display_name: "Me Référencé",
    firm_name: "Cabinet Immojudis",
    bar_association: "Bordeaux",
    city: "Bordeaux",
    department: "33",
    priority_weight: 100,
    paid_placement_status: "active",
    paid_placement_starts_at: null,
    paid_placement_ends_at: null,
    ...overrides,
  };
}

function fakeReferralListAuth(
  metadata: Record<string, unknown> = { lawyer_email_delivery: { status: "sent" } },
  {
    availableRows = [referencedLawyerRow()],
    formerRows = [],
    contactOpposed = false,
    opposedKeys = [],
  }: {
    availableRows?: Array<Record<string, unknown>>;
    /** Fiches lues sans la règle « encore proposé », filtrées sur leur statut. */
    formerRows?: Array<Record<string, unknown>>;
    contactOpposed?: boolean;
    opposedKeys?: string[];
  } = {},
): SupabaseAuthContext & {
  calls: Array<{ table: string; selected: string | null; filters: Record<string, unknown> }>;
} {
  const calls: Array<{ table: string; selected: string | null; filters: Record<string, unknown> }> =
    [];

  const auth = {
    userId: USER_ID,
    claims: { sub: USER_ID, email: "buyer@example.test" },
    calls,
    supabase: {
      from(table: string) {
        const call = {
          table,
          selected: null as string | null,
          filters: {} as Record<string, unknown>,
        };
        calls.push(call);

        const builder = {
          select(columns?: string) {
            call.selected = columns ?? null;
            return builder;
          },
          eq(column: string, value: unknown) {
            call.filters[column] = value;
            return builder;
          },
          ilike(column: string, value: unknown) {
            call.filters[`ilike:${column}`] = value;
            return builder;
          },
          in(column: string, value: unknown) {
            call.filters[column] = value;
            return builder;
          },
          is() {
            return builder;
          },
          order() {
            return builder;
          },
          limit() {
            return builder;
          },
          then(resolve: (value: { data: Array<Record<string, unknown>>; error: null }) => void) {
            if (table === "lawyer_referral_requests") {
              resolve({
                data: [
                  {
                    id: "55555555-5555-4555-8555-555555555555",
                    status: "sent_to_lawyer",
                    matching_status: "matched",
                    requested_lawyer_id: LAWYER_ID,
                    sale_id: SALE_ID,
                    sale_snapshot: {
                      id: SALE_ID,
                      title: "Appartement judiciaire",
                      city: "Bordeaux",
                      department: "33",
                      tribunal: "Tribunal judiciaire de Bordeaux",
                      tribunal_code: "TJ-BDX",
                      sale_date: "2026-07-20",
                      starting_price_eur: 92_000,
                      lawyer_name: "Me Source",
                      lawyer_contact: "source@example.test",
                    },
                    preferred_contact_method: "email",
                    financing_ready: true,
                    max_bid_eur: 126_000,
                    assigned_at: "2026-07-06T09:00:00.000Z",
                    sent_at: "2026-07-06T10:00:00.000Z",
                    responded_at: null,
                    created_at: "2026-07-06T08:30:00.000Z",
                    metadata,
                    updated_at: "2026-07-06T10:00:00.000Z",
                  },
                ],
                error: null,
              });
              return;
            }

            if (table === "referenced_lawyers") {
              const { status } = call.filters;
              resolve({
                data: Array.isArray(status)
                  ? formerRows.filter((row) => status.includes(row.status))
                  : availableRows,
                error: null,
              });
              return;
            }

            if (table === "information_agent_contacts") {
              const row = { scope_sale_id: null, bounce_status: "none" };
              resolve({
                data: contactOpposed ? [{ ...row, opposition_status: "opposed" }] : [],
                error: null,
              });
              return;
            }

            if (table === "information_agent_identity_oppositions") {
              const keys = call.filters.identity_key as string[];
              resolve({
                data: opposedKeys
                  .filter((key) => keys.includes(key))
                  .map((identity_key) => ({ identity_key })),
                error: null,
              });
              return;
            }

            resolve({ data: [], error: null });
          },
        };

        return builder;
      },
    },
  };

  return auth as unknown as SupabaseAuthContext & {
    calls: Array<{ table: string; selected: string | null; filters: Record<string, unknown> }>;
  };
}

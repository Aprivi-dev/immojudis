// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PRIVACY_REQUEST_TYPES } from "@/lib/privacy-request-types";
import type { PrivacyRequestAdminSummary } from "@/lib/privacy-requests";
import { resolutionLabel } from "@/lib/privacy-resolution-options";
import { AdminPrivacyRequestsPanel } from "./AdminPrivacyRequestsPanel";

const mocks = vi.hoisted(() => ({
  fetchRequests: vi.fn(),
  withdraw: vi.fn(),
  erase: vi.fn(),
  update: vi.fn(),
  guard: vi.fn(),
  withdrawalContext: vi.fn(),
  accountExport: vi.fn(),
}));

vi.mock("@/lib/client-api", () => ({
  executeAdminContractWithdrawal: mocks.withdraw,
  executeAdminPrivacyErasure: mocks.erase,
  fetchAdminPrivacyRequests: mocks.fetchRequests,
  fetchAdminProfessionalPrivacyExport: vi.fn(),
  fetchAdminAccountPrivacyExport: mocks.accountExport,
  fetchAdminContractWithdrawalContext: mocks.withdrawalContext,
  fetchAdminErasureGuard: mocks.guard,
  updateAdminPrivacyRequest: mocks.update,
}));
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }));

const REQUEST_ID = "76000000-0000-4000-8000-000000000103";
const WITHDRAWAL: PrivacyRequestAdminSummary = {
  id: REQUEST_ID,
  requestType: "contract_withdrawal",
  status: "received",
  identityStatus: "authenticated",
  requesterEmail: "client@example.test",
  userId: "76000000-0000-4000-8000-000000000001",
  subjectKind: "account",
  unreviewedReply: false,
  message: null,
  submittedAt: "2026-11-10T08:00:00.000Z",
  acknowledgedAt: "2026-11-10T08:00:00.000Z",
  dueAt: "2026-12-10T08:00:00.000Z",
  completedAt: null,
  resolutionCode: null,
  operatorNotes: null,
  updatedAt: "2026-11-10T08:00:00.123456+00:00",
  deadline: { daysRemaining: 26, overdue: false, dueSoon: false },
  withdrawalPurchaseId: null,
  withdrawalDeclarant: null,
  notifications: { operator: "sent", acknowledgement: "sent", closure: null },
  closureResponse: null,
};

function list(requests: PrivacyRequestAdminSummary[]) {
  return {
    requests,
    total: requests.length,
    openCount: requests.length,
    overdueCount: 0,
    truncated: false,
    offset: 0,
    limit: 100,
    hasMore: false,
  };
}

function renderPanel() {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <AdminPrivacyRequestsPanel />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mocks.fetchRequests.mockResolvedValue({
    requests: [WITHDRAWAL],
    total: 1,
    openCount: 1,
    overdueCount: 0,
    truncated: false,
    offset: 0,
    limit: 100,
    hasMore: false,
  });
  mocks.withdraw.mockResolvedValue({ refundedCents: 1200, subscriptionCancelled: true });
  mocks.withdrawalContext.mockResolvedValue({
    target: "subscription",
    hasStripeSubscription: true,
    purchaseDeducted: false,
    withdrawalPeriod: {
      lastDay: "2026-12-28",
      submittedAt: "2026-12-20T17:04:00.000Z",
      timing: "in_time",
    },
  });
  mocks.guard.mockResolvedValue({ refusals: [], confirmations: [] });
  mocks.erase.mockResolvedValue({});
  mocks.update.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AdminPrivacyRequestsPanel : rétractation", () => {
  it("n'envoie la rétractation, avec sa confirmation, qu'après « Confirmer »", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AdminPrivacyRequestsPanel />
      </QueryClientProvider>,
    );

    // Tant que les faits ne sont pas lus, rien ne s'exécute.
    const arm = await screen.findByRole("button", { name: "Résilier et rembourser" });
    expect((arm as HTMLButtonElement).disabled).toBe(true);
    expect(
      await screen.findByText(
        /Délai de rétractation : dernier jour le 28 décembre 2026 \(calcul prudent, heure de Paris, indicatif\)\. Rétractation envoyée le 20 décembre 2026 à 18 h 04 : dans le délai\./,
      ),
    ).toBeTruthy();
    // Dans le délai : aucune confirmation de plus.
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(arm);
    expect(mocks.withdraw).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Confirmer : résilier et rembourser" }));

    await waitFor(() => expect(mocks.withdraw).toHaveBeenCalledTimes(1));
    expect(mocks.withdraw.mock.calls[0][0]).toEqual({
      requestId: REQUEST_ID,
      refundMode: "prorata",
      confirm: true,
    });
  });
});

describe("AdminPrivacyRequestsPanel : achat déduit du premier mois", () => {
  const mode = () => screen.getByLabelText("Mode de remboursement") as HTMLSelectElement;

  it.each([
    ["mode proposé", null, "full"],
    ["autre choix de l'opérateur", "prorata", "prorata"],
  ])("%s : remboursement envoyé", async (_label, choice, expected) => {
    mocks.withdrawalContext.mockResolvedValue({
      target: "subscription",
      hasStripeSubscription: true,
      purchaseDeducted: true,
      withdrawalPeriod: null,
    });
    renderPanel();
    expect(await screen.findByText(/la vente achetée reste ouverte/)).toBeTruthy();
    expect(mode().value).toBe("full");
    if (choice) fireEvent.change(mode(), { target: { value: choice } });
    fireEvent.click(screen.getByRole("button", { name: "Résilier et rembourser" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmer : résilier et rembourser" }));
    await waitFor(() => expect(mocks.withdraw).toHaveBeenCalledTimes(1));
    expect(mocks.withdraw.mock.calls[0][0]).toMatchObject({ refundMode: expected });
  });

  it("faits illisibles : l'erreur est montrée, rien ne s'exécute avant une nouvelle lecture réussie", async () => {
    mocks.withdrawalContext.mockRejectedValueOnce(new Error("Rétractation illisible."));
    renderPanel();
    expect(await screen.findByText(/Rétractation illisible/)).toBeTruthy();
    const arm = screen.getByRole("button", { name: "Résilier et rembourser" }) as HTMLButtonElement;
    expect(arm.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    await waitFor(() => expect(arm.disabled).toBe(false));
    expect(screen.queryByText(/Rétractation illisible/)).toBeNull();
  });
});

describe("AdminPrivacyRequestsPanel : effacement d'un professionnel", () => {
  it("demande de traiter d'abord les « Retraits à faire » de l'adresse (lot C)", async () => {
    mocks.fetchRequests.mockResolvedValue({
      requests: [
        {
          ...WITHDRAWAL,
          requestType: "erasure",
          identityStatus: "verified",
          requesterEmail: "avocat@cabinet.example",
          userId: null,
          subjectKind: "information_agent_professional",
        },
      ],
      total: 1,
      openCount: 1,
      overdueCount: 0,
      truncated: false,
      offset: 0,
      limit: 100,
      hasMore: false,
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AdminPrivacyRequestsPanel />
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText(
        /Traitez d'abord les « Retraits à faire » de cette adresse : après l'effacement, les valeurs affichées ne peuvent plus être listées\./,
      ),
    ).toBeTruthy();
  });
});

describe("AdminPrivacyRequestsPanel : rétractation d'un achat à l'unité (M4)", () => {
  it("montre les faits de l'achat et rembourse intégralement après confirmation", async () => {
    mocks.fetchRequests.mockResolvedValue(
      list([{ ...WITHDRAWAL, withdrawalPurchaseId: "76000000-0000-4000-8000-000000000201" }]),
    );
    mocks.withdrawalContext.mockResolvedValue({
      target: "sale_unlock_purchase",
      purchase: {
        id: "76000000-0000-4000-8000-000000000201",
        state: "paid",
        paidAt: "2026-11-12T08:00:00.000Z",
        amountCents: 1900,
        currency: "eur",
        withdrawalPeriod: {
          lastDay: "2026-11-26",
          submittedAt: "2026-11-20T09:30:00.000Z",
          timing: "in_time",
        },
        accessProvided: true,
        deducted: false,
        waiverAcknowledged: true,
        confirmationSent: true,
      },
    });
    renderPanel();

    expect(
      await screen.findByText(/Accès fourni \(vente ouverte avec cet achat\) : oui/),
    ).toBeTruthy();
    expect(screen.getByText(/Payé le 12 nov\. 2026 : 19,00\s€ \(payé\)\./)).toBeTruthy();
    expect(
      screen.getByText(
        "Délai de rétractation : dernier jour le 26 novembre 2026 (calcul prudent, heure de Paris, indicatif). Rétractation envoyée le 20 novembre 2026 à 10 h 30 : dans le délai.",
      ),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Mode de remboursement")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Rembourser l’achat" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmer : rembourser l’achat" }));
    await waitFor(() => expect(mocks.withdraw).toHaveBeenCalledTimes(1));
    expect(mocks.withdraw.mock.calls[0][0]).toEqual({
      requestId: REQUEST_ID,
      refundMode: "full",
      confirm: true,
    });
  });
  it("signale un achat déduit du premier mois d'un abonnement", async () => {
    mocks.fetchRequests.mockResolvedValue(
      list([{ ...WITHDRAWAL, withdrawalPurchaseId: "76000000-0000-4000-8000-000000000201" }]),
    );
    mocks.withdrawalContext.mockResolvedValue({
      target: "sale_unlock_purchase",
      purchase: {
        id: "76000000-0000-4000-8000-000000000201",
        state: "paid",
        paidAt: "2026-11-12T08:00:00.000Z",
        amountCents: 1900,
        currency: "eur",
        withdrawalPeriod: {
          lastDay: "2026-11-26",
          submittedAt: "2026-11-30T09:30:00.000Z",
          timing: "late",
        },
        accessProvided: false,
        deducted: true,
        waiverAcknowledged: true,
        confirmationSent: true,
      },
    });
    renderPanel();

    expect(
      await screen.findByText(
        /Déduit du premier mois d’un abonnement : oui\. Plus remboursable seul/,
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        /Rétractation envoyée le 30 novembre 2026 à 10 h 30 : après ce dernier jour, à vérifier\./,
      ),
    ).toBeTruthy();
  });

  it.each([
    [
      "within_margin",
      "après ce dernier jour à Paris, dans la marge d’outre-mer : dans le délai si le client est outre-mer et que son délai n’y était pas fini.",
    ],
    ["late", "après ce dernier jour, à vérifier."],
  ])(
    "envoyée après le dernier jour (%s) : le remboursement exige la case de confirmation, envoyée au serveur",
    async (timing, label) => {
      mocks.fetchRequests.mockResolvedValue(
        list([{ ...WITHDRAWAL, withdrawalPurchaseId: "76000000-0000-4000-8000-000000000201" }]),
      );
      mocks.withdrawalContext.mockResolvedValue({
        target: "sale_unlock_purchase",
        purchase: {
          id: "76000000-0000-4000-8000-000000000201",
          state: "paid",
          paidAt: "2026-11-12T08:00:00.000Z",
          amountCents: 1900,
          currency: "eur",
          withdrawalPeriod: {
            lastDay: "2026-11-26",
            submittedAt: "2026-11-26T23:30:00.000Z",
            timing,
          },
          accessProvided: false,
          deducted: false,
          waiverAcknowledged: true,
          confirmationSent: true,
        },
      });
      renderPanel();

      expect(await screen.findByText(`à 0 h 30 : ${label}`, { exact: false })).toBeTruthy();
      const arm = screen.getByRole("button", { name: "Rembourser l’achat" }) as HTMLButtonElement;
      expect(arm.disabled).toBe(true);
      fireEvent.click(
        screen.getByLabelText(
          "Je confirme le remboursement d’une rétractation envoyée après le dernier jour du délai.",
        ),
      );
      expect(arm.disabled).toBe(false);
      fireEvent.click(arm);
      fireEvent.click(screen.getByRole("button", { name: "Confirmer : rembourser l’achat" }));
      await waitFor(() => expect(mocks.withdraw).toHaveBeenCalledTimes(1));
      expect(mocks.withdraw.mock.calls[0][0]).toEqual({
        requestId: REQUEST_ID,
        refundMode: "full",
        confirm: true,
        confirmLateWithdrawal: true,
      });
    },
  );

  it("abonnement envoyé après le dernier jour : même case ; conclusion inconnue : rien de plus", async () => {
    mocks.withdrawalContext.mockResolvedValue({
      target: "subscription",
      hasStripeSubscription: true,
      purchaseDeducted: false,
      withdrawalPeriod: {
        lastDay: "2026-12-28",
        submittedAt: "2027-01-05T09:00:00.000Z",
        timing: "late",
      },
    });
    renderPanel();
    expect(await screen.findByRole("checkbox")).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Résilier et rembourser" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    cleanup();

    mocks.withdrawalContext.mockResolvedValue({
      target: "subscription",
      hasStripeSubscription: true,
      purchaseDeducted: false,
      withdrawalPeriod: null,
    });
    renderPanel();
    expect(
      await screen.findByText(/Délai de rétractation : date de conclusion inconnue\./),
    ).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(
      (screen.getByRole("button", { name: "Résilier et rembourser" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });
});

describe("AdminPrivacyRequestsPanel : prénom et nom déclarés", () => {
  it("les montre pour une rétractation qui en porte, rien sinon", async () => {
    mocks.fetchRequests.mockResolvedValue(
      list([{ ...WITHDRAWAL, withdrawalDeclarant: "Camille Martin" }]),
    );
    renderPanel();
    expect(await screen.findByText("Prénom et nom déclarés : Camille Martin")).toBeTruthy();
    cleanup();

    mocks.fetchRequests.mockResolvedValue(list([WITHDRAWAL]));
    renderPanel();
    await screen.findByRole("heading", { name: "Rétractation d’un contrat" });
    expect(screen.queryByText(/Prénom et nom déclarés/)).toBeNull();
  });
});

describe("AdminPrivacyRequestsPanel : lecture et emails", () => {
  it("ne dit pas qu'il n'y a aucune demande quand la lecture échoue", async () => {
    mocks.fetchRequests.mockRejectedValue(new Error("Lecture impossible"));
    renderPanel();
    expect((await screen.findByRole("alert")).textContent).toContain("Lecture impossible");
    expect(screen.queryByText("Aucune demande enregistrée.")).toBeNull();
    expect(screen.queryByText(/demande ouverte/)).toBeNull();
  });

  it("ne signale que les emails qui ne sont pas partis", async () => {
    mocks.fetchRequests.mockResolvedValue(
      list([
        {
          ...WITHDRAWAL,
          notifications: { operator: "sent", acknowledgement: "failed", closure: null },
        },
      ]),
    );
    renderPanel();
    expect(await screen.findByText("Accusé de réception : envoi en échec")).toBeTruthy();
    expect(screen.queryByText(/exploitation/i)).toBeNull();
  });
});

describe("AdminPrivacyRequestsPanel : réponse jamais relue avant la suppression de sa vente", () => {
  const UNREVIEWED: PrivacyRequestAdminSummary = {
    ...WITHDRAWAL,
    requestType: "objection",
    identityStatus: "additional_verification_required",
    userId: null,
    subjectKind: "information_agent_professional",
    unreviewedReply: true,
    message: "Ne m'écrivez plus.",
    notifications: { operator: "sent", acknowledgement: null, closure: null },
  };

  it("dit d'où elle vient et quoi faire, et se clôt sans annoncer d'email", async () => {
    mocks.fetchRequests.mockResolvedValue(list([UNREVIEWED]));
    renderPanel();

    expect(await screen.findByText(/jamais relue avant la suppression de la vente/)).toBeTruthy();
    expect(
      screen.getByText(/répondez-lui depuis contact@immojudis\.com avant l’échéance/),
    ).toBeTruthy();
    expect(screen.getByText(/ouvrir le lien « Ne plus être contacté »/)).toBeTruthy();
    expect(screen.queryByLabelText(/Réponse au demandeur/)).toBeNull();
    expect(screen.queryByPlaceholderText(/email de clôture/)).toBeNull();
    expect(screen.queryByText(/jamais envoyé/)).toBeNull();

    fireEvent.change(screen.getByLabelText("Statut"), { target: { value: "rejected" } });
    fireEvent.change(screen.getByLabelText(/Issue de la demande/), {
      target: { value: "request_refused" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer le traitement" }));
    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));
    expect(mocks.update.mock.calls[0][0]).not.toHaveProperty("response");
  });

  it("texte non retrouvé : dit où le chercher, au lieu de le lire", async () => {
    mocks.fetchRequests.mockResolvedValue(list([{ ...UNREVIEWED, message: null }]));
    renderPanel();
    expect(
      await screen.findByText(
        /^Le texte de la réponse n’a pas été retrouvé : cherchez-le chez Resend, dans les emails reçus \(ces réponses n’arrivent pas dans la boîte contact@\)\. Si la personne/,
      ),
    ).toBeTruthy();
    expect(screen.getByText("Texte de la réponse non retrouvé.")).toBeTruthy();
    expect(screen.queryByText(/Lisez son texte|Aucune précision fournie/)).toBeNull();
  });

  it("close : l'origine reste affichée, sans consigne ni email manquant", async () => {
    mocks.fetchRequests.mockResolvedValue(
      list([{ ...UNREVIEWED, status: "completed", resolutionCode: "request_handled" }]),
    );
    renderPanel();
    expect(await screen.findByText(/jamais relue avant la suppression de la vente/)).toBeTruthy();
    expect(screen.queryByText(/répondez-lui/)).toBeNull();
    expect(screen.queryByText(/jamais envoyé/)).toBeNull();
  });
});

describe("AdminPrivacyRequestsPanel : motifs de refus d'un effacement", () => {
  const ERASURE: PrivacyRequestAdminSummary = {
    ...WITHDRAWAL,
    requestType: "erasure",
    identityStatus: "verified",
  };

  const button = () =>
    screen.getByRole("button", { name: "Effacer définitivement" }) as HTMLButtonElement;
  const retypeEmail = async () =>
    fireEvent.change(
      await screen.findByLabelText("Email du demandeur pour confirmer l'effacement"),
      { target: { value: "client@example.test" } },
    );

  it("montre les motifs du serveur et ferme le bouton", async () => {
    mocks.fetchRequests.mockResolvedValue(list([ERASURE]));
    mocks.guard.mockResolvedValue({
      refusals: ["Un paiement est contesté auprès de la banque."],
      confirmations: [],
    });
    renderPanel();

    expect(await screen.findByText("Un paiement est contesté auprès de la banque.")).toBeTruthy();
    expect(screen.getByText("Effacement impossible pour l'instant :")).toBeTruthy();
    await retypeEmail();
    expect(button().disabled).toBe(true);
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("sans motif, l'adresse retapée suffit", async () => {
    mocks.fetchRequests.mockResolvedValue(list([ERASURE]));
    renderPanel();

    await retypeEmail();
    expect(screen.getByText(/Les preuves d'achat .* détachées du compte\./)).toBeTruthy();
    await waitFor(() => expect(button().disabled).toBe(false));
    fireEvent.click(button());
    await waitFor(() => expect(mocks.erase).toHaveBeenCalledTimes(1));
    expect(mocks.erase.mock.calls[0][0]).toEqual({
      requestId: REQUEST_ID,
      confirmEmail: "client@example.test",
    });
  });

  it("un motif définitif : une case chacun, la liste vue est envoyée ; refusée, elle se recharge", async () => {
    const reasons = ["1 achat(s) perdu(s) en litige.", "Un remboursement a échoué."];
    mocks.fetchRequests.mockResolvedValue(list([ERASURE]));
    mocks.guard.mockResolvedValue({ refusals: [], confirmations: reasons });
    mocks.erase.mockRejectedValueOnce(new Error("À confirmer"));
    renderPanel();

    fireEvent.click(await screen.findByLabelText(reasons[0]!));
    expect(screen.getByRole("group").textContent).toContain("un par un\u00a0:");
    await retypeEmail();
    expect(button().disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(reasons[1]!));
    expect(button().disabled).toBe(false);

    mocks.guard.mockResolvedValue({ refusals: [], confirmations: [...reasons, "Un autre."] });
    fireEvent.click(button());
    await screen.findByLabelText("Un autre.");
    expect(mocks.erase.mock.calls[0][0]).toMatchObject({ confirmedReasons: reasons });
    expect(button().disabled).toBe(true);
  });

  it("dit pourquoi le bouton est fermé tant que l'identité n'est pas vérifiée", async () => {
    mocks.fetchRequests.mockResolvedValue(list([{ ...ERASURE, identityStatus: "authenticated" }]));
    renderPanel();

    await retypeEmail();
    expect(button().disabled).toBe(true);
    const reason = screen.getByText("Enregistrez d'abord l'identité comme vérifiée.");
    expect(button().getAttribute("aria-describedby")).toBe(reason.id);
  });

  it("vérification impossible : le bouton reste fermé", async () => {
    mocks.fetchRequests.mockResolvedValue(list([ERASURE]));
    mocks.guard.mockRejectedValue(new Error("Vérification impossible."));
    renderPanel();

    await screen.findByText(/Vérification impossible|Vérification avant effacement impossible/);
    await retypeEmail();
    expect(button().disabled).toBe(true);
  });
});

describe("AdminPrivacyRequestsPanel : export d'un titulaire de compte (M3) et refus motivé", () => {
  it("propose l'export JSON pour une demande d'accès d'un compte", async () => {
    mocks.fetchRequests.mockResolvedValue(list([{ ...WITHDRAWAL, requestType: "access" }]));
    mocks.accountExport.mockResolvedValue({ generatedAt: "2026-11-16T08:00:00.000Z" });
    URL.createObjectURL = vi.fn(() => "blob:export");
    URL.revokeObjectURL = vi.fn();
    renderPanel();

    fireEvent.click(
      await screen.findByRole("button", { name: "Télécharger les données du compte (JSON)" }),
    );
    expect(screen.getByText(/les achats et paiements que l'effacement garde/)).toBeTruthy();
    await waitFor(() => expect(mocks.accountExport).toHaveBeenCalledTimes(1));
    expect(mocks.accountExport.mock.calls[0][0]).toBe(REQUEST_ID);
  });

  it("n'enregistre pas un refus sans réponse au demandeur", async () => {
    mocks.fetchRequests.mockResolvedValue(list([{ ...WITHDRAWAL, requestType: "objection" }]));
    renderPanel();

    const status = await screen.findByLabelText("Statut");
    fireEvent.change(status, { target: { value: "rejected" } });
    fireEvent.change(screen.getByLabelText(/^Issue de la demande/), { target: { value: "other" } });
    fireEvent.change(screen.getByLabelText("Précisez l’issue"), {
      target: { value: "objection_refused" },
    });
    const save = screen.getByRole("button", { name: "Enregistrer le traitement" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Réponse au demandeur/), {
      target: { value: "Motif impérieux et légitime : obligation de publication." },
    });
    fireEvent.click(save);
    await waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));
    expect(mocks.update.mock.calls[0][0]).toMatchObject({
      status: "rejected",
      response: "Motif impérieux et légitime : obligation de publication.",
    });
  });
});

describe("AdminPrivacyRequestsPanel : issue de la demande", () => {
  const outcome = async () =>
    (await screen.findByLabelText(/^Issue de la demande/)) as HTMLSelectElement;
  const shown = async () => (await outcome()).selectedOptions[0].text;
  const setStatus = (value: string) =>
    fireEvent.change(screen.getByLabelText("Statut"), { target: { value } });
  const saveButton = () =>
    screen.getByRole("button", { name: "Enregistrer le traitement" }) as HTMLButtonElement;
  const freeCode = () => screen.getByLabelText("Précisez l’issue") as HTMLInputElement;
  async function sent() {
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.update).toHaveBeenCalled());
    return mocks.update.mock.calls.at(-1)![0];
  }
  const open = (overrides: Partial<PrivacyRequestAdminSummary>) => {
    mocks.fetchRequests.mockResolvedValue(list([{ ...WITHDRAWAL, ...overrides }]));
    renderPanel();
    return outcome();
  };

  it.each(
    PRIVACY_REQUEST_TYPES.flatMap((type) => [
      [type, "completed"] as const,
      [type, "rejected"] as const,
    ]),
  )("%s, %s : chaque issue affichée est celle envoyée", async (requestType, status) => {
    await open({ requestType });
    setStatus(status);
    fireEvent.change(screen.getByLabelText(/Réponse au demandeur/), { target: { value: "Motif" } });
    const options = [...(await outcome()).options].filter(
      ({ value }) => value !== "" && value !== "other",
    );
    expect(options.length).toBeGreaterThan(0);
    for (const { value, text } of options) {
      fireEvent.change(await outcome(), { target: { value } });
      expect(await shown()).toBe(text);
      expect(text).toBe(resolutionLabel(value));
      mocks.update.mockClear();
      expect(await sent()).toMatchObject({ status, resolutionCode: value });
      await waitFor(() => expect(saveButton().disabled).toBe(false));
    }
  });

  it("revient à « À choisir » quand le statut ne permet plus l'issue choisie", async () => {
    const select = await open({ requestType: "access" });
    setStatus("completed");
    fireEvent.change(select, { target: { value: "access_copy_delivered" } });
    setStatus("rejected");
    fireEvent.change(screen.getByLabelText(/Réponse au demandeur/), { target: { value: "Motif" } });
    expect(await shown()).toBe("À choisir");
    expect(saveButton().disabled).toBe(true);
    setStatus("in_review");
    expect((await sent()).resolutionCode).toBe("");
  });

  it("montre et renvoie l'issue enregistrée par le site", async () => {
    await open({ status: "completed", resolutionCode: "withdrawal_executed" });
    expect(await shown()).toBe("Rétractation exécutée par le site");
    expect((await sent()).resolutionCode).toBe("withdrawal_executed");
  });

  it("envoie la version affichée ; une demande changée repart de la version rechargée", async () => {
    await open({ requestType: "access" });
    mocks.fetchRequests.mockResolvedValue(
      list([
        { ...WITHDRAWAL, requestType: "access", updatedAt: "v2", operatorNotes: "Note du site" },
      ]),
    );
    expect((await sent()).updatedAt).toBe(WITHDRAWAL.updatedAt);
    await waitFor(() =>
      expect((screen.getByLabelText("Notes internes") as HTMLTextAreaElement).value).toBe(
        "Note du site",
      ),
    );
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    mocks.update.mockClear();
    expect(await sent()).toMatchObject({ updatedAt: "v2", operatorNotes: "Note du site" });
  });

  it("garde le code libre quand on change de choix puis qu'on revient", async () => {
    const select = await open({
      requestType: "objection",
      status: "in_review",
      resolutionCode: "code_libre",
    });
    expect(await shown()).toBe("Autre issue");
    fireEvent.change(select, { target: { value: "" } });
    fireEvent.change(select, { target: { value: "other" } });
    expect(freeCode().value).toBe("code_libre");
    expect((await sent()).resolutionCode).toBe("code_libre");
  });

  it("repart de la version rechargée après une rétractation exécutée par le site", async () => {
    await open({});
    fireEvent.click(await screen.findByRole("button", { name: "Résilier et rembourser" }));
    mocks.fetchRequests.mockResolvedValue(
      list([
        {
          ...WITHDRAWAL,
          updatedAt: "v2",
          status: "completed",
          resolutionCode: "withdrawal_executed",
        },
      ]),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Confirmer : résilier et rembourser" }),
    );
    await waitFor(async () => expect(await shown()).toBe("Rétractation exécutée par le site"));
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    expect(await sent()).toMatchObject({
      status: "completed",
      resolutionCode: "withdrawal_executed",
    });
  });
});

describe("AdminPrivacyRequestsPanel : lisibilité", () => {
  const css = readFileSync(join(process.cwd(), "src/styles.css"), "utf8");
  /** Couleur d'un jeton du thème (première définition, `:root`), en RVB. */
  function token(name: string): number[] {
    const value = new RegExp(`--${name}:\\s*([^;]+);`).exec(css)![1].trim();
    const alias = /^var\(--([\w-]+)\)$/.exec(value);
    if (alias) return token(alias[1]);
    return [1, 3, 5].map((start) => parseInt(value.slice(start, start + 2), 16));
  }
  function contrast(a: number[], b: number[]): number {
    const luminance = (rgb: number[]) => {
      const [r, g, b] = rgb
        .map((channel) => channel / 255)
        .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
  }
  /** Premier jeton de couleur `text-…` ou `bg-…` porté par l'élément ou un de ses parents. */
  function color(element: Element | null, kind: "text" | "bg"): number[] {
    for (let node = element; node; node = node.parentElement) {
      const found = [...node.classList]
        .map((name) => new RegExp(`^${kind}-(danger|warning|foreground|card)(-tint)?$`).exec(name))
        .find(Boolean);
      if (found) return token(found[0].slice(kind.length + 1));
    }
    throw new Error(`aucun jeton ${kind}`);
  }

  it("la zone d'effacement et l'alerte d'échéance ont un contraste d'au moins 4,5", async () => {
    mocks.guard.mockResolvedValue({
      refusals: ["Un abonnement est en cours."],
      confirmations: ["Un remboursement a échoué."],
    });
    mocks.fetchRequests.mockResolvedValue({
      ...list([
        {
          ...WITHDRAWAL,
          requestType: "erasure",
          identityStatus: "verified",
          deadline: { daysRemaining: 3, overdue: false, dueSoon: true },
        },
      ]),
      dueSoonCount: 1,
    });
    renderPanel();

    const guard = await screen.findByText("Un abonnement est en cours.");
    const button = screen.getByRole("button", { name: "Effacer définitivement" });
    const texts = [
      screen.getByText(/Action irréversible/),
      screen.getByText("Effacement impossible pour l'instant :"),
      guard,
      screen.getByText(/À régler d'abord/),
      screen.getByText("Ne changera plus, à confirmer un par un :"),
      screen.getByText("Un remboursement a échoué."),
      screen.getByRole("textbox", { name: "Email du demandeur pour confirmer l'effacement" }),
      button,
    ];
    for (const element of texts)
      expect(contrast(color(element, "text"), color(element, "bg"))).toBeGreaterThanOrEqual(4.5);

    // L'alerte d'échéance est posée sur le panneau (`--card`) : jeton porté par elle-même.
    const alert = screen.getByText(/à traiter dans les 7 jours/);
    expect(contrast(color(alert, "text"), color(alert, "bg"))).toBeGreaterThanOrEqual(4.5);
  });
});

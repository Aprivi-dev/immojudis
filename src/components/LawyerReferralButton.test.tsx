// @vitest-environment jsdom
import { QueryClient, QueryClientProvider, focusManager } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  fetchAccessPlan: vi.fn(),
  fetchLawyerReferrals: vi.fn(),
  fetchLawyerReferralPreview: vi.fn(),
  requestLawyerReferral: vi.fn(),
  toastMessage: vi.fn(),
}));

vi.mock("@/lib/toast", () => ({
  toast: { message: mocks.toastMessage, success: vi.fn(), error: vi.fn() },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, replace: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
}));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: "user-1" }, loading: false }),
}));
vi.mock("@/lib/client-billing", () => ({ fetchAccessPlan: mocks.fetchAccessPlan }));
vi.mock("@/lib/client-api", () => ({
  fetchLawyerReferrals: mocks.fetchLawyerReferrals,
  fetchLawyerReferralPreview: mocks.fetchLawyerReferralPreview,
  requestLawyerReferral: mocks.requestLawyerReferral,
}));

import { LawyerReferralButton } from "./LawyerReferralButton";

const LAWYER = {
  id: "lawyer-1",
  displayName: "Me Dupont",
  firmName: "Cabinet Dupont",
  barAssociation: "Bordeaux",
  city: "Bordeaux",
  department: "33",
};

beforeEach(() => {
  mocks.fetchAccessPlan.mockResolvedValue({ plan: { features: { lawyerReferrals: "enabled" } } });
  mocks.fetchLawyerReferrals.mockResolvedValue({ requests: [] });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderButton(props: { requestedLawyerId?: string } = {}) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <LawyerReferralButton saleId="sale-1" {...props} />
    </QueryClientProvider>,
  );
}

async function openRecap(props: { requestedLawyerId?: string } = {}) {
  renderButton(props);
  fireEvent.click(await screen.findByRole("button", { name: "Mise en relation Immojudis" }));
  return screen.getByRole("group", { name: "Récapitulatif avant mise en relation" });
}

describe("LawyerReferralButton", () => {
  it("nomme l'avocat destinataire et sa mise en avant payante avant le consentement", async () => {
    mocks.fetchLawyerReferralPreview.mockResolvedValue({
      recipient: { ...LAWYER, placement: "active" },
    });
    const recap = await openRecap();

    await waitFor(() => expect(recap.textContent).toContain("Me Dupont · Cabinet Dupont"));
    const text = recap.textContent ?? "";
    expect(text).toContain("Cet avocat bénéficie d'une mise en avant payante sur Immojudis.");
    expect(text).toContain(
      "Vous restez libre de choisir un autre avocat dans l'annuaire ou d'en contacter un directement. Ses honoraires sont fixés librement avec lui.",
    );
    expect(text).not.toMatch(/forfait|ne perçoit aucune part|peut être un partenaire/i);
    expect(mocks.fetchLawyerReferralPreview).toHaveBeenCalledWith({
      saleId: "sale-1",
      lawyerId: undefined,
    });
    expect(mocks.requestLawyerReferral).not.toHaveBeenCalled();
  });

  it("indique une mise en avant en essai, sans dire qu'elle est déjà payée", async () => {
    mocks.fetchLawyerReferralPreview.mockResolvedValue({
      recipient: { ...LAWYER, placement: "trial" },
    });
    const recap = await openRecap();

    await waitFor(() => expect(recap.textContent).toContain("période d'essai de l'offre payante"));
    expect(recap.textContent).not.toContain("mise en avant payante sur Immojudis.");
  });

  it("dit que l'avocat ne rémunère pas Immojudis sans mise en avant", async () => {
    mocks.fetchLawyerReferralPreview.mockResolvedValue({
      recipient: { ...LAWYER, placement: "none" },
    });
    const recap = await openRecap({ requestedLawyerId: "lawyer-1" });

    await waitFor(() =>
      expect(recap.textContent).toContain("Cet avocat ne rémunère pas Immojudis."),
    );
    expect(recap.textContent).not.toContain("mise en avant payante sur Immojudis.");
    expect(mocks.fetchLawyerReferralPreview).toHaveBeenCalledWith({
      saleId: "sale-1",
      lawyerId: "lawyer-1",
    });
  });

  it("le dit quand aucun avocat n'est déterminable, sans promettre de transmission", async () => {
    mocks.fetchLawyerReferralPreview.mockResolvedValue({ recipient: null });
    const recap = await openRecap();

    await waitFor(() => expect(recap.textContent).toContain("Avocat destinataire : aucun."));
    expect(recap.textContent).toContain("Aucun avocat n'est désigné automatiquement");
    expect(recap.textContent).toContain(
      "ne peut la transmettre qu'à un avocat référencé du barreau compétent ;",
    );
    expect(recap.textContent).not.toContain("mise en avant");
  });

  it("n'autorise le consentement qu'une fois le destinataire connu", async () => {
    let resolvePreview: (value: unknown) => void = () => undefined;
    mocks.fetchLawyerReferralPreview.mockReturnValue(
      new Promise((resolve) => {
        resolvePreview = resolve;
      }),
    );
    const recap = await openRecap();
    const checkbox = recap.querySelector("input[type=checkbox]") as HTMLInputElement;
    const send = screen.getByRole("button", { name: "Envoyer la demande" }) as HTMLButtonElement;

    expect(checkbox.disabled).toBe(true);
    expect(send.disabled).toBe(true);

    resolvePreview({ recipient: { ...LAWYER, placement: "active" } });
    await waitFor(() => expect(checkbox.disabled).toBe(false));
    fireEvent.click(checkbox);
    expect(send.disabled).toBe(false);

    // La demande nomme l'avocat montré : le tour de rôle peut avancer avant l'envoi.
    mocks.requestLawyerReferral.mockResolvedValue({ matchedLawyer: LAWYER });
    fireEvent.click(send);
    await waitFor(() =>
      expect(mocks.requestLawyerReferral).toHaveBeenCalledWith({
        data: {
          saleId: "sale-1",
          lawyerId: undefined,
          shownLawyerId: "lawyer-1",
          dataSharingConfirmed: true,
        },
      }),
    );
  });

  it("bloque le consentement si le destinataire ne peut pas être déterminé", async () => {
    mocks.fetchLawyerReferralPreview.mockRejectedValue(new Error("Prévisualisation indisponible"));
    const recap = await openRecap();

    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    const checkbox = recap.querySelector("input[type=checkbox]") as HTMLInputElement;
    expect(checkbox.disabled).toBe(true);
    expect(mocks.requestLawyerReferral).not.toHaveBeenCalled();
  });

  it("ne liste que les données réellement transmises", async () => {
    mocks.fetchLawyerReferralPreview.mockResolvedValue({ recipient: null });
    const recap = await openRecap();

    const items = Array.from(recap.querySelectorAll("li")).map((item) => item.textContent);
    expect(items).toHaveLength(3);
    expect(recap.textContent).toContain("Aucune autre donnée de votre compte n'est transmise.");
  });

  it("dit au serveur qu'aucun avocat n'était disponible", async () => {
    mocks.fetchLawyerReferralPreview.mockResolvedValue({ recipient: null });
    mocks.requestLawyerReferral.mockResolvedValue({ matchedLawyer: null });
    const recap = await openRecap();
    await waitFor(() => expect(recap.textContent).toContain("Avocat destinataire : aucun."));

    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Envoyer la demande" }));

    await waitFor(() =>
      expect(mocks.requestLawyerReferral).toHaveBeenCalledWith({
        data: expect.objectContaining({ shownLawyerId: null }),
      }),
    );
  });

  describe("relecture du destinataire après l'accord", () => {
    const CHANGED = "Le destinataire a changé : donnez à nouveau votre accord.";
    const checkbox = () => screen.getByRole("checkbox") as HTMLInputElement;
    const send = () =>
      screen.getByRole("button", { name: "Envoyer la demande" }) as HTMLButtonElement;
    /** Retour sur l'onglet : le destinataire est relu. */
    const refocus = () =>
      act(async () => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
    const agree = async () => {
      mocks.fetchLawyerReferralPreview.mockResolvedValueOnce({
        recipient: { ...LAWYER, placement: "none" },
      });
      mocks.requestLawyerReferral.mockResolvedValue({ matchedLawyer: LAWYER });
      await openRecap();
      await screen.findByText("Me Dupont · Cabinet Dupont");
      fireEvent.click(checkbox());
      expect(send().disabled).toBe(false);
    };

    afterEach(() => focusManager.setFocused(undefined));

    it("n'envoie rien pendant la relecture, puis garde l'accord pour le même avocat", async () => {
      await agree();
      let resolvePreview: (value: unknown) => void = () => undefined;
      mocks.fetchLawyerReferralPreview.mockReturnValueOnce(
        new Promise((resolve) => {
          resolvePreview = resolve;
        }),
      );
      await refocus();
      await screen.findByText(/Recherche de l'avocat/);

      expect(send().disabled).toBe(true);
      fireEvent.click(send());
      expect(mocks.requestLawyerReferral).not.toHaveBeenCalled();

      resolvePreview({ recipient: { ...LAWYER, placement: "none" } });
      await waitFor(() => expect(send().disabled).toBe(false));
      expect(screen.queryByText(CHANGED)).toBeNull();
    });

    it("n'envoie rien après une relecture en échec", async () => {
      await agree();
      mocks.fetchLawyerReferralPreview.mockRejectedValueOnce(new Error("indisponible"));
      await refocus();
      await screen.findByRole("alert");

      expect(send().disabled).toBe(true);
      fireEvent.click(send());
      expect(mocks.requestLawyerReferral).not.toHaveBeenCalled();
    });

    it("redemande l'accord quand l'avocat a changé, et envoie la demande au nouveau", async () => {
      await agree();
      mocks.fetchLawyerReferralPreview.mockResolvedValueOnce({
        recipient: { ...LAWYER, id: "lawyer-2", displayName: "Me Martin", placement: "none" },
      });
      await refocus();
      await screen.findByText("Me Martin · Cabinet Dupont");

      expect(checkbox().checked).toBe(false);
      expect(send().disabled).toBe(true);
      expect(screen.getByText(CHANGED)).toBeTruthy();

      fireEvent.click(checkbox());
      expect(screen.queryByText(CHANGED)).toBeNull();
      fireEvent.click(send());
      await waitFor(() =>
        expect(mocks.requestLawyerReferral).toHaveBeenCalledWith({
          data: expect.objectContaining({ shownLawyerId: "lawyer-2" }),
        }),
      );
    });
  });

  describe("demande déjà faite pour cette vente", () => {
    const REQUEST = {
      id: "request-1",
      status: "sent_to_lawyer",
      statusLabel: "Transmise à l'avocat référencé",
      nextStep: "Suite de la demande.",
      requestedLawyerId: "lawyer-1",
      matchedLawyer: LAWYER,
      lawyerNameWithheld: false,
      createdAt: "2026-07-06T08:30:00.000Z",
    };

    it.each([
      ["sur la ligne de l'avocat concerné", "lawyer-1", true],
      ["sur la fiche de la vente", undefined, true],
      ["pas sur la ligne d'un autre avocat", "lawyer-2", false],
    ])("affiche le suivi : %s", async (_label, requestedLawyerId, shown) => {
      mocks.fetchLawyerReferrals.mockResolvedValue({ requests: [REQUEST] });
      renderButton({ requestedLawyerId });
      await screen.findByRole("button", { name: "Demande avocat en cours" });
      expect(screen.queryByText("Suite de la demande.") !== null).toBe(shown);
    });

    it("n'ouvre pas le récapitulatif et le dit quand elle est encore ouverte", async () => {
      mocks.fetchLawyerReferrals.mockResolvedValue({ requests: [REQUEST] });
      renderButton({ requestedLawyerId: "lawyer-2" });
      fireEvent.click(await screen.findByRole("button", { name: "Demande avocat en cours" }));

      expect(mocks.toastMessage).toHaveBeenCalledWith(
        "Une demande de mise en relation existe déjà pour cette vente.",
      );
      expect(screen.queryByRole("group")).toBeNull();
      expect(mocks.fetchLawyerReferralPreview).not.toHaveBeenCalled();
    });

    it("garde une formule neutre quand le nom de l'avocat n'est plus affiché", async () => {
      mocks.fetchLawyerReferrals.mockResolvedValue({
        requests: [{ ...REQUEST, matchedLawyer: null, lawyerNameWithheld: true }],
      });
      renderButton();
      expect(
        await screen.findByText("Avocat référencé : son nom n'est plus affiché sur Immojudis."),
      ).toBeTruthy();
    });
  });
});

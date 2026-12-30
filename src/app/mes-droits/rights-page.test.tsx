// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchPrivacyRequests: vi.fn(),
  createPrivacyRequestClient: vi.fn(),
}));

vi.mock("@/lib/client-api", () => ({
  fetchPrivacyRequests: mocks.fetchPrivacyRequests,
  createPrivacyRequestClient: mocks.createPrivacyRequestClient,
}));
// L'adresse vient du routeur : pendant une navigation interne, `window.location` est encore l'ancienne.
const address = vi.hoisted(() => ({ search: "" }));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(address.search),
}));
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { ACCOUNT_REMOVAL_REQUEST_HREF } from "@/lib/privacy-request-types";
import { RightsPage } from "./rights-page";

function renderPage() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RightsPage />
    </QueryClientProvider>,
  );
}

function request(overrides: Record<string, unknown>) {
  return {
    id: "r1",
    requestType: "access",
    status: "received",
    message: null,
    resolutionCode: null,
    submittedAt: "2026-11-01T10:00:00.000Z",
    dueAt: "2026-12-01T10:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  mocks.fetchPrivacyRequests.mockResolvedValue({ requests: [] });
  mocks.createPrivacyRequestClient.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("/mes-droits (repasse n° 6 et 14)", () => {
  it("garde le texte des droits et un seul titre de page", () => {
    renderPage();
    expect(screen.getByRole("heading", { level: 1, name: "Mes droits" })).toBeTruthy();
    expect(document.body.textContent).toContain(
      "aucune pièce d’identité n’est demandée sauf doute raisonnable",
    );
    expect(document.body.textContent).toContain("dans un délai maximal d’un mois");
  });

  it("présente des champs lisibles, décrits, et un bouton principal", () => {
    renderPage();
    const select = screen.getByRole("combobox", { name: "Nature de la demande" });
    expect(select.className).toContain("field-line");
    expect(select.getAttribute("aria-describedby")).toBe("rights-request-detail");
    expect(screen.getByRole("textbox", { name: "Précisions utiles" }).className).toContain(
      "field-line",
    );
    expect(screen.getByRole("button", { name: "Envoyer la demande" }).className).toContain(
      "bg-brand-navy",
    );
  });

  it("affiche les statuts à la couleur de l'état, sans couleurs d'un thème sombre", async () => {
    mocks.fetchPrivacyRequests.mockResolvedValue({
      requests: [request({ id: "a" }), request({ id: "b", status: "completed" })],
    });
    renderPage();

    expect((await screen.findByText("Traitée")).className).toContain("text-success");
    expect(screen.getByText("Reçue").className).toContain("text-gold-text");
    expect(document.body.innerHTML).not.toMatch(
      /text-(?:emerald|red)-(?:100|200)\b|text-\[1[01]px\]|text-\[10px\]|border-white\/10/,
    );
  });

  it("dit un suivi non chargé, sans annoncer « aucune demande », et le relit", async () => {
    mocks.fetchPrivacyRequests.mockRejectedValueOnce(new Error("Suivi indisponible"));
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.className).toContain("text-danger");
    expect(screen.queryByText("Aucune demande enregistrée.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    expect(await screen.findByText("Aucune demande enregistrée.")).toBeTruthy();
  });

  it("s'ouvre sur l'accès, ou sur la nature que l'adresse demande", () => {
    const chosen = () =>
      (screen.getByRole("combobox", { name: "Nature de la demande" }) as HTMLSelectElement).value;
    renderPage();
    expect(chosen()).toBe("access");
    cleanup();
    address.search = new URL(ACCOUNT_REMOVAL_REQUEST_HREF, "https://example.test").search;
    renderPage();
    expect(chosen()).toBe("erasure");
    cleanup();
    address.search = "?demande=inconnue";
    renderPage();
    expect(chosen()).toBe("access");
    address.search = "";
  });
});

describe("/mes-droits : issue d'une demande", () => {
  it.each([
    ["erasure_executed", "L’effacement a été effectué."],
    ["information_agent_professional_erasure_executed", "L’effacement a été effectué."],
    ["erasure_not_applicable", "Demande close : il n’y avait rien à effacer."],
    ["erasure_refused", "L’effacement a été refusé."],
    ["withdrawal_executed", "Votre rétractation a été traitée."],
    ["withdrawal_executed_manually", "Votre rétractation a été traitée."],
    ["access_copy_delivered", "La copie de vos données vous a été transmise."],
  ])("traduit le code %s en phrase", async (resolutionCode, text) => {
    mocks.fetchPrivacyRequests.mockResolvedValue({
      requests: [request({ status: "completed", resolutionCode })],
    });
    renderPage();
    expect(await screen.findByText(text)).toBeTruthy();
    expect(document.body.textContent).not.toContain(resolutionCode);
  });

  it.each(["objection_refused", "vu avec le client", "constructor"])(
    "n'affiche rien pour un code inconnu (%s)",
    async (resolutionCode) => {
      mocks.fetchPrivacyRequests.mockResolvedValue({
        requests: [request({ status: "completed", resolutionCode })],
      });
      renderPage();
      expect(await screen.findByText("Traitée")).toBeTruthy();
      expect(document.body.textContent).not.toContain(resolutionCode);
      expect(document.body.textContent).not.toContain("Résolution");
    },
  );
});

describe("/mes-droits : la rétractation passe par « Renoncer au contrat »", () => {
  it("décrit la page sans rétractation et renvoie vers la page dédiée en tête", () => {
    renderPage();
    expect(document.body.textContent).toContain(
      "Déposez une demande sur vos données personnelles. Une réponse ou une information sur la suite vous est donnée dans un délai maximal d’un mois ; aucune pièce d’identité n’est demandée sauf doute raisonnable.",
    );
    const notice = screen.getByTestId("rights-withdrawal");
    expect(notice.textContent).toBe(
      "Vous voulez vous rétracter d’un abonnement ou d’un achat ? Renoncer au contrat ici",
    );
    expect(screen.getByRole("link", { name: "Renoncer au contrat ici" }).getAttribute("href")).toBe(
      "/renoncer-au-contrat",
    );
    // L'encart précède le formulaire.
    expect(
      notice.compareDocumentPosition(screen.getByRole("heading", { name: "Nouvelle demande" })) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("ne propose plus la rétractation dans « Nature de la demande »", () => {
    renderPage();
    const options = screen
      .getAllByRole("option")
      .map((option) => [option.getAttribute("value"), option.textContent]);
    expect(options).toHaveLength(7);
    expect(options.flat().join(" ")).not.toMatch(/rétractation d’|contract_withdrawal|commande/i);
    expect(screen.queryByRole("combobox", { name: "Commande concernée" })).toBeNull();
  });

  it("suit une rétractation envoyée : son libellé, « Envoyée le » avec l'heure de Paris", async () => {
    mocks.fetchPrivacyRequests.mockResolvedValue({
      requests: [
        request({
          id: "w",
          requestType: "contract_withdrawal",
          submittedAt: "2026-12-21T13:32:00.000Z",
          dueAt: "2027-01-04T13:32:00.000Z",
        }),
        request({ id: "a" }),
      ],
    });
    renderPage();

    const withdrawal = (
      await screen.findByRole("heading", { name: "Rétractation d’un contrat" })
    ).closest("article")!;
    expect(withdrawal.textContent).toContain(
      "Envoyée le 21 décembre 2026 à 14 h 32 (heure de Paris)",
    );
    expect(withdrawal.textContent).toContain("Échéance de réponse : 4 janvier 2027");
    expect(document.body.textContent).toContain("Déposée le 1er novembre 2026");
  });
});

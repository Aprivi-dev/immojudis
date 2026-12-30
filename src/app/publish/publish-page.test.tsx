// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({
    user: { id: "pro-1", email: "pro@example.test" },
    profile: null,
    loading: false,
  }),
}));
vi.mock("@/lib/account", () => ({
  isProfessionalAccount: () => true,
}));
vi.mock("@/lib/publication-requests-client", () => ({
  submitPublicationRequestClient: vi.fn(),
}));
vi.mock("@/lib/toast", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { submitPublicationRequestClient } from "@/lib/publication-requests-client";
import { PublishPage } from "./publish-page";

afterEach(cleanup);

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <PublishPage />
    </QueryClientProvider>,
  );
}

describe("page de publication professionnelle", () => {
  it("décrit exactement la mise en avant éditoriale: aucun effet sur l'ordre des résultats", () => {
    renderPage();
    const checkbox = screen.getByRole("checkbox", {
      name: /mise en avant éditoriale \(sélections et contenus Immojudis\)/i,
    });
    const text = checkbox.closest("label")?.textContent ?? "";
    expect(text).toContain("sélections et contenus éditoriaux d'Immojudis");
    expect(text).toContain("aucun effet sur l'ordre des résultats de recherche");
    expect(text).not.toMatch(/pages de recherche/);
    expect(text).toContain(
      "Si une contrepartie est convenue, le contenu concerné est signalé comme publicité.",
    );
  });

  it("ne coche aucune option de promotion d'office", () => {
    renderPage();
    const promotions = screen
      .getAllByRole("checkbox")
      .filter((box) =>
        /^Demander (une mise en avant|une aide au référencement|un relais)/.test(
          box.closest("label")?.textContent ?? "",
        ),
      );
    expect(promotions).toHaveLength(3);
    for (const box of promotions) expect((box as HTMLInputElement).checked).toBe(false);
  });

  it("présente la validation sans vocabulaire interne (repasse n° 36)", () => {
    renderPage();
    const text = document.body.textContent ?? "";
    expect(text).toContain(
      "Votre demande et ses pièces sont enregistrées en attente de validation. L'équipe Immojudis les vérifie, peut les compléter, puis valide la mise en ligne.",
    );
    expect(text).not.toMatch(/panel admin|côté admin|file de validation admin/i);
  });

  it("garde des textes, champs et cases lisibles sur fond clair (repasse n° 6 et 14)", () => {
    renderPage();
    // Les cases des documents sont visibles : leur état ne repose plus sur une teinte.
    const document = screen.getByRole("checkbox", { name: "Cahier des conditions de vente" });
    expect(document.className).not.toContain("sr-only");
    expect(screen.getByRole("button", { name: "Envoyer pour validation" }).className).toContain(
      "bg-brand-navy",
    );
    expect(window.document.body.innerHTML).not.toMatch(
      /text-(?:amber|red|emerald)-(?:50|100)\b|text-\[1[01]px\]|bg-white\/10/,
    );
  });
});

describe("nombre de fichiers", () => {
  it("accorde les pièces choisies", () => {
    renderPage();
    const input = document.querySelector('input[type="file"]')!;
    const file = (name: string) => new File(["x"], name, { type: "application/pdf" });
    fireEvent.change(input, { target: { files: [file("a.pdf"), file("b.pdf"), file("c.pdf")] } });
    expect(screen.getByText("3 fichiers")).toBeTruthy();
    fireEvent.change(input, { target: { files: [file("a.pdf")] } });
    expect(screen.getByText("1 fichier")).toBeTruthy();
  });
});

describe("demande incomplète", () => {
  it("dit sous chaque champ ce qui manque, mène au premier, puis envoie et ouvre l'espace pro", async () => {
    vi.mocked(submitPublicationRequestClient)
      .mockReset()
      .mockResolvedValue({} as never);
    renderPage();
    const send = () =>
      fireEvent.click(screen.getByRole("button", { name: "Envoyer pour validation" }));
    expect(screen.queryByRole("alert")).toBeNull();
    send();
    expect(submitPublicationRequestClient).not.toHaveBeenCalled();
    expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toEqual([
      "Donnez un titre à l’annonce.",
      "Indiquez une adresse ou un secteur.",
      "Décrivez le bien.",
      "Cochez au moins un type de document, ou joignez une pièce.",
    ]);
    const title = screen.getByLabelText(/^Titre de l'annonce/);
    expect(document.activeElement).toBe(title);
    expect(title.getAttribute("aria-describedby")).toBe(screen.getAllByRole("alert")[0].id);

    fireEvent.change(title, { target: { value: "Maison" } });
    fireEvent.change(screen.getByLabelText(/^Adresse ou secteur/), { target: { value: "Nantes" } });
    fireEvent.change(screen.getByLabelText(/^Description détaillée/), {
      target: { value: "Maison de ville" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Cahier des conditions de vente" }));
    expect(screen.queryByRole("alert")).toBeNull();
    send();
    await waitFor(() => expect(push).toHaveBeenCalledWith("/espace-pro"));
    // La page suivante se charge : un second envoi créerait une demande en double.
    expect(screen.getByRole<HTMLButtonElement>("button", { name: /^Envoi/ }).disabled).toBe(true);
    expect(submitPublicationRequestClient).toHaveBeenCalledTimes(1);
  });
});

describe("mise à prix refusée", () => {
  it.each([
    ["cent mille", /^Montant illisible/],
    ["99 999 999 999", /^1\s000\s000\s000\s€ au maximum\.$/],
  ])("%s : le dit sous le champ et n'envoie pas la demande", (refused, message) => {
    vi.mocked(submitPublicationRequestClient).mockClear();
    renderPage();
    const type = (label: string | RegExp, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    type(/^Titre de l'annonce/, "Maison");
    type(/^Adresse ou secteur/, "Nantes");
    fireEvent.change(document.querySelector("textarea")!, { target: { value: "Maison de ville" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Cahier des conditions de vente" }));
    type("Mise à prix", refused);
    expect(screen.getByRole("alert").textContent).toMatch(message);
    fireEvent.click(screen.getByRole("button", { name: "Envoyer pour validation" }));
    expect(submitPublicationRequestClient).not.toHaveBeenCalled();
    type("Mise à prix", "120.000");
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Envoyer pour validation" }));
    expect(submitPublicationRequestClient).toHaveBeenCalledTimes(1);
  });
});

describe("date de vente envoyée avec Entrée, sans sortir du champ", () => {
  /** jsdom ne connaît pas la saisie partielle d'une date : `badInput` est posé à la main. */
  function setBadInput(field: HTMLElement, badInput: boolean) {
    Object.defineProperty(field, "validity", { configurable: true, value: { badInput } });
  }

  it("refuse une date incomplète, puis envoie la date corrigée", async () => {
    vi.mocked(submitPublicationRequestClient)
      .mockReset()
      .mockResolvedValue({} as never);
    renderPage();
    const type = (label: string | RegExp, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    type(/^Titre de l'annonce/, "Maison");
    type(/^Adresse ou secteur/, "Nantes");
    type(/^Description détaillée/, "Maison de ville");
    fireEvent.click(screen.getByRole("checkbox", { name: "Cahier des conditions de vente" }));
    const date = screen.getByLabelText("Date de vente");
    const form = date.closest("form")!;

    setBadInput(date, true);
    fireEvent.submit(form);
    expect(submitPublicationRequestClient).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toBe("Date incomplète : jour, mois et année.");
    expect(document.activeElement).toBe(date);

    setBadInput(date, false);
    type("Date de vente", "2027-03-12");
    fireEvent.submit(form);
    await waitFor(() => expect(submitPublicationRequestClient).toHaveBeenCalledTimes(1));
    expect(vi.mocked(submitPublicationRequestClient).mock.calls[0]![0]).toMatchObject({
      hearingDate: "2027-03-12",
    });
  });
});

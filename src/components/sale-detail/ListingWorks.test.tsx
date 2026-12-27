// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render as renderBare, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { formatPrice } from "@/lib/format";
import type { DocumentReadingResponse } from "@/lib/document-reading";
import { ListingWorks } from "./ListingWorks";

const mocks = vi.hoisted(() => ({ fetchDocumentReading: vi.fn() }));
vi.mock("@/lib/client-api", () => ({ fetchDocumentReading: mocks.fetchDocumentReading }));

afterEach(() => {
  cleanup();
  mocks.fetchDocumentReading.mockReset();
});

/** Lecture des pièces fermée : les cas qui n'en parlent pas. */
const NO_READING = {
  saleId: EXAMPLE_SALE.id,
  enabled: false,
  access: "analysis",
  userKey: null,
} as const;

function render(ui: ReactElement) {
  const client = new QueryClient();
  return renderBare(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

describe("ListingWorks", () => {
  it("keeps the status compact and reveals dossier evidence on demand", async () => {
    const { container } = render(
      <ListingWorks reading={NO_READING} sale={EXAMPLE_SALE} estimatedBudget={12_500} />,
    );

    expect(screen.getByRole("heading", { name: "Travaux et état du bien" })).toBeTruthy();
    expect(screen.getByText("État et énergie")).toBeTruthy();
    expect(screen.getByText("Budget travaux retenu")).toBeTruthy();
    expect(screen.getByText("Rafraîchissement à prévoir")).toBeTruthy();
    expect(screen.getByText("DPE D")).toBeTruthy();
    expect(screen.getByText(/aucune interdiction de location/)).toBeTruthy();
    expect(container.textContent).toContain(formatPrice(12_500));

    const details = container.querySelector("details");
    expect(details?.open).toBe(false);
    fireEvent.click(screen.getByText("Voir les constats et les sources"));
    expect(details?.open).toBe(true);
    expect(screen.getByText(/Ventilation de la salle d'eau à contrôler/)).toBeTruthy();
    expect(screen.getByText(/elle reste à confirmer après la visite du bien/)).toBeTruthy();

    const result = await axe(container, { rules: { "color-contrast": { enabled: false } } });
    expect(result.violations.map(({ id, help }) => ({ id, help }))).toEqual([]);
  });

  it("shows the energy class received by e-mail and accepted by a person", () => {
    const energy = "DPE F. Source : avocat poursuivant, message du 13/09/2026.";
    const { rerender } = render(
      <ListingWorks
        reading={NO_READING}
        sale={{ ...EXAMPLE_SALE, source_blocks: null, accepted_reply_facts: { energy } }}
        estimatedBudget={null}
      />,
    );
    expect(screen.getByText(energy)).toBeTruthy();
    expect(screen.queryByText("Classe DPE non identifiée")).toBeNull();

    // La classe de l'annonce reste affichée à côté.
    rerender(
      <ListingWorks
        reading={NO_READING}
        sale={{ ...EXAMPLE_SALE, accepted_reply_facts: { energy } }}
        estimatedBudget={null}
      />,
    );
    expect(screen.getByText(energy)).toBeTruthy();
    expect(screen.getByText("DPE D")).toBeTruthy();
  });

  it("does not invent a budget when the analysis has no estimate", () => {
    render(<ListingWorks reading={NO_READING} sale={EXAMPLE_SALE} estimatedBudget={null} />);

    expect(screen.getByText("Non estimé")).toBeTruthy();
    expect(screen.getByText("Données insuffisantes")).toBeTruthy();
  });

  it("no longer offers the old free editor nor any quote wording", () => {
    const { container } = render(
      <ListingWorks
        reading={NO_READING}
        sale={EXAMPLE_SALE}
        estimatedBudget={12_500}
        surface={68}
        onScenarioSelect={vi.fn()}
        worksBreakdown={[]}
        onWorksBreakdownChange={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByText("Voir les constats et les sources"));

    expect(screen.queryByRole("button", { name: "Détailler le budget" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Utiliser ce budget" })).toBeNull();
    expect(screen.queryByText("Décomposer l’enveloppe")).toBeNull();
    expect(screen.queryByLabelText(/Montant d’un devis/)).toBeNull();
    expect(screen.queryByLabelText("Libellé du poste 1")).toBeNull();
    expect(screen.getByText(/à confirmer lors de la visite/)).toBeTruthy();
    // « Détail de vos travaux » is the only breakdown left.
    expect(screen.getByRole("button", { name: "Détailler les travaux" })).toBeTruthy();
    // The panel's own disclaimer only shows once it is open: nothing else in the tab says it.
    expect(container.textContent).not.toMatch(/devis/i);
  });

  it("picks a scenario, suggested by the published condition", () => {
    const onScenarioSelect = vi.fn();
    const { rerender } = render(
      <ListingWorks
        reading={NO_READING}
        sale={EXAMPLE_SALE}
        estimatedBudget={0}
        surface={68}
        onScenarioSelect={onScenarioSelect}
        maxWorks={20_000}
      />,
    );

    expect(screen.getAllByText("Aucun travaux").length).toBeGreaterThan(1);
    expect(screen.getByText(/Aucun budget retenu : choisissez un scénario/)).toBeTruthy();
    const refresh = screen.getByRole("radio", { name: /Rafraîchissement locatif/ });
    expect(refresh.textContent).toContain("Suggéré");
    expect(screen.getByText(/Suggéré par l’état décrit/)).toBeTruthy();

    fireEvent.click(refresh);
    expect(onScenarioSelect).toHaveBeenLastCalledWith("rafraichissement");

    rerender(
      <ListingWorks
        reading={NO_READING}
        sale={EXAMPLE_SALE}
        estimatedBudget={34_000}
        worksKey="rafraichissement"
        surface={68}
        onScenarioSelect={onScenarioSelect}
        maxWorks={20_000}
      />,
    );
    expect(
      screen.getByRole("radio", { name: /Rafraîchissement locatif/ }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(screen.getAllByText("Rafraîchissement locatif").length).toBeGreaterThan(1);
    expect(screen.getByText(/dépasse l’enveloppe travaux maximale/)).toBeTruthy();
  });

  it("ne coche aucun scénario pour un montant saisi égal à l'un d'eux", () => {
    render(
      <ListingWorks
        reading={NO_READING}
        sale={EXAMPLE_SALE}
        estimatedBudget={34_000}
        worksKey="devis"
        surface={68}
        onScenarioSelect={vi.fn()}
      />,
    );
    for (const radio of screen.getAllByRole("radio"))
      expect(radio.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText("Montant personnalisé")).toBeTruthy();
  });

  describe("sans point travaux relevé dans le dossier", () => {
    const point = (theme: string, title: string, importance = "attention") => ({
      theme,
      importance,
      title,
      explanation: null,
      quote: "extrait",
      page: 4,
      document: { label: "PV de description", url: null, documentType: "pv_descriptif" },
    });
    const reading = (status: string, points: unknown[] = []) =>
      ({ access: "full", status, points, generatedAt: null, partial: false }) as Extract<
        DocumentReadingResponse,
        { access: "full" }
      >;
    const renderWith = (response: DocumentReadingResponse, sale = {}) => {
      mocks.fetchDocumentReading.mockResolvedValue(response);
      return render(
        <ListingWorks
          sale={{ ...EXAMPLE_SALE, risks: [], documents_rich: [], ...sale }}
          reading={{ ...NO_READING, enabled: true, userKey: "u1" }}
          estimatedBudget={null}
        />,
      );
    };

    it("cite le point sur l'état le plus important lu dans les pièces", async () => {
      const { container } = renderWith(
        reading("completed", [
          point("occupation", "Bien occupé", "alerte"),
          point("etat_travaux", "Cuisine ancienne", "info"),
          point("etat_travaux", "Humidité dans le séjour"),
        ]),
      );
      const link = await screen.findByRole("link", { name: "Voir les citations" });
      expect(link.getAttribute("href")).toBe("#pieces");
      expect(link.closest("p")?.textContent).toBe(
        "Relevé dans les pièces : Humidité dans le séjour (PV de description, page 4), et 1 autre point. Voir les citations.",
      );
      expect(screen.getByText("2 constats")).toBeTruthy();
      expect(container.textContent).not.toContain("Aucun constat");
    });

    it("ne dit « aucun point » que si les pièces ont été lues", async () => {
      renderWith(reading("completed", [point("occupation", "Bien occupé")]));
      expect(
        await screen.findByText(
          "Aucun point sur l’état ou les travaux relevé dans les pièces lues.",
        ),
      ).toBeTruthy();
      expect(screen.getByText("Aucun constat")).toBeTruthy();
    });

    it.each([
      ["no_text", {}, "Aucune pièce lue."],
      ["pending", {}, "Aucune pièce lue."],
      [
        "pending",
        { documents_rich: [{ url: "https://example.test/pv.pdf", text_chars: 1_200 }] },
        "Lecture des pièces en préparation.",
      ],
      [
        "failed",
        { documents_rich: [{ url: "https://example.test/pv.pdf", text_chars: 1_200 }] },
        "Les pièces de ce dossier n’ont pas pu être lues automatiquement.",
      ],
      [
        "no_text",
        { documents_rich: [{ url: "https://example.test/pv.pdf", text_chars: 1_200 }] },
        "Les pièces de ce dossier n’ont pas pu être lues automatiquement (documents numérisés).",
      ],
    ])("sans lecture (%s) : le dit, sans « Aucun constat »", async (status, sale, sentence) => {
      renderWith(reading(status), sale);
      expect(await screen.findByText(sentence)).toBeTruthy();
      expect(screen.queryByText("Aucun constat")).toBeNull();
    });

    it("dit le chargement, puis l'échec de la lecture", async () => {
      mocks.fetchDocumentReading.mockRejectedValue(new Error("indisponible"));
      render(
        <ListingWorks
          sale={{ ...EXAMPLE_SALE, risks: [] }}
          reading={{ ...NO_READING, enabled: true }}
          estimatedBudget={null}
        />,
      );
      expect(screen.getByText("Lecture des pièces en cours…")).toBeTruthy();
      expect(
        await screen.findByText("La lecture des pièces n’a pas pu être chargée."),
      ).toBeTruthy();
    });
  });

  describe("Détail de vos travaux", () => {
    it("is absent unless the parent keeps the breakdown", () => {
      render(<ListingWorks reading={NO_READING} sale={EXAMPLE_SALE} estimatedBudget={12_500} />);

      expect(screen.queryByRole("button", { name: "Détailler les travaux" })).toBeNull();
    });

    it("hands the postes to the parent, without applying anything else", () => {
      const onWorksBreakdownChange = vi.fn();
      const onScenarioSelect = vi.fn();
      render(
        <ListingWorks
          reading={NO_READING}
          sale={EXAMPLE_SALE}
          estimatedBudget={12_500}
          surface={68}
          onScenarioSelect={onScenarioSelect}
          worksBreakdown={[
            { id: "a", kind: "toiture", label: "", quantity: "1", unit: "", unitCost: "8000" },
          ]}
          onWorksBreakdownChange={onWorksBreakdownChange}
        />,
      );

      fireEvent.change(screen.getByRole("textbox", { name: /^Coût unitaire, poste 1/ }), {
        target: { value: "9000" },
      });

      expect(onWorksBreakdownChange).toHaveBeenCalledTimes(1);
      const [items] = onWorksBreakdownChange.mock.calls[0];
      expect(items[0]).toMatchObject({ kind: "toiture", unitCost: "9000" });
      // The parent decides what feeds the budget; the scenario picker is left alone.
      expect(onScenarioSelect).not.toHaveBeenCalled();
    });
  });
});

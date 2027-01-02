// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DocumentFinding, FindingState } from "@/lib/document-findings";
import { DocumentReadingHighlights } from "./DocumentReadingSection";

const mocks = vi.hoisted(() => ({ fetchDocumentReading: vi.fn() }));
vi.mock("@/lib/client-api", () => ({ fetchDocumentReading: mocks.fetchDocumentReading }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderHighlights(enabled = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <DocumentReadingHighlights saleId="sale-1" enabled={enabled} />
    </QueryClientProvider>,
  );
}

const point = (title: string, importance: "alerte" | "attention" | "info", page = 1) => ({
  theme: "occupation",
  importance,
  title,
  explanation: null,
  quote: "citation exacte",
  page,
  document: { label: "Cahier des conditions", url: null, documentType: "cahier" },
});

const finding = (title: string, state: FindingState = "present"): DocumentFinding => ({
  subject: "amiante",
  state,
  title,
  note: null,
  proofs: [{ quote: null, label: "Rapport", documentType: "pdf", page: 5, href: null }],
});

describe("DocumentReadingHighlights", () => {
  it("met d'abord ce que les pièces constatent, trois lignes au plus, sans sujet en double", async () => {
    mocks.fetchDocumentReading.mockResolvedValue({
      access: "full",
      status: "completed",
      generatedAt: null,
      partial: false,
      points: [
        { ...point("Amiante cité", "alerte"), judged: true },
        point("Frais à la charge de l’acheteur", "alerte"),
        { ...point("Passage déjà cité", "alerte"), quotedAbove: true },
        point("Visite sur rendez-vous", "info"),
      ],
      findings: [
        finding("Plomb : le document ne conclut pas", "to_check"),
        finding("Termites : rien", "absent"),
        finding("Amiante : signalé par le document"),
        {
          ...finding("Désordres : signalés par l’annonce"),
          proofs: [
            {
              quote: null,
              label: "Annonce de la vente",
              documentType: "annonce_vente",
              page: null,
              href: null,
            },
          ],
        },
      ],
    });
    renderHighlights();
    const aside = await screen.findByRole("complementary", {
      name: "Ce que disent l’annonce et les pièces",
    });
    expect([...aside.querySelectorAll("li")].map((item) => item.textContent)).toEqual([
      "SignaléAmiante : signalé par le documentRapport, page 5",
      "SignaléDésordres : signalés par l’annonceAnnonce de la vente",
      expect.stringContaining("Frais à la charge de l’acheteur"),
    ]);
    expect(screen.getByRole("link", { name: "Voir les 6 points et leurs citations" })).toBeTruthy();
  });

  it("nomme la seule annonce quand aucune pièce n'a été lue", async () => {
    mocks.fetchDocumentReading.mockResolvedValue({
      access: "full",
      status: "pending",
      generatedAt: null,
      partial: false,
      points: [],
      findings: [
        {
          subject: "amiante",
          state: "present",
          title: "Amiante : signalé par l’annonce",
          note: null,
          proofs: [
            {
              quote: "Toiture amiantée.",
              label: "Annonce de la vente",
              documentType: "annonce_vente",
              page: null,
              href: null,
            },
          ],
        },
      ],
    });
    renderHighlights();
    expect(await screen.findByRole("complementary", { name: "Ce que dit l’annonce" })).toBeTruthy();
  });

  it("montre les trois points les plus importants et renvoie aux citations", async () => {
    mocks.fetchDocumentReading.mockResolvedValue({
      access: "full",
      status: "completed",
      generatedAt: null,
      partial: false,
      points: [
        point("Bon à savoir", "info"),
        point("Servitude de passage", "attention", 4),
        point("Bien occupé sans bail", "alerte", 2),
        point("Travaux de toiture", "attention", 7),
      ],
    });
    renderHighlights();
    const aside = await screen.findByRole("complementary", { name: "Ce que disent les pièces" });
    const items = [...aside.querySelectorAll("li")].map((item) => item.textContent);
    expect(items).toHaveLength(3);
    expect(items[0]).toContain("Bien occupé sans bail");
    expect(items[0]).toContain("Cahier des conditions, page 2");
    expect(aside.textContent).not.toContain("Bon à savoir");
    expect(
      screen.getByRole("link", { name: "Voir les 4 points et leurs citations" }),
    ).toHaveProperty("hash", "#pieces");
  });

  it("compte gratuit : le bloc dit seulement qu'il est fermé, sans nombre, comme dans la section", async () => {
    mocks.fetchDocumentReading.mockResolvedValue({
      access: "teaser",
      pointCount: 5,
      alertCount: 2,
      occupationCount: 0,
      themes: ["occupation"],
    });
    renderHighlights();
    const aside = await screen.findByRole("complementary", { name: "Ce que disent les pièces" });
    expect(aside.textContent).toBe("Ce que disent les piècesFermé pour cette vente.");
    expect(aside.textContent).not.toMatch(/\d/);
    expect(aside.querySelectorAll("li")).toHaveLength(0);
  });

  it("n'affiche rien sans point, sans lecture terminée, ou sans compte", async () => {
    mocks.fetchDocumentReading.mockResolvedValue({
      access: "full",
      status: "completed",
      generatedAt: null,
      partial: false,
      points: [],
    });
    const { container } = renderHighlights();
    await vi.waitFor(() => expect(mocks.fetchDocumentReading).toHaveBeenCalled());
    // La réponse est rendue (aucun encart pour une lecture sans point).
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.textContent).toBe("");
    cleanup();
    vi.clearAllMocks();
    renderHighlights(false);
    expect(mocks.fetchDocumentReading).not.toHaveBeenCalled();
  });
});

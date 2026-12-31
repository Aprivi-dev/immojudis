// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DocumentReadingSection } from "./DocumentReadingSection";
import { ClosedForSaleProvider } from "./UnlockCallToAction";

const mocks = vi.hoisted(() => ({ fetchDocumentReading: vi.fn() }));
vi.mock("@/lib/client-api", () => ({ fetchDocumentReading: mocks.fetchDocumentReading }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/** La section affiche d'abord son chargement : on attend la lecture elle-même. */
async function loadedSection() {
  await screen.findByRole("region", { name: "Lecture des pièces du dossier" });
  await waitFor(() =>
    expect(screen.getByRole("region").textContent).not.toContain("Lecture des pièces en cours"),
  );
  return screen.getByRole("region");
}

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <DocumentReadingSection saleId="sale-1" enabled />
    </QueryClientProvider>,
  );
}

describe("DocumentReadingSection", () => {
  it("shows each point with its quote and a link to the cited page", async () => {
    mocks.fetchDocumentReading.mockResolvedValue({
      access: "full",
      status: "completed",
      generatedAt: "2026-10-12T08:00:00Z",
      partial: false,
      points: [
        {
          theme: "occupation",
          importance: "alerte",
          title: "Bien occupé sans bail",
          explanation: "Une procédure d'expulsion sera nécessaire.",
          quote: "occupé par Monsieur X et sa famille",
          page: 2,
          document: {
            label: "PV de description",
            url: "https://example.test/pv.pdf",
            documentType: "pv_huissier",
          },
        },
      ],
    });
    renderSection();
    const section = await loadedSection();
    expect(section.textContent).toContain("1 point relevé dans les pièces");
    expect(section.textContent).toContain("À vérifier en priorité");
    expect(section.textContent).toContain("noms de personnes remplacés par leur rôle");
    expect(section.textContent).toContain("« occupé par Monsieur X et sa famille »");
    expect(
      screen.getByRole("link", { name: "PV de description, page 2" }).getAttribute("href"),
    ).toBe("https://example.test/pv.pdf#page=2");
  });

  it("tells a free account the block is closed, without the count nor the themes", async () => {
    mocks.fetchDocumentReading.mockResolvedValue({
      access: "teaser",
      pointCount: 5,
      alertCount: 2,
      occupationCount: 1,
      themes: ["occupation", "diagnostics"],
    });
    renderSection();
    const section = await loadedSection();
    expect(section.textContent).toBe("Lecture des pièces du dossierFermé pour cette vente.");
    expect(screen.queryByRole("link", { name: /offre Analyse/ })).toBeNull();
  });

  it("names no count, whatever the parts of the reading", async () => {
    mocks.fetchDocumentReading.mockResolvedValue({
      access: "teaser",
      pointCount: 1,
      alertCount: 0,
      occupationCount: 0,
      themes: [],
    });
    renderSection();
    const section = await loadedSection();
    expect(section.textContent).not.toMatch(/\d|point|dont|à vérifier|sur l’occupation/);
  });

  it("says nothing of the points on the occupation before the sale is opened", async () => {
    mocks.fetchDocumentReading.mockResolvedValue({
      access: "teaser",
      pointCount: 3,
      alertCount: 0,
      occupationCount: 2,
      themes: [],
    });
    renderSection();
    expect((await loadedSection()).textContent).not.toMatch(/occupation|\d/);
  });

  it("links the line to the unlock card when the page has it, never to the offer", async () => {
    mocks.fetchDocumentReading.mockResolvedValue({
      access: "teaser",
      pointCount: 2,
      alertCount: 0,
      occupationCount: 2,
      themes: ["occupation"],
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ClosedForSaleProvider value={{ linked: true }}>
          <DocumentReadingSection saleId="sale-1" enabled />
        </ClosedForSaleProvider>
      </QueryClientProvider>,
    );
    const section = await loadedSection();
    expect(section.textContent).toBe(
      "Lecture des pièces du dossierFermé pour cette vente. Voir comment l’ouvrir.",
    );
    expect(screen.getByRole("link", { name: "Voir comment l’ouvrir" }).getAttribute("href")).toBe(
      "#debloquer",
    );
    expect(screen.queryByRole("link", { name: /offre Analyse|Débloquer cette vente/ })).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("reads the full reading again once the sale is unlocked, never serving the cached teaser", async () => {
    mocks.fetchDocumentReading.mockResolvedValueOnce({
      access: "teaser",
      pointCount: 1,
      alertCount: 0,
      occupationCount: 0,
      themes: ["occupation"],
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (access: "discovery" | "unlocked") => (
      <QueryClientProvider client={client}>
        <DocumentReadingSection saleId="sale-1" enabled access={access} />
      </QueryClientProvider>
    );
    const { rerender } = render(view("discovery"));
    expect((await loadedSection()).textContent).toContain("Fermé pour cette vente.");
    expect(mocks.fetchDocumentReading).toHaveBeenCalledTimes(1);

    mocks.fetchDocumentReading.mockResolvedValueOnce({
      access: "full",
      status: "completed",
      generatedAt: "2026-10-12T08:00:00Z",
      partial: false,
      points: [
        {
          theme: "occupation",
          importance: "info",
          title: "Bien occupé",
          explanation: null,
          quote: "occupé par un occupant",
          page: 3,
          document: null,
        },
      ],
    });
    rerender(view("unlocked"));

    expect(await screen.findByText("« occupé par un occupant »")).toBeTruthy();
    expect(mocks.fetchDocumentReading).toHaveBeenCalledTimes(2);
  });

  it("announces a reading in preparation", async () => {
    mocks.fetchDocumentReading.mockResolvedValue({
      access: "full",
      status: "pending",
      points: [],
      generatedAt: null,
      partial: false,
    });
    renderSection();
    expect((await loadedSection()).textContent).toContain("en préparation");
  });

  it.each(["pending", "no_text", "failed"] as const)(
    "says nothing of a reading (%s) when the sale has no published document",
    async (status) => {
      mocks.fetchDocumentReading.mockResolvedValue({
        access: "full",
        status,
        points: [],
        generatedAt: null,
        partial: false,
      });
      const { container } = render(
        <QueryClientProvider client={new QueryClient()}>
          <DocumentReadingSection saleId="sale-1" enabled access="unlocked" noPieces />
        </QueryClientProvider>,
      );
      await waitFor(() => expect(mocks.fetchDocumentReading).toHaveBeenCalled());
      expect(container.textContent).toBe("");
    },
  );

  it("reserves the place and says that the reading is under way while it loads", async () => {
    mocks.fetchDocumentReading.mockReturnValue(new Promise(() => {}));
    renderSection();
    const section = screen.getByRole("region", { name: "Lecture des pièces du dossier" });
    expect(section.getAttribute("aria-busy")).toBe("true");
    expect(section.className).toContain("placeholder");
    expect(screen.getByRole("status").textContent).toBe("Lecture des pièces en cours…");
  });

  it("says when the reading could not be loaded and offers to try again", async () => {
    mocks.fetchDocumentReading.mockRejectedValueOnce(new Error("réseau"));
    renderSection();
    expect((await screen.findByRole("alert")).textContent).toBe(
      "La lecture des pièces n’a pas pu être chargée.",
    );
    expect(screen.getByRole("region").className).toContain("placeholder");

    mocks.fetchDocumentReading.mockResolvedValueOnce({
      access: "full",
      status: "completed",
      generatedAt: "2026-10-12T08:00:00Z",
      partial: false,
      points: [],
    });
    fireEvent.click(screen.getByRole("button", { name: "Réessayer" }));
    await waitFor(() =>
      expect(screen.getByRole("region").textContent).toContain("Aucun point particulier relevé"),
    );
    expect(mocks.fetchDocumentReading).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["no_text", "lues automatiquement (documents numérisés). Lisez-les directement :"],
    ["failed", "lues automatiquement. Lisez-les directement :"],
  ])("tells that the documents could not be read (%s) and points to them", async (status, end) => {
    mocks.fetchDocumentReading.mockResolvedValue({
      access: "full",
      status,
      points: [],
      generatedAt: null,
      partial: false,
    });
    renderSection();
    const section = await loadedSection();
    expect(section.textContent).toContain(`Les pièces de ce dossier n’ont pas pu être ${end}`);
    expect(section.textContent).not.toContain("en préparation");
    expect(
      screen.getByRole("link", { name: "Voir les pièces disponibles" }).getAttribute("href"),
    ).toBe("#documents");
  });

  it("shows nothing more than before to a free account without points, and nothing without a session", async () => {
    mocks.fetchDocumentReading.mockResolvedValue({
      access: "teaser",
      pointCount: 0,
      alertCount: 0,
      occupationCount: 0,
      themes: [],
    });
    const { container } = renderSection();
    await waitFor(() => expect(container.textContent).toBe(""));
    cleanup();
    mocks.fetchDocumentReading.mockClear();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const disabled = render(
      <QueryClientProvider client={client}>
        <DocumentReadingSection saleId="sale-1" enabled={false} />
      </QueryClientProvider>,
    );
    expect(disabled.container.textContent).toBe("");
    expect(mocks.fetchDocumentReading).not.toHaveBeenCalled();
  });
});

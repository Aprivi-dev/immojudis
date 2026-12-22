// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps, ReactNode } from "react";
import type { ComparisonViewer } from "@/lib/search/comparison-rows";
import type { SelectedSale } from "@/lib/search/sale-comparison";

const facts = vi.hoisted(() => ({
  details: vi.fn(),
  band: vi.fn(),
  visits: vi.fn(),
  ceiling: vi.fn(),
  pepite: vi.fn(),
}));
vi.mock("@/lib/search/comparison-facts", () => ({
  fetchComparedDetails: facts.details,
  fetchComparedMarketBand: facts.band,
}));
vi.mock("@/lib/search/pepite-filter", () => ({ fetchPepiteSaleIds: () => facts.pepite() }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("./SavedSaleComparisons", () => ({
  SavedSaleComparisons: () => <div>Comparaisons enregistrées (mock)</div>,
}));

vi.mock("@/lib/client-billing", () => ({ fetchAccessPlan: vi.fn(async () => ({ plan: {} })) }));

import { SaleComparisonBar } from "./SaleComparisonBar";
import SaleComparisonDialog from "./SaleComparisonDialog";
import { SaleComparisonTable } from "./SaleComparisonTable";

beforeEach(() => {
  facts.details.mockReset().mockResolvedValue({ hasVisitDates: false, documentCount: 1 });
  facts.band.mockReset().mockResolvedValue("near");
  facts.visits.mockReset().mockResolvedValue([]);
  facts.ceiling.mockReset().mockResolvedValue(null);
  facts.pepite.mockReset().mockResolvedValue(new Set<string>());
});
afterEach(cleanup);

const ACCOUNT: ComparisonViewer = {
  kind: "account",
  readVisits: facts.visits,
  readCeiling: facts.ceiling,
};

function withQueries({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

function compared(id: string, overrides: Partial<SelectedSale> = {}): SelectedSale {
  return {
    id,
    city: "Lyon",
    department: "69",
    propertyType: "apartment",
    venueType: "tribunal",
    saleDate: "2026-11-12T09:00:00.000Z",
    startingPriceEur: 60_000,
    surfaceM2: 40,
    surfaceKind: "habitable",
    occupancy: "libre",
    rooms: 2,
    bedrooms: 1,
    bathrooms: 1,
    pointsToVerify: [],
    ...overrides,
  };
}

function textsOf(label: string): (string | null)[] {
  const row = screen.getByRole("rowheader", { name: label }).closest("tr")!;
  return within(row)
    .getAllByRole("cell")
    .map((cell) => cell.textContent);
}

describe("SaleComparisonTable", () => {
  const renderTable = (props: Partial<ComponentProps<typeof SaleComparisonTable>> = {}) =>
    render(
      <SaleComparisonTable
        items={[compared("a"), compared("b", { startingPriceEur: 90_000 })]}
        returnTo="/sales"
        viewer={{ kind: "visitor" }}
        {...props}
      />,
    );

  it("est un tableau dont chaque colonne, ligne et groupe a son en-tête", () => {
    renderTable({ onRemove: vi.fn() });
    const table = screen.getByRole("table", { name: "Comparaison des 2 biens sélectionnés" });
    expect(within(table).getAllByRole("columnheader")).toHaveLength(3);
    expect(screen.getByRole("columnheader", { name: /^1\. Appartement à Lyon/ })).toBeTruthy();
    const groups = [...table.querySelectorAll('th[scope="rowgroup"]')];
    expect(groups.map((group) => group.textContent)).toEqual([
      "Prix",
      "Calendrier",
      "À vérifier",
      "Caractéristiques",
    ]);
    // Chaque titre de groupe est l'en-tête du corps de tableau qui porte ses lignes.
    for (const group of groups) expect(group.closest("tbody")!.querySelector("th")).toBe(group);
    expect(
      screen.getByRole("button", { name: "Retirer le bien 1 de la comparaison" }),
    ).toBeTruthy();
  });

  it("déplie les caractéristiques à la demande", () => {
    renderTable();
    expect(screen.queryByRole("rowheader", { name: "Chambres" })).toBeNull();
    const toggle = screen.getByRole("button", { name: "Caractéristiques" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(textsOf("Chambres")).toEqual(["1", "1"]);
  });

  it("ne garde que les différences et dit combien de lignes sont masquées", async () => {
    renderTable();
    await waitFor(() => expect(textsOf("Documents publiés")).toEqual(["1 document", "1 document"]));
    const box = screen.getByRole("checkbox", { name: "Seulement les différences" });
    expect((box as HTMLInputElement).checked).toBe(false);
    fireEvent.click(box);
    expect(screen.getAllByRole("rowheader").map((header) => header.textContent)).toEqual(
      expect.arrayContaining(["Mise à prix", "Mise à prix / m²"]),
    );
    // Masquées au visiteur : on ne sait pas si elles diffèrent.
    for (const label of ["Occupation", "Points à vérifier", "Visite"]) {
      expect(screen.getByRole("rowheader", { name: label })).toBeTruthy();
    }
    expect(screen.queryByRole("rowheader", { name: "Date de vente" })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("9 lignes identiques masquées");
  });

  it("le dit quand tout est identique, et ne propose pas la case pour un seul bien", async () => {
    const { unmount } = renderTable({
      items: [compared("a"), compared("b")],
      viewer: ACCOUNT,
    });
    await waitFor(() => expect(textsOf("Visite")).toEqual(["Non communiquée", "Non communiquée"]));
    await waitFor(() => expect(screen.queryByText("Chargement…")).toBeNull());
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.getByRole("status").textContent).toBe(
      "Aucune différence dans les informations publiées.",
    );
    unmount();
    renderTable({ items: [compared("a")] });
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("ne conclut pas « Aucune différence » tant que la liste des pépites est en attente", async () => {
    let answer = (_ids: Set<string>) => {};
    facts.pepite.mockReturnValue(new Promise<Set<string>>((resolve) => (answer = resolve)));
    renderTable({ items: [compared("a"), compared("b")], viewer: ACCOUNT });
    fireEvent.click(screen.getByRole("checkbox"));
    // Toutes les autres lectures ont répondu : il ne reste aucune ligne.
    await waitFor(() => expect(screen.queryAllByRole("rowheader")).toHaveLength(0));
    expect(screen.getByRole("status").textContent).toBe("Chargement…");
    answer(new Set(["a"]));
    await waitFor(() => expect(textsOf("Pépite")).toEqual(["Pépite", "Pas de repère"]));
    expect(screen.queryByText(/Aucune différence/)).toBeNull();
  });

  it("ne dit jamais « Aucune différence » à un visiteur, même entre un bien libre et un bien occupé", async () => {
    facts.band.mockImplementation(async (id: string) => (id === "a" ? "near" : "occupied"));
    // L'aperçu public ne porte pas l'occupation : les deux ventes y sont pareilles.
    renderTable({
      items: [compared("a", { occupancy: null }), compared("b", { occupancy: null })],
    });
    await waitFor(() => expect(screen.queryByText("Chargement…")).toBeNull());
    fireEvent.click(screen.getByRole("checkbox"));
    expect(screen.queryByText(/Aucune différence/)).toBeNull();
    expect(textsOf("Occupation")).toEqual(["Avec un compte gratuit", "Avec un compte gratuit"]);
    expect(document.body.textContent).not.toMatch(/bien occupé/);
  });

  it("signale une vente retirée, jamais une vente dont la lecture échoue", async () => {
    facts.details.mockImplementation(async (id: string) => {
      if (id === "a") return null;
      throw new Error("503");
    });
    renderTable();
    await waitFor(() =>
      expect(textsOf("Documents publiés")).toEqual(["Non disponible", "Non disponible"]),
    );
    const notice = screen.getByText("Vente passée ou retirée du catalogue");
    expect(notice.closest("th")!.textContent).toContain("1. Appartement");
  });

  it("montre au compte son enchère plafond ; une panne ne touche que sa case", async () => {
    facts.ceiling.mockImplementation(async (id: string) => {
      if (id === "b") throw new Error("503");
      return 75_000;
    });
    renderTable({ viewer: ACCOUNT });
    await waitFor(() => expect(textsOf("Mon enchère plafond")[1]).toBe("Non disponible"));
    expect(textsOf("Mon enchère plafond")[0]).toMatch(
      /^75\s000\s€15\s000\s€ au-dessus de la mise à prix$/,
    );
    await waitFor(() => expect(textsOf("Visite")).toEqual(["Non communiquée", "Non communiquée"]));
  });

  it("ne lit ni plafond ni visites pour un visiteur ou un lien partagé", async () => {
    for (const kind of ["visitor", "shared"] as const) {
      const { unmount } = renderTable({ viewer: { kind } });
      await waitFor(() =>
        expect(textsOf("Documents publiés")).toEqual(["1 document", "1 document"]),
      );
      expect(screen.queryByText(/plafond/)).toBeNull();
      unmount();
    }
    expect(facts.ceiling).not.toHaveBeenCalled();
    expect(facts.visits).not.toHaveBeenCalled();
  });

  it("narrows the columns on mobile so that two properties fit at 360 px", () => {
    const { container } = renderTable();
    const criteria = screen.getByRole("columnheader", { name: "Critères" });
    expect(criteria.className).toContain("w-[80px]");
    expect(criteria.className).toContain("sm:w-[140px]");
    const property = screen.getByRole("columnheader", { name: /^1\./ });
    expect(property.className).toContain("w-[140px]");
    expect(property.className).toContain("sm:w-[180px]");
    // 80 + 2 x 140 = 360 px, au plus : deux biens se voient sans défilement horizontal.
    const table = container.querySelector("table")!;
    expect(table.className).toContain("min-w-[calc(80px+var(--compared-count)*140px)]");
    expect(table.style.getPropertyValue("--compared-count")).toBe("2");
  });
});

describe("SaleComparisonBar", () => {
  const renderBar = (props: Partial<React.ComponentProps<typeof SaleComparisonBar>> = {}) =>
    render(
      <SaleComparisonBar
        items={[compared("a")]}
        returnTo="/sales"
        userId={null}
        onRemove={vi.fn()}
        onClear={vi.fn()}
        onRestore={vi.fn()}
        {...props}
      />,
      { wrapper: withQueries },
    );

  it("mène un compte connecté à « Mes ventes »", () => {
    renderBar({ userId: "user-1" });
    const link = screen.getByRole("link", { name: "Mes ventes", hidden: true });
    expect(link.getAttribute("href")).toBe("/favoris");
  });

  it("sticks under the search header from lg, and is hidden below (the bottom bar pill replaces it)", () => {
    renderBar();
    const bar = screen.getByRole("region", { name: "Sélection à comparer", hidden: true });
    const classes = bar.className.split(/\s+/);
    expect(classes).toContain("lg:top-[var(--sales-header-height)]");
    expect(classes).toContain("lg:sticky");
    expect(classes).not.toContain("sticky");
    expect(classes).toContain("hidden");
    expect(classes).toContain("lg:block");
  });

  it("reports the opening to the page that drives it (the dialog is opened from the bottom bar pill too)", () => {
    const onOpenChange = vi.fn();
    renderBar({ open: false, onOpenChange });
    fireEvent.click(screen.getByRole("button", { name: "Comparer (1)", hidden: true }));
    expect(onOpenChange).toHaveBeenCalledWith(true);
  });

  it("stays mounted while the dialog is open from outside, even when the selection is emptied", () => {
    // The bar is hidden without a selection (`hideWhenEmpty`), except while its dialog is open:
    // the dialog (saved comparisons) must not vanish under the person's hands.
    const { rerender } = renderBar({ items: [], hideWhenEmpty: true, open: false });
    expect(screen.queryByRole("region", { name: "Sélection à comparer", hidden: true })).toBeNull();
    rerender(
      <SaleComparisonBar
        items={[]}
        returnTo="/sales"
        userId="user-1"
        onRemove={vi.fn()}
        onClear={vi.fn()}
        onRestore={vi.fn()}
        hideWhenEmpty
        open
        onOpenChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("region", { name: "Sélection à comparer", hidden: true })).toBeTruthy();
  });

  it("keeps its own state when nothing drives it", () => {
    renderBar();
    fireEvent.click(screen.getByRole("button", { name: "Comparer (1)", hidden: true }));
    // Rien ne casse sans `open` ni `onOpenChange` : la barre reste là.
    expect(screen.getByRole("region", { name: "Sélection à comparer", hidden: true })).toBeTruthy();
  });
});

describe("SaleComparisonDialog", () => {
  function renderDialog(items: SelectedSale[], unlockOffered = false) {
    return render(
      <SaleComparisonDialog
        open
        items={items}
        returnTo="/sales"
        userId="user-1"
        viewer={ACCOUNT}
        unlockOffered={unlockOffered}
        onOpenChange={vi.fn()}
        onRemove={vi.fn()}
        onRestore={vi.fn()}
        onRestoreFocus={vi.fn()}
      />,
    );
  }
  const footerToggle = () =>
    screen.getByRole("button", { name: "Enregistrer, partager et mentions" });

  it("replie son pied à toutes les largeurs, jusqu'à ce qu'on le déplie", () => {
    renderDialog([compared("a"), compared("b")]);
    const toggle = footerToggle();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const footer = document.getElementById(toggle.getAttribute("aria-controls")!)!;
    expect(footer.className).toMatch(/(^|\s)hidden(\s|$)/);
    expect(footer.className).not.toContain("sm:block");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(footer.className).not.toMatch(/(^|\s)hidden(\s|$)/);
  });

  it("stays open when there is nothing to compare, so saved comparisons can be restored", () => {
    renderDialog([]);
    expect(footerToggle().getAttribute("aria-expanded")).toBe("true");
  });

  it("laisse sous le tableau la réserve sur la mise à prix", () => {
    renderDialog([compared("a"), compared("b")]);
    const note = screen.getByText("La mise à prix n’est ni le prix final ni le coût total.");
    expect(note.closest(".hidden")).toBeNull();
  });

  it("dit de quand datent les faits relevés et lesquels sont relus à l'ouverture", () => {
    const { unmount } = renderDialog([compared("a"), compared("b")]);
    expect(screen.getByText(/relevés à la sélection, sans mise à jour/)).toBeTruthy();
    expect(screen.getByText(/^Lus à l’ouverture : repère du marché/)).toBeTruthy();
    unmount();

    const savedAt = "2026-12-01T10:00:00.000Z";
    const restored = renderDialog([compared("a", { savedAt }), compared("b", { savedAt })]);
    expect(
      screen.getByText(/caractéristiques : relevées à l’enregistrement du 1er décembre 2026, sans/),
    ).toBeTruthy();
    restored.unmount();
    renderDialog([compared("a", { savedAt }), compared("b")]);
    expect(screen.getByText(/pour les biens restaurés, à la sélection pour les/)).toBeTruthy();
  });

  it("rappelle une fois le déblocage du compte gratuit quand il reste à utiliser", () => {
    const line = "Gratuit, sans carte bancaire · une vente à débloquer";
    const { unmount } = renderDialog([compared("a"), compared("b")]);
    expect(screen.queryByText(line)).toBeNull();
    unmount();
    renderDialog([compared("a"), compared("b")], true);
    expect(screen.getAllByText(line)).toHaveLength(1);
  });
});

// @vitest-environment jsdom

import * as React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchInvestorProfile } from "@/lib/client-api";
import { EXAMPLE_SALE_RECORDS } from "@/lib/example-sale";
import { buildCeilingHypotheses } from "@/lib/bid-ceiling-defaults";
import { formatPrice } from "@/lib/format";
import { parseNumericInput } from "@/lib/parse-numeric-input";
import { computeAcquisitionCosts, estimateWorksBudget } from "@/lib/profitability";
import { ceilingStorageKey } from "@/components/ceiling/use-ceiling-choices";
import { AnalysisSaleDetailView, FreeSaleDetailView } from "./SimplifiedSaleDetailView";
import type { AuctionSale } from "@/lib/types";
import type { SaleDetailSection } from "./sale-detail/sale-detail-anchors";

const auth = vi.hoisted(() => ({
  user: { id: "account-a" } as { id: string } | null,
  loading: false,
}));

// Rendu de test : aucune section n'approche de l'écran ; le sommaire monte les blocs de la section suivie.
class NeverIntersectingObserver {
  readonly root = null;
  readonly rootMargin = "";
  readonly thresholds = [];
  observe() {}
  unobserve() {}
  disconnect() {}
  takeRecords() {
    return [];
  }
}
vi.stubGlobal("IntersectionObserver", NeverIntersectingObserver);

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => auth,
}));

vi.mock("@/lib/client-api", () => ({
  fetchInvestorProfile: vi.fn(),
  fetchPrecomputedMarketEstimate: vi.fn(),
  fetchSaleAiReviewProjections: vi.fn(),
  fetchSaleFactReliabilities: vi.fn(),
  fetchSaleUrbanismeCadastre: vi.fn(),
}));

vi.mock("@/components/FavoriteButton", () => ({
  FavoriteButton: () => <button type="button">Suivre cette vente</button>,
}));
vi.mock("@/components/MapboxPreviewButton", () => ({
  MapboxPreviewButton: ({ label }: { label: string }) => <button type="button">{label}</button>,
}));
vi.mock("@/components/MapThumbnail", () => ({ MapThumbnail: () => <div>Carte</div> }));
vi.mock("./sale-detail/CadastralNeighborhoodMap", () => ({
  CadastralNeighborhoodMap: () => <div>Plan cadastral</div>,
}));
vi.mock("@/components/SaleVisual", () => ({ SaleVisual: () => <div>Visuel indisponible</div> }));
vi.mock("@/components/BillingActions", () => ({
  BillingActions: () => <button type="button">Découvrir l’offre Analyse</button>,
}));
vi.mock("@/components/DocumentsList", () => ({ DocumentsList: () => <p>Pièces du dossier</p> }));
vi.mock("@/components/LawyerReferralButton", () => ({
  LawyerReferralButton: () => <button type="button">Contacter un avocat</button>,
}));
vi.mock("@/components/ProfessionalPilotLauncher", () => ({
  ProfessionalPilotLauncher: () => <div>Préparation professionnelle</div>,
}));
vi.mock("@/components/SaleProcedurePanel", () => ({
  SaleProcedureBadge: () => <span>Vente judiciaire</span>,
  SaleProcedurePanel: () => <div>Conditions de vente</div>,
}));
vi.mock("@/components/UrbanismeCadastrePanel", () => ({
  UrbanismeCadastrePanel: () => <div>Urbanisme</div>,
}));

vi.mock("@/components/OutcomeForecast", () => ({
  OutcomeForecast: () => <div>Prévision de l’audience</div>,
}));
vi.mock("@/components/PropertyReportActions", () => ({
  PropertyReportActions: () => <button type="button">Export PDF</button>,
}));
vi.mock("@/components/PhotoCarouselDialog", () => ({
  PhotoCarouselDialog: ({ onClose }: { onClose?: () => void }) => (
    <div role="dialog" aria-label="Galerie photos">
      <button type="button" onClick={onClose}>
        Fermer les photos
      </button>
    </div>
  ),
}));

vi.mock("next/dynamic", () => ({
  default: (loader: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
    const LazyComponent = React.lazy(async () => ({ default: await loader() }));
    return function DynamicComponent(props: Record<string, unknown>) {
      return (
        <React.Suspense fallback={<p>Chargement du composant…</p>}>
          <LazyComponent {...props} />
        </React.Suspense>
      );
    };
  },
}));

const sale = EXAMPLE_SALE_RECORDS.bordeaux.sale;
const marketEstimate = EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate;
/** Vente notariale sans régime de frais : aucun plafond, le budget travaux reste affiché. */
const notarySale: AuctionSale = {
  ...sale,
  sale_venue_type: "notary",
  sale_legal_framework: "voluntary_notarial",
  sale_procedure: null,
  source_blocks: { ...sale.source_blocks, sale_procedure: null },
};

function installLocalStorage() {
  const values = new Map<string, string>();
  const storage: Storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
    key: (index) => [...values.keys()][index] ?? null,
    get length() {
      return values.size;
    },
  };
  Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
}

function renderDetail(
  access: "analysis" | "discovery" = "analysis",
  detailSale: AuctionSale = sale,
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const DetailView = access === "analysis" ? AnalysisSaleDetailView : FreeSaleDetailView;
  const view = render(
    <QueryClientProvider client={client}>
      <DetailView sale={detailSale} marketEstimateOverride={marketEstimate} publicDemo />
    </QueryClientProvider>,
  );
  return {
    ...view,
    rerenderDetail: () =>
      view.rerender(
        <QueryClientProvider client={client}>
          <DetailView sale={detailSale} marketEstimateOverride={marketEstimate} publicDemo />
        </QueryClientProvider>,
      ),
  };
}

/** Va à cette section par son ancre, comme un lien de la fiche : son repli s'ouvre et son bloc monte. */
function openSection(section: SaleDetailSection) {
  act(() => {
    window.history.pushState(null, "", `#${section}`);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
}

/** « Ma liste pour la visite », dépliée dans « Démarches ». */
function visitList(): HTMLElement {
  openSection("demarches");
  const list = screen
    .getByRole("heading", { name: "Ma liste pour la visite", hidden: true })
    .closest("details")!;
  list.open = true;
  return list;
}

// Ouvre « Détail de vos travaux » et y saisit un poste.
async function addWorksPoste(poste: { kind: string; quantity: string; unitCost: string }) {
  openSection("works");
  // Le bloc des travaux se charge à la demande quand la section est suivie depuis le sommaire.
  fireEvent.click(
    await screen.findByRole("button", { name: "Détailler les travaux" }, { timeout: 5_000 }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Ajouter un poste" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Type, poste 1" }), {
    target: { value: poste.kind },
  });
  fireEvent.change(screen.getByRole("textbox", { name: /^Quantité, poste 1/ }), {
    target: { value: poste.quantity },
  });
  fireEvent.change(screen.getByRole("textbox", { name: /^Coût unitaire, poste 1/ }), {
    target: { value: poste.unitCost },
  });
}

beforeEach(() => {
  auth.user = { id: "account-a" };
  auth.loading = false;
  installLocalStorage();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
  vi.mocked(fetchInvestorProfile).mockResolvedValue({ profile: null });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

// La fiche sur une seule page rend ses six sections à chaque saisie : la suite complète, en parallèle,
// dépasse parfois les 5 s par défaut sur les scénarios qui saisissent travaux, financement et loyer.
describe("integrated scenario workspace", { timeout: 15_000 }, () => {
  it.each(["notary"] as const)(
    "keeps works drafts editable without advertising an unavailable shared scenario in %s",
    async (mode) => {
      renderDetail("analysis", mode === "notary" ? notarySale : sale);
      await addWorksPoste({ kind: "peinture", quantity: "1", unitCost: "1200" });
      expect(
        screen.getByRole("status", { name: "Total de vos postes" }).textContent?.replace(/\s/g, ""),
      ).toBe("1200€");
      expect(screen.queryByText("Votre scénario")).toBeNull();
    },
  );

  it("keeps the works editor closed on a locked sale, with the single closed line", async () => {
    renderDetail("discovery");
    openSection("works");
    const works = screen.getByRole("region", { name: "Travaux et état du bien" });
    expect(works.textContent).toBe("Travaux et état du bienFermé pour cette vente.");
    expect(screen.queryByRole("button", { name: "Détailler les travaux" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Type, poste 1" })).toBeNull();
    expect(
      within(document.getElementById("works")!).queryByRole("link", {
        name: "Découvrir l’offre Analyse",
      }),
    ).toBeNull();
  });

  it("does not expose the email draft workflow on the Premium listing", () => {
    renderDetail("analysis");

    expect(screen.queryByRole("button", { name: /Préparer une demande/i })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Message prêt à copier" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Copier le message/i })).toBeNull();
  });

  it("propagates the works total of « Détail de vos travaux » to financing and the bid ceiling", async () => {
    renderDetail();
    await addWorksPoste({ kind: "peinture", quantity: "2", unitCost: "1100" });

    const expectedProjectCost = computeAcquisitionCosts({
      price: sale.starting_price_eur!,
      works: 2_200,
      ...buildCeilingHypotheses(sale, null).fees,
    }).totalCost;

    openSection("financing");
    await waitFor(() => {
      const projectPrice = screen.getByLabelText(/Prix du projet/) as HTMLInputElement;
      expect(parseNumericInput(projectPrice.value)).toBeCloseTo(expectedProjectCost, 1);
      expect(projectPrice.disabled).toBe(true);
      expect(screen.getByText("Coût complet retenu")).toBeTruthy();
    });

    openSection("prix");
    await waitFor(() => {
      // « Votre montant » est aussi une pilule des hypothèses : la ligne du tableau des travaux.
      const row = screen
        .getAllByText("Votre montant")
        .map((label) => label.closest("tr"))
        .find((line) => line != null)!;
      expect(row.getAttribute("aria-current")).toBe("true");
      expect(row.textContent?.replace(/\s/g, "")).toContain("2200€");
      expect(screen.getByText("Travaux (votre montant)")).toBeTruthy();
    });
  });

  it("sans plafond, le budget travaux suit la saisie, le scénario et la réouverture de la fiche", async () => {
    const unitCost = () => screen.getByRole("textbox", { name: /^Coût unitaire, poste 1/ });
    const budget = () =>
      screen
        .getByText("Budget travaux retenu")
        .closest("article")!
        .querySelector("[aria-live]")!
        .textContent?.replace(/\s/g, "");
    const reopen = async () => {
      cleanup();
      renderDetail("analysis", notarySale);
      openSection("works");
      await screen.findByRole("button", { name: "Détailler les travaux" }, { timeout: 5_000 });
    };
    renderDetail("analysis", notarySale);
    await addWorksPoste({ kind: "peinture", quantity: "1", unitCost: "8000" });
    expect(budget()).toBe("8000€");

    await reopen();
    expect(budget()).toBe("8000€");
    fireEvent.change(unitCost(), { target: { value: "9000" } });
    expect(budget()).toBe("9000€");

    const confort = () => screen.getByRole("radio", { name: /Rénovation confort/ });
    const amount = estimateWorksBudget(sale.app_surface_m2, "confort");
    fireEvent.click(confort());
    expect(confort().getAttribute("aria-checked")).toBe("true");
    expect(budget()).toBe(`${amount}€`);

    await reopen();
    expect(confort().getAttribute("aria-checked")).toBe("true");
    expect(budget()).toBe(`${amount}€`);
  });

  it("dit quel scénario le détail des travaux remplace, et y revient quand le détail est effacé", async () => {
    const group = () => screen.getByRole("group", { name: "Détail de vos travaux" });
    const confort = () => screen.getByRole("radio", { name: /Rénovation confort/ });
    const unitCost = () => screen.getByRole("textbox", { name: /^Coût unitaire, poste 1/ });
    const sentence = "Ce total remplace votre scénario « Rénovation confort ».";
    renderDetail("analysis", notarySale);
    await addWorksPoste({ kind: "peinture", quantity: "1", unitCost: "8000" });
    // Aucun scénario n'était choisi : rien à dire.
    expect(group().textContent).not.toContain("Ce total remplace");

    fireEvent.click(confort());
    expect(group().textContent).not.toContain("Ce total remplace");
    fireEvent.change(unitCost(), { target: { value: "9000" } });
    expect(confort().getAttribute("aria-checked")).toBe("false");
    expect(group().textContent).toContain(sentence);

    fireEvent.click(screen.getByRole("button", { name: /^Retirer le poste 1/ }));
    expect(confort().getAttribute("aria-checked")).toBe("true");
    expect(group().textContent).not.toContain("Ce total remplace");
  });

  it("n'applique pas le début d'une quantité refusée", async () => {
    renderDetail();
    await addWorksPoste({ kind: "peinture", quantity: "", unitCost: "100" });
    const quantity = screen.getByRole("textbox", { name: /^Quantité, poste 1/ });
    const stored = () =>
      JSON.parse(window.localStorage.getItem(ceilingStorageKey("account-a", sale.id)) ?? "null");
    fireEvent.change(quantity, { target: { value: "1.50" } });
    await waitFor(() => expect(stored().works).toEqual({ key: "devis", amount: 150 }));
    fireEvent.change(quantity, { target: { value: "1.500" } });
    fireEvent.blur(quantity);
    await waitFor(() => expect(stored().works).toEqual({ key: "aucun", amount: 0 }));
    expect(screen.getByRole("alert").textContent).toMatch(/^Quantité illisible/);
  });

  it("garde un total saisi comme un montant, même égal au budget d'un scénario au m²", async () => {
    const amount = estimateWorksBudget(sale.app_surface_m2, "rafraichissement");
    expect(amount).toBeGreaterThan(0);
    renderDetail();
    await addWorksPoste({ kind: "peinture", quantity: "1", unitCost: String(amount) });
    const stored = () =>
      JSON.parse(window.localStorage.getItem(ceilingStorageKey("account-a", sale.id)) ?? "null");
    await waitFor(() => expect(stored()?.works).toEqual({ key: "devis", amount }));

    fireEvent.click(
      within(screen.getByRole("radiogroup", { name: "Étendue estimée des travaux" })).getByRole(
        "radio",
        { name: /Rafraîchissement locatif/ },
      ),
    );
    await waitFor(() => expect(stored()?.works).toEqual({ key: "rafraichissement", amount }));
  });

  it("feeds the budget travaux from « Détail de vos travaux », keeps it in the browser and restores it", async () => {
    const view = renderDetail();
    openSection("works");
    fireEvent.click(await screen.findByRole("button", { name: "Détailler les travaux" }));
    fireEvent.click(screen.getByRole("button", { name: "Ajouter un poste" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Type, poste 1" }), {
      target: { value: "toiture" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: /^Quantité, poste 1/ }), {
      target: { value: "2" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: /^Coût unitaire, poste 1/ }), {
      target: { value: "4100" },
    });

    // The total of the postes is the budget travaux of the bid ceiling.
    openSection("prix");
    await waitFor(() => {
      // « Votre montant » est aussi une pilule des hypothèses : la ligne du tableau des travaux.
      const row = screen
        .getAllByText("Votre montant")
        .map((label) => label.closest("tr"))
        .find((line) => line != null)!;
      expect(row.getAttribute("aria-current")).toBe("true");
      expect(row.textContent?.replace(/\s/g, "")).toContain("8200€");
    });

    // Saved with the calculator's other hypotheses: the postes and the budget they produced.
    const stored = JSON.parse(
      window.localStorage.getItem(ceilingStorageKey("account-a", sale.id)) ?? "null",
    );
    expect(stored.works.amount).toBe(8_200);
    expect(stored.worksBreakdown).toHaveLength(1);
    expect(stored.worksBreakdown[0]).toMatchObject({
      kind: "toiture",
      quantity: "2",
      unitCost: "4100",
    });

    // A reload restores the panel, open, with the same postes.
    view.unmount();
    renderDetail();
    openSection("works");
    await waitFor(() =>
      expect(screen.getByRole("group", { name: "Détail de vos travaux" })).toBeTruthy(),
    );
    expect(
      (screen.getByRole("textbox", { name: /^Coût unitaire, poste 1/ }) as HTMLInputElement).value,
    ).toBe("4100");
    expect(
      screen.getByRole("status", { name: "Total de vos postes" }).textContent?.replace(/\s/g, ""),
    ).toBe("8200€");
  });

  it("« Ma liste pour la visite » adds an empty poste to the détail, totals unchanged", async () => {
    const upcoming = { ...sale, status: "upcoming", sale_date: "2099-11-19T09:30:00+01:00" };
    renderDetail("analysis", upcoming);
    await addWorksPoste({ kind: "peinture", quantity: "2", unitCost: "1100" });
    const total = () =>
      screen.getByRole("status", { name: "Total de vos postes" }).textContent?.replace(/\s/g, "");
    const stored = () =>
      JSON.parse(window.localStorage.getItem(ceilingStorageKey("account-a", sale.id)) ?? "null");
    const ceiling = screen.getByRole("region", { name: "Synthèse de la vente" }).textContent;
    expect(total()).toBe("2200€");
    expect(stored().works.amount).toBe(2_200);

    const checklist = visitList();
    fireEvent.click(
      within(checklist).getByRole("button", {
        name: "Ajouter au détail des travaux : Électricité",
      }),
    );

    // The poste is in the open panel, empty: the total, the budget and the ceiling stay put.
    await waitFor(() =>
      expect(
        (screen.getByRole("combobox", { name: /^Type, poste 2/ }) as HTMLSelectElement).value,
      ).toBe("electricite"),
    );
    expect(
      (screen.getByRole("textbox", { name: /^Quantité, poste 2/ }) as HTMLInputElement).value,
    ).toBe("");
    expect(total()).toBe("2200€");
    expect(screen.getByRole("region", { name: "Synthèse de la vente" }).textContent).toBe(ceiling);
    await waitFor(() => expect(stored().worksBreakdown).toHaveLength(2));
    expect(stored().worksBreakdown[1]).toMatchObject({
      kind: "electricite",
      quantity: "",
      unitCost: "",
    });
    expect(stored().works.amount).toBe(2_200);

    // The list reads the détail the view holds: the empty poste is already there.
    fireEvent.click(
      within(checklist).getByRole("button", {
        name: "Ajouter au détail des travaux : Électricité",
      }),
    );
    expect(
      within(checklist)
        .getAllByRole("status")
        .map((node) => node.textContent)
        .filter(Boolean),
    ).toEqual(["Le poste « Électricité » est déjà dans le détail des travaux."]);
    expect(stored().worksBreakdown).toHaveLength(2);
  });

  it("keeps a works scenario chosen after the détail when the list adds an empty poste", async () => {
    const upcoming = { ...sale, status: "upcoming", sale_date: "2099-11-19T09:30:00+01:00" };
    renderDetail("analysis", upcoming);
    await addWorksPoste({ kind: "peinture", quantity: "2", unitCost: "1100" });
    const stored = () =>
      JSON.parse(window.localStorage.getItem(ceilingStorageKey("account-a", sale.id)) ?? "null");
    expect(stored().works.amount).toBe(2_200);

    // Another scenario, chosen in « Prix et plafond » after the détail was typed.
    openSection("prix");
    const pills = await waitFor(() =>
      within(screen.getByRole("radiogroup", { name: "Travaux" })).getAllByRole("radio"),
    );
    fireEvent.click(pills[0]);
    await waitFor(() => expect(stored().works.amount).not.toBe(2_200));
    const chosen = stored().works;
    const ceiling = screen.getByRole("region", { name: "Synthèse de la vente" }).textContent;

    fireEvent.click(
      within(visitList()).getByRole("button", {
        name: "Ajouter au détail des travaux : Électricité",
      }),
    );

    await waitFor(() => expect(stored().worksBreakdown).toHaveLength(2));
    expect(stored().works).toEqual(chosen);
    expect(pills[0].getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("region", { name: "Synthèse de la vente" }).textContent).toBe(ceiling);
  });

  it("carries the total to the budget when a cost is typed in a poste added by the list", async () => {
    renderDetail("analysis", {
      ...sale,
      status: "upcoming",
      sale_date: "2099-11-19T09:30:00+01:00",
    });
    const stored = () =>
      JSON.parse(window.localStorage.getItem(ceilingStorageKey("account-a", sale.id)) ?? "null");
    fireEvent.click(
      within(visitList()).getByRole("button", {
        name: "Ajouter au détail des travaux : Électricité",
      }),
    );
    await waitFor(() => expect(stored().worksBreakdown).toHaveLength(1));

    openSection("works");
    await screen.findByRole("button", { name: "Détailler les travaux" }, { timeout: 5_000 });
    // Mounted after the add: the panel opens on its poste.
    expect(
      (screen.getByRole("combobox", { name: /^Type, poste 1/ }) as HTMLSelectElement).value,
    ).toBe("electricite");
    fireEvent.change(screen.getByRole("textbox", { name: /^Quantité, poste 1/ }), {
      target: { value: "1" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: /^Coût unitaire, poste 1/ }), {
      target: { value: "3500" },
    });

    expect(
      screen.getByRole("status", { name: "Total de vos postes" }).textContent?.replace(/\s/g, ""),
    ).toBe("3500€");
    await waitFor(() => expect(stored().works.amount).toBe(3_500));
  });

  it("opens the folded panel on « Ouvrir le détail des travaux », with the poste the list added", async () => {
    renderDetail("analysis", {
      ...sale,
      status: "upcoming",
      sale_date: "2099-11-19T09:30:00+01:00",
    });
    await addWorksPoste({ kind: "peinture", quantity: "2", unitCost: "1100" });
    const toggle = screen.getByRole("button", { name: "Détailler les travaux" });
    // Folded by the user while it holds a poste: still mounted, closed.
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("group", { name: "Détail de vos travaux" })).toBeNull();

    const checklist = visitList();
    fireEvent.click(
      within(checklist).getByRole("button", { name: "Ajouter au détail des travaux : Sols" }),
    );
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(within(checklist).getByRole("link", { name: "Ouvrir le détail des travaux" }));

    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("group", { name: "Détail de vos travaux" })).toBeTruthy();
    expect(
      (screen.getByRole("combobox", { name: /^Type, poste 2/ }) as HTMLSelectElement).value,
    ).toBe("sols");
  });

  it("does not offer « Détailler les travaux » without the Analyse offer", async () => {
    renderDetail("discovery");
    openSection("works");

    expect(screen.queryByRole("button", { name: "Détailler les travaux" })).toBeNull();
  });

  it("restores works, financing and rental drafts after switching announcement tabs", async () => {
    renderDetail();
    await addWorksPoste({ kind: "peinture", quantity: "1", unitCost: "900" });

    openSection("financing");
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Simulateur de financement" })).toBeTruthy(),
    );
    fireEvent.change(screen.getByLabelText(/Apport personnel/), {
      target: { value: "60000" },
    });
    fireEvent.change(screen.getByLabelText(/Loyer mensuel hors charges/), {
      target: { value: "1200" },
    });
    fireEvent.change(screen.getByLabelText(/Vacance locative/), {
      target: { value: "5" },
    });

    openSection("bien");
    openSection("works");
    await waitFor(() => {
      expect(
        (screen.getByRole("combobox", { name: /^Type, poste 1/ }) as HTMLSelectElement).value,
      ).toBe("peinture");
      expect(
        (screen.getByRole("textbox", { name: /^Coût unitaire, poste 1/ }) as HTMLInputElement)
          .value,
      ).toBe("900");
    });

    openSection("financing");
    await waitFor(() => {
      expect((screen.getByLabelText(/Apport personnel/) as HTMLInputElement).value).toBe("60000");
      expect((screen.getByLabelText(/Loyer mensuel hors charges/) as HTMLInputElement).value).toBe(
        "1200",
      );
      expect((screen.getByLabelText(/Vacance locative/) as HTMLInputElement).value).toBe("5");
    });
  });

  it("resets every scenario draft when the authenticated account changes", async () => {
    const view = renderDetail();
    await addWorksPoste({ kind: "peinture", quantity: "1", unitCost: "4321" });

    openSection("financing");
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Simulateur de financement" })).toBeTruthy(),
    );
    fireEvent.change(screen.getByLabelText(/Apport personnel/), {
      target: { value: "60000" },
    });
    fireEvent.change(screen.getByLabelText(/Loyer mensuel hors charges/), {
      target: { value: "1200" },
    });
    fireEvent.change(screen.getByLabelText(/Vacance locative/), {
      target: { value: "5" },
    });

    auth.user = { id: "account-b" };
    view.rerenderDetail();
    // Nouveau compte : la fiche est remontée ; on revient à la section du financement.
    openSection("financing");

    await waitFor(() => {
      expect((screen.getByLabelText(/Apport personnel/) as HTMLInputElement).value).not.toBe(
        "60000",
      );
      expect((screen.getByLabelText(/Loyer mensuel hors charges/) as HTMLInputElement).value).toBe(
        "",
      );
      expect((screen.getByLabelText(/Vacance locative/) as HTMLInputElement).value).toBe("");
    });

    openSection("works");
    await waitFor(() => expect(screen.queryByDisplayValue("4321")).toBeNull());
  });

  it("dit sur quel projet porte la mensualité, avec les montants du simulateur", async () => {
    renderDetail();
    openSection("financing");
    const downPayment = await screen.findByLabelText(/Apport personnel/);
    const row = () =>
      within(screen.getByRole("region", { name: "Synthèse de la vente" }))
        .getByText("Mensualité estimée")
        .closest("div")!
        .textContent!.replace(/\s/g, " ");
    const { totalCost } = computeAcquisitionCosts({
      price: sale.starting_price_eur!,
      works: 0,
      ...buildCeilingHypotheses(sale, null).fees,
    });
    const euros = (value: number) => formatPrice(Math.round(value)).replace(/\s/g, " ");
    fireEvent.change(downPayment, { target: { value: "60000" } });
    await waitFor(() =>
      expect(row()).toContain(
        `Pour un projet de ${euros(totalCost)} à la mise à prix, dont ${euros(60_000)} d’apport.`,
      ),
    );
    fireEvent.change(screen.getByLabelText(/Frais de dossier bancaires/), {
      target: { value: "1000" },
    });
    fireEvent.change(downPayment, { target: { value: "0" } });
    await waitFor(() =>
      expect(row()).toMatch(
        new RegExp(`Pour un projet de ${euros(totalCost + 1_000)} à la mise à prix\\.$`),
      ),
    );
  });

  it("ne propose de revenir aux hypothèses que si l'une d'elles, hors travaux, a changé", async () => {
    vi.mocked(fetchInvestorProfile).mockResolvedValue({
      profile: {
        downPaymentEur: null,
        targetMarginPct: null,
        worksPerM2Eur: null,
        strategy: "louer",
        excludedPoints: [],
      },
    });
    renderDetail();
    openSection("prix");
    const radio = (group: string, name: RegExp) =>
      within(screen.getByRole("radiogroup", { name: group })).getByRole("radio", { name });
    const back = () => screen.queryByRole("button", { name: "Revenir aux hypothèses Immojudis" });
    const checked = (element: HTMLElement) => element.getAttribute("aria-checked");
    await waitFor(() => expect(checked(radio("Votre projet", /Louer/))).toBe("true"));
    expect(back()).toBeNull();

    fireEvent.click(radio("Travaux", /Rénovation confort/));
    expect(back()).toBeNull();
    fireEvent.click(radio("Niveau de prudence", /Prudent/));
    expect(back()).not.toBeNull();
    // Le niveau de départ, choisi à la main : plus rien à annuler.
    fireEvent.click(radio("Niveau de prudence", /Équilibré/));
    expect(back()).toBeNull();

    fireEvent.click(radio("Votre projet", /Habiter/));
    fireEvent.click(back()!);
    expect(back()).toBeNull();
    expect(checked(radio("Votre projet", /Louer/))).toBe("true");
    expect(checked(radio("Travaux", /Rénovation confort/))).toBe("true");
  });

  describe("profil d'investisseur du compte", () => {
    const profile = {
      downPaymentEur: 45_000,
      targetMarginPct: null,
      worksPerM2Eur: null,
      strategy: null,
      excludedPoints: [],
    };

    it("préremplit l'apport du simulateur même si le profil arrive après l'ouverture de l'onglet", async () => {
      let resolveProfile!: (value: { profile: typeof profile }) => void;
      vi.mocked(fetchInvestorProfile).mockReturnValue(
        new Promise((resolve) => {
          resolveProfile = resolve;
        }),
      );
      // Module déjà chargé : sans la correction, le simulateur se monterait avant le profil.
      await import("@/components/sale-detail/FinancingSimulator");
      renderDetail();

      openSection("financing");
      await new Promise((resolve) => setTimeout(resolve, 800));
      // Le profil n'est pas encore là : le simulateur n'est pas monté (il ne lit son brouillon
      // de départ qu'au montage).
      expect(screen.queryByLabelText(/Apport personnel/)).toBeNull();

      resolveProfile({ profile });
      await waitFor(() =>
        expect((screen.getByLabelText(/Apport personnel/) as HTMLInputElement).value).toBe("45000"),
      );
    });

    const worksProfile = { ...profile, downPaymentEur: null, worksPerM2Eur: 1_000 };
    const studio: AuctionSale = {
      ...sale,
      title: "Studio à Bordeaux",
      property_type: "apartment",
      rooms_count: 1,
      app_surface_m2: null,
      habitable_surface_m2: null,
      carrez_surface_m2: null,
    };

    it("chiffre les travaux au m² du profil sur la surface publiée de la vente", async () => {
      vi.mocked(fetchInvestorProfile).mockResolvedValue({ profile: worksProfile });
      renderDetail("analysis", { ...studio, app_surface_m2: 30 });
      openSection("prix");
      await waitFor(() => {
        const row = screen.getByText("Travaux (votre montant)").parentElement!.parentElement!;
        expect(row.textContent?.replace(/\s/g, "")).toContain("30000€");
      });
    });

    it("ne chiffre jamais les travaux du profil sur la surface estimée d'un studio sans surface publiée", async () => {
      vi.mocked(fetchInvestorProfile).mockResolvedValue({ profile: worksProfile });
      renderDetail("analysis", studio);
      openSection("prix");
      await waitFor(() => expect(fetchInvestorProfile).toHaveBeenCalled());
      await waitFor(() => expect(screen.getByText("Aucun budget travaux retenu.")).toBeTruthy());
      // Laisse au profil le temps d'être appliqué : aucun montant de travaux ne doit apparaître.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(screen.queryByText("Travaux (votre montant)")).toBeNull();
      expect(screen.getByText("Aucun budget travaux retenu.")).toBeTruthy();
    });
  });
});

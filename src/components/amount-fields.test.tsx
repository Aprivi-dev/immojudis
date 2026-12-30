// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CeilingHypothesesPanel } from "@/components/ceiling/CeilingHypothesesPanel";
import { CeilingPlanner } from "@/components/ceiling/CeilingPlanner";
import { FeesSimulator } from "@/components/fees-simulator/FeesSimulator";
import { ProfessionalPilotWorkspace } from "@/components/ProfessionalPilotWorkspace";
import { OutcomeForecast } from "@/components/OutcomeForecast";
import { FinancingSimulator } from "@/components/sale-detail/FinancingSimulator";
import { ListingBudget } from "@/components/sale-detail/ListingBudget";
import { ListingRental } from "@/components/sale-detail/ListingRental";
import { ReleaseCalendarSection } from "@/components/sale-detail/ReleaseCalendarSection";
import { WorksBreakdownPanel } from "@/components/sale-detail/WorksBreakdownPanel";
import { SavedAlerts } from "@/components/SavedAlerts";
import { MobileFilterDrawer } from "@/components/search/AdvancedFiltersPanel";
import { PriceFilter } from "@/components/search/SearchHeader";
import { draftToSearch, emptySearchDraft } from "@/components/search/search-page-state";
import type { OutcomeGraphForecastQuery } from "@/hooks/use-outcome-graph-forecast";
import { buildCeilingHypotheses, type CeilingUserChoices } from "@/lib/bid-ceiling-defaults";
import { computeCeilingPlan } from "@/lib/bid-ceiling-engine";
import {
  NOTARY_AUCTION_FEE_REGIME,
  NOTARY_ONLINE_FEE_REGIME,
  type FeeRegime,
} from "@/lib/fee-regime";
import type { MarketEstimate } from "@/lib/market.server";
import { emptyPilotDraft, type PilotDefinition } from "@/lib/professional-pilots";
import type { AuctionSale } from "@/lib/types";

const alerts = vi.hoisted(() => ({ update: vi.fn(async () => undefined) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/sales" }));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: "compte" }, profile: null, loading: false }),
}));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { auth: {} } }));
vi.mock("@/lib/product-events", () => ({ trackProductEvent: vi.fn() }));
vi.mock("@/lib/client-billing", () => ({ fetchAccessPlan: async () => ({ plan: {} }) }));
vi.mock("@/lib/client-api", () => ({
  fetchWatchedZones: async () => ({ zones: [] }),
  evaluateAlertMatches: vi.fn(),
}));
vi.mock("@/lib/alert-queries", () => ({
  getAlerts: async () => [
    { id: "a", name: "Alerte", is_active: true, alert_frequency: "weekly", dpe_classes: [] },
  ],
  updateAlert: alerts.update,
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const sale = {
  id: "vente",
  department: "34",
  property_type: "apartment",
  occupancy_status: "vacant",
  starting_price_eur: 30_000,
  app_surface_m2: 80,
  app_surface_kind: "habitable",
} as unknown as AuctionSale;
const estimate = {
  actionable: true,
  estimatedValueEur: 160_000,
  medianPricePerM2: 2_000,
  p75PricePerM2: 2_200,
  qualityLabel: "forte",
  sampleSize: 20,
} as unknown as MarketEstimate;

function Panel({ initial, regime }: { initial: CeilingUserChoices; regime?: FeeRegime }) {
  const [choices, setChoices] = useState(initial);
  return (
    <>
      <CeilingHypothesesPanel
        hypotheses={buildCeilingHypotheses(sale, estimate, choices, regime ?? null)}
        choices={choices}
        onChoicesChange={(change) => setChoices((current) => change(current))}
      />
      <output>{JSON.stringify(choices)}</output>
    </>
  );
}

function Planner() {
  const hypotheses = buildCeilingHypotheses(sale, estimate, {});
  return (
    <CeilingPlanner
      hypotheses={hypotheses}
      plan={computeCeilingPlan(hypotheses)}
      choices={{}}
      customised={false}
      onChoicesChange={() => undefined}
      onReset={() => undefined}
    />
  );
}

function Search({ drawer = false }: { drawer?: boolean }) {
  const [draft, setDraft] = useState(emptySearchDraft);
  return (
    <>
      {drawer ? (
        <MobileFilterDrawer
          draft={draft}
          setDraft={setDraft}
          activeFiltersCount={0}
          onClose={() => undefined}
          onReset={() => undefined}
        />
      ) : (
        <PriceFilter draft={draft} setDraft={setDraft} />
      )}
      <output>{JSON.stringify(draftToSearch(draft, {}))}</output>
    </>
  );
}

function Works() {
  const [items, setItems] = useState([
    { id: "a", kind: "toiture" as const, label: "", quantity: "2", unit: "", unitCost: "1" },
  ]);
  return <WorksBreakdownPanel items={items} onChange={(next) => setItems(next as typeof items)} />;
}

const quantiles = { p10Cents: 12_600_000, p50Cents: 15_100_000, p90Cents: 18_800_000 };
const forecastQuery = {
  data: {
    forecast: {
      status: "ready",
      generatedAt: "2026-07-29T12:00:00.000Z",
      cohort: null,
      flow: {},
      initialPrice: quantiles,
      finalPrice: quantiles,
      confidence: { label: "moyen" },
      explanationFactors: [],
      limitations: [],
    },
  },
} as unknown as OutcomeGraphForecastQuery;

const fees = (mode?: RegExp) => () => {
  render(<FeesSimulator />);
  if (mode) fireEvent.click(screen.getByRole("radio", { name: mode }));
};
const show = (element: ReactElement) => () => {
  render(element);
};
const panel = (initial: CeilingUserChoices, regime?: FeeRegime) =>
  show(<Panel initial={initial} regime={regime} />);
const budget = show(<ListingBudget sale={sale} />);
const financing = show(<FinancingSimulator sale={sale} />);
const rental = show(
  <ListingRental
    saleId="vente"
    acquisitionCost={500_000}
    initialDraft={{
      monthlyRent: "900",
      vacancyRatePct: "5",
      annualNonRecoverableCharges: "1",
      annualPropertyTax: "1",
      annualLandlordInsurance: "1",
    }}
  />,
);
const release = show(
  <ReleaseCalendarSection
    occupancyStatus="occupied"
    saleDate="2027-03-04"
    seizure
    access="analysis"
  />,
);

const pilotDefinition: PilotDefinition = {
  kind: "notary",
  title: "Dossier",
  description: "",
  priceLabel: "Offre envisagée",
  packetLabel: "Fiche",
  counterpartyLabel: "Étude",
  counterparty: null,
  facts: [],
  milestones: [],
  checks: [],
};
/** Un dossier de travail déjà rempli : chaque montant compte alors dans les totaux affichés. */
const pilot = () => {
  window.localStorage.setItem(
    "immojudis:professional-pilot:v1:compte:vente",
    JSON.stringify({
      ...emptyPilotDraft("notary"),
      priceEur: 900_000,
      acquisitionCostsEur: 1_000,
      worksEur: 1_000,
      carryingCostsEur: 1_000,
      exitValueEur: 2_000_000,
      financingEur: 1_000,
      targetProfitEur: 1_000,
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ProfessionalPilotWorkspace sale={sale} saleTitle="" definition={pilotDefinition} />
    </QueryClientProvider>,
  );
};
const PILOT_FIELDS = [
  "Offre envisagée",
  "Frais d'acquisition",
  "Travaux",
  "Portage et autres frais",
  "Valeur de sortie envisagée",
  "Financement mobilisable",
  "Profit cible",
];

/** Chaque champ de montant : son écran, son nom, et un montant sous sa limite (en milliers). */
const FIELDS: Array<
  [screen: string, field: string | RegExp, open: () => void, thousands?: number]
> = [
  ["Simulateur de frais", "Prix d’adjudication", fees()],
  ["Simulateur de frais", "Frais préalables de la procédure", fees()],
  ["Simulateur de frais", "Honoraires de l’avocat enchérisseur", fees()],
  ["Simulateur de frais", "Travaux", fees()],
  ["Simulateur de frais, budget", "Budget total", fees(/Prix maximal pour mon budget/)],
  ["Simulateur de frais, budget", "Mise à prix (facultatif)", fees(/Prix maximal pour mon budget/)],
  ["Simulateur de frais, surenchère", "Prix d’adjudication", fees(/surenchère/i)],
  ["Plafond", /^Montant de l’enchère simulée/, show(<Planner />)],
  ["Plafond", /^Prix au m² du bien/, panel({})],
  ["Plafond", /^Coût de la libération/, panel({ occupation: "occupe" })],
  ["Plafond", /^Frais préalables/, panel({})],
  ["Plafond", /^Honoraires.*avocat/, panel({})],
  ["Plafond", /^Charges de copropriété/, panel({})],
  ["Plafond", /^Taxe foncière/, panel({})],
  ["Plafond, location", /^Loyer/, panel({ project: "louer" })],
  ["Plafond, location", /^Charges récupérables/, panel({ project: "louer" })],
  ["Plafond, notaire", /^Garantie à déposer/, panel({}, NOTARY_AUCTION_FEE_REGIME)],
  ["Plafond, notaire", /^Frais de publicité/, panel({}, NOTARY_ONLINE_FEE_REGIME)],
  ["Simuler mon budget", "Prix d’achat envisagé (€)", budget],
  ["Simuler mon budget", "Ensemble des frais d’acquisition (€)", budget],
  ["Simuler mon budget", "Travaux et autres dépenses (€)", budget],
  [
    "Perspective d’adjudication",
    "Votre plafond",
    show(<OutcomeForecast forecastQuery={forecastQuery} />),
  ],
  ["Financement", /^Prix du projet/, financing],
  ["Financement", /^Frais de dossier/, financing],
  ["Financement", /^Garantie/, financing],
  ["Financement", /^Apport personnel/, financing, 12],
  ["Location", /^Loyer mensuel/, rental],
  ["Location", /^Charges non récupérables/, rental],
  ["Location", /^Taxe foncière/, rental],
  ["Location", /^Assurance propriétaire/, rental],
  ["Libération", /Votre coût mensuel/, release, 34],
  ["Travaux", /^Coût unitaire/, show(<Works />)],
  ...PILOT_FIELDS.map((name): [string, string, () => void] => ["Dossier de travail", name, pilot]),
  ["Recherche", "Prix minimum", show(<Search />)],
  ["Recherche", "Prix maximum", show(<Search />)],
  ["Recherche, filtres", "Minimum (€)", show(<Search drawer />)],
  ["Recherche, filtres", "Maximum (€)", show(<Search drawer />)],
  ["Recherche, filtres", /^Prix\/m² max/, show(<Search drawer />)],
];

/** Ce que l'écran montre une fois `text` tapé dans le champ, puis quitté. */
function outcome(open: () => void, name: string | RegExp, text: string): string {
  cleanup();
  open();
  const field = screen.getByLabelText<HTMLInputElement>(name);
  fireEvent.input(field, { target: { value: text } });
  expect(field.value).toBe(text);
  fireEvent.blur(field);
  return document.body.textContent ?? "";
}

describe.each(FIELDS)("%s, « %s »", (_screen, name, open, thousands = 340) => {
  it("lit pareil toutes les écritures d'un montant, et dit une saisie illisible", () => {
    const expected = outcome(open, name, `${thousands}000`);
    expect(screen.queryByRole("alert")).toBeNull();
    // Le montant compte bien dans ce que l'écran montre.
    expect(outcome(open, name, `${thousands + 1}000`)).not.toBe(expected);
    for (const text of [`${thousands} 000`, `${thousands}.000`, `${thousands} 000 €`]) {
      expect(outcome(open, name, text), text).toBe(expected);
    }
    outcome(open, name, "34o 000");
    expect(screen.getByRole("alert").textContent).not.toBe("");
  });
});

describe.each(FIELDS)("%s, « %s », montant démesuré", (_screen, name, open) => {
  it("le dit sous le champ", () => {
    outcome(open, name, "99 999 999 999");
    // L'apport du financement a sa propre limite : le coût du projet.
    expect(screen.getByRole("alert").textContent).toMatch(
      /€ au maximum\.$|le coût total du projet\.$/,
    );
  });
});

it("alerte enregistrée : lit pareil toutes les écritures, et refuse une saisie illisible", async () => {
  for (const text of ["340000", "340 000", "340.000", "340 000 €", "34o 000"]) {
    alerts.update.mockClear();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <SavedAlerts />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: /Modifier/ }));
    const field = screen.getByLabelText("Mise à prix maximale (€)");
    fireEvent.input(field, { target: { value: text } });
    fireEvent.blur(field);
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer" }));
    if (text === "34o 000") {
      expect(screen.getByRole("alert").textContent).toMatch(/^Montant illisible/);
      expect(alerts.update).not.toHaveBeenCalled();
    } else {
      await vi.waitFor(() => expect(alerts.update).toHaveBeenCalled());
      expect(alerts.update.mock.calls[0], text).toContainEqual(
        expect.objectContaining({ max_price_eur: 340_000 }),
      );
    }
    cleanup();
  }
});

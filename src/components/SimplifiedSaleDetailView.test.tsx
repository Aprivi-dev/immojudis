// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { axe } from "vitest-axe";
import { DEFAULT_OPEN_FEE_REGIMES } from "@/lib/fee-regime-open";
import { buildCeilingSnapshot } from "@/lib/property-report/ceiling-snapshot";
import { computeSaleCeiling } from "@/lib/sale-ceiling";
import {
  exampleCeilingChoices,
  exampleHeadlineFigures,
  getExampleSaleRecords,
} from "@/lib/example-sale";
import { formatPrice } from "@/lib/format";
import { MARKET_GAP_BAND_LABELS } from "@/lib/market-gap-band";
import { PARTIAL_RIGHTS_MENTION } from "@/lib/partial-rights";
import { userMessage } from "@/lib/user-messages";

// Dated relative to today, like /annonce-exemple: the frozen records would turn into a past sale.
const EXAMPLE_SALE_RECORDS = getExampleSaleRecords();
import type { AuctionSale } from "@/lib/types";
import { emptyFavoriteDossier, type FavoriteDossier } from "@/lib/favorite-dossier-shared";
import type { MarketEstimate } from "@/lib/market.server";
import { AI_REVIEW_FIELD_KEYS, type AiReviewProjectionReadModel } from "@/lib/ai-review-guard";
import type { SaleUnlockStatus } from "@/lib/sale-unlocks";
import { rememberSearchTrail } from "@/lib/search/search-trail";
import { FIRST_OPENED_SALE_TEXT } from "@/lib/sale-unlock-visitor-texts";
import { loginPathWithRedirect, saleDetailPath } from "@/lib/navigation";
import {
  AnalysisSaleDetailView,
  FreeSaleDetailView,
  UnlockedSaleDetailView,
} from "./SimplifiedSaleDetailView";
import { PepiteBlock } from "./sale-detail/PepiteBlock";
import {
  hiddenStepOf,
  retargetPendingAnchor,
  type SaleDetailSection,
  stepForSection,
  stepOf,
} from "./sale-detail/sale-detail-anchors";
import { UrbanismeSection } from "./sale-detail/UrbanismeSection";
import {
  pepiteCriteriaPayload,
  pepiteCriteriaViews,
  pepiteDetailPayload,
  pepiteDetailView,
  type PepitePayload,
} from "@/lib/sale-pepite-view";

// Rendu de test : aucune section n'approche de l'écran, seules les ancres montent les blocs lourds.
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

const mocks = vi.hoisted(() => ({
  fetchMarket: vi.fn(),
  fetchAiReviewProjections: vi.fn(),
  fetchFactReliabilities: vi.fn(),
  fetchUrbanism: vi.fn(),
  fetchValuePreview: vi.fn(),
  unlockSale: vi.fn(),
  forecast: vi.fn(),
  pepite: vi.fn(),
  authUser: null as { id: string } | null,
  authLoading: false,
  checkoutOpen: null as boolean | null,
  unitPurchase: null as { label: string; amountCents: number } | null,
  /** The offer could not be read (`useSaleUnlockPurchaseOffer` in error). */
  offerError: false,
  /** Mounted readers of the offer, and the reads they asked for (`enabled`). */
  offerReaders: 0,
  offerReads: [] as boolean[],
  /** « Mon dossier » lu par la fiche ; `null` : la lecture reste en attente. */
  favoriteDossier: null as { dossier: FavoriteDossier } | null,
  saveFavoriteDossier: vi.fn(),
}));

vi.mock("@/hooks/use-sale-unlock-purchase-offer", async () => {
  const { useState } = await import("react");
  return {
    useSaleUnlockPurchaseOffer: (enabled = true) => {
      // One more reader for each component that mounts the hook.
      useState(() => ++mocks.offerReaders);
      mocks.offerReads.push(enabled);
      if (mocks.offerError) return { status: "error" };
      return mocks.checkoutOpen === null
        ? { status: "loading" }
        : {
            status: "ready",
            analysisOpen: mocks.checkoutOpen,
            analysisLabel: "59 € TTC / mois",
            analysisCents: 5900,
            purchase: mocks.unitPurchase,
            firstMonthDeductionCents: 0,
          };
    },
  };
});
vi.mock("@/hooks/use-analysis-checkout-open", () => ({
  useAnalysisCheckoutOpen: () => mocks.checkoutOpen,
}));

// Le repère « Pépite » : la liste publique et la route sont testées à part (use-sale-pepite, route).
vi.mock("@/hooks/use-sale-pepite", () => ({
  useSalePepite: (args: unknown) => mocks.pepite(args),
}));

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: mocks.authUser, loading: mocks.authLoading }),
}));
vi.mock("@/lib/client-api", () => ({
  fetchPrecomputedMarketEstimate: mocks.fetchMarket,
  fetchSaleAiReviewProjections: mocks.fetchAiReviewProjections,
  fetchSaleFactReliabilities: mocks.fetchFactReliabilities,
  fetchSaleUrbanismeCadastre: mocks.fetchUrbanism,
  fetchValuePreview: mocks.fetchValuePreview,
  unlockSaleRequest: mocks.unlockSale,
  // Panneau « Votre analyse » : dossier, suivi des changements et rappels (réponses sans effet ici).
  fetchFavoriteDossier: () =>
    mocks.favoriteDossier ? Promise.resolve(mocks.favoriteDossier) : new Promise(() => undefined),
  saveFavoriteDossier: (args: unknown) => mocks.saveFavoriteDossier(args),
  fetchSaleChangeEvents: () => new Promise(() => undefined),
  fetchNotificationPreferences: () => new Promise(() => undefined),
  updateNotificationPreferences: vi.fn(),
}));
vi.mock("@/components/FavoriteButton", () => ({
  FavoriteButton: () => <button>Suivre cette vente</button>,
}));
vi.mock("@/components/MapboxPreviewButton", () => ({
  MapboxPreviewButton: ({ label }: { label: string }) => <button>{label}</button>,
}));
vi.mock("@/components/MapThumbnail", () => ({ MapThumbnail: () => <div>Carte</div> }));
vi.mock("./sale-detail/CadastralNeighborhoodMap", () => ({
  CadastralNeighborhoodMap: ({ lat, lng }: { lat: number; lng: number }) => (
    <div data-testid="cadastral-map" data-lat={lat} data-lng={lng}>
      Plan cadastral
    </div>
  ),
}));
vi.mock("@/components/SaleVisual", () => ({ SaleVisual: () => <div>Visuel indisponible</div> }));
vi.mock("@/components/BillingActions", () => ({
  BillingActions: () => <button>Découvrir l’offre Analyse</button>,
}));
vi.mock("@/components/DocumentsList", () => ({ DocumentsList: () => <p>Pièces du dossier</p> }));
vi.mock("@/components/LawyerReferralButton", () => ({
  LawyerReferralButton: () => <button>Contacter un avocat</button>,
}));
vi.mock("@/hooks/use-outcome-graph-forecast", () => ({
  useOutcomeGraphForecast: (id: string, enabled: boolean) => mocks.forecast(id, enabled) ?? {},
}));
// Comme Next : `useSearchParams` donne l'adresse de la fiche affichée (son `?from=`).
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("@/components/sale-detail/RentalMarketBlockLazy", async () => ({
  RentalMarketBlockLazy: (await import("@/components/sale-detail/RentalMarketBlock"))
    .RentalMarketBlock,
}));
vi.mock("next/dynamic", () => ({
  default: () =>
    function LazyDetail(props: {
      mapLocation?: Pick<
        AuctionSale,
        "address" | "postal_code" | "city" | "latitude" | "longitude"
      >;
      loadStructuredUrbanism?: boolean;
      officialLandRefresh?: boolean;
      enabled?: boolean;
      payload?: PepitePayload;
      ceiling?: number;
      userKey?: string;
      images?: unknown[];
      onClose?: () => void;
      saleId?: string;
      calculatedCeiling?: number | null;
      sale?: AuctionSale;
      marketEstimateOverride?: unknown;
      forecastQuery?: unknown;
      premium?: boolean;
      showUpcomingListings?: boolean;
      propertyTypeVerified?: boolean;
      onOpenWorkspace?: () => void;
      title?: string;
      saleTitle?: string;
      requireSimulation?: boolean;
      initialInsuranceRate?: number;
      postponedDay?: string | null;
    }) {
      const {
        images,
        onClose,
        saleId,
        calculatedCeiling,
        sale,
        marketEstimateOverride,
        forecastQuery,
        premium,
        showUpcomingListings,
        propertyTypeVerified,
        onOpenWorkspace,
        title,
        saleTitle,
        requireSimulation,
        initialInsuranceRate,
        ceiling,
        userKey,
        payload,
        mapLocation,
        loadStructuredUrbanism,
        officialLandRefresh,
        enabled,
      } = props;
      // Dossier de travail : le titre que l'export reprend.
      if (saleTitle !== undefined) {
        return <section aria-label="Dossier de travail" data-sale-title={saleTitle} />;
      }
      // Onglet Quartier : le vrai bloc urbanisme et cadastre ; les risques de la commune, rien.
      if (mapLocation !== undefined && sale) {
        return (
          <div
            data-testid="urbanism"
            data-structured={String(Boolean(loadStructuredUrbanism))}
            data-land-refresh={String(Boolean(officialLandRefresh))}
          >
            <UrbanismeSection
              sale={sale}
              mapLocation={mapLocation}
              loadStructuredUrbanism={loadStructuredUrbanism}
            />
          </div>
        );
      }
      if (enabled !== undefined) return null;
      // Bloc « Pourquoi cette pépite » (chargé à la demande) : le vrai composant, avec les props de la fiche.
      if (payload !== undefined) {
        return <PepiteBlock {...(props as React.ComponentProps<typeof PepiteBlock>)} />;
      }
      if (forecastQuery) return <section>Prévision de l’audience chargée</section>;
      // n° 92 : « Mon plafond face au tribunal » (reçoit `ceiling`) et « Mes questions pour l'avocat ».
      // (« Enregistrer ce plafond » reçoit aussi `ceiling`, sans `userKey` : rien ici.)
      if (ceiling !== undefined && userKey !== undefined) {
        return <section aria-label="Mon plafond face au tribunal" data-ceiling={String(ceiling)} />;
      }
      if (userKey !== undefined) return <section aria-label="Mes questions pour l’avocat" />;
      // « Mon dossier » (SaleFileCard) : seul composant chargé à la demande qui reçoit ce plafond.
      if (calculatedCeiling !== undefined) {
        return (
          <section
            id="mon-dossier"
            aria-label="Mon dossier"
            data-ceiling={String(calculatedCeiling)}
          >
            Mon dossier
            {onOpenWorkspace ? (
              <button type="button" onClick={onOpenWorkspace}>
                Ouvrir le dossier de travail
              </button>
            ) : null}
          </section>
        );
      }
      if (sale && marketEstimateOverride === undefined && premium !== undefined) {
        return (
          <section
            id="stats-overview"
            data-sale-id={sale.id}
            data-court-code={sale.tribunal_code}
            data-premium={premium ? "true" : "false"}
            data-upcoming-listings={showUpcomingListings === false ? "false" : "true"}
            data-property-type-verified={propertyTypeVerified ? "true" : "false"}
          >
            Statistiques du tribunal
          </section>
        );
      }
      if (saleId && requireSimulation !== undefined) {
        return <button data-sale-id={saleId}>Export PDF</button>;
      }
      if (props.postponedDay !== undefined) {
        return <p data-testid="follow-changes">{props.postponedDay}</p>;
      }
      // Simulateur de financement, simulation locative, météo : sans objet ici.
      if (initialInsuranceRate !== undefined || saleId) return null;
      return images ? (
        <div role="dialog" aria-label="Galerie photos">
          <h2>{title}</h2>
          {(images as { id: string; alt: string }[]).map((image) => (
            <img key={image.id} alt={image.alt} />
          ))}
          <button onClick={onClose}>Fermer les photos</button>
        </div>
      ) : (
        <div>Simulateur d’enchère plafond chargé</div>
      );
    },
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  mocks.authUser = null;
  mocks.authLoading = false;
  mocks.checkoutOpen = null;
  mocks.unitPurchase = null;
  mocks.offerError = false;
  mocks.offerReaders = 0;
  mocks.offerReads = [];
  mocks.favoriteDossier = null;
  window.history.replaceState(null, "", "/");
  document.head.querySelectorAll("[data-phone-layout]").forEach((style) => style.remove());
});

/**
 * Un tour de microtâches dans `act` avant la fin du test : les réponses simulées déjà résolues mettent
 * la fiche à jour avant le démontage. Une lecture encore en cours n'est pas attendue.
 */
const settleReads = () => act(async () => {});

/**
 * La règle de `SaleDetailLayout.module.css` sous 1024 px, que jsdom ne charge pas : seule l'étape
 * active est affichée. Sans elle, toutes le sont (bureau).
 */
function phoneLayout() {
  const style = document.createElement("style");
  style.dataset.phoneLayout = "";
  style.textContent = "[data-sale-step]:not([data-active]) { display: none; }";
  document.head.append(style);
}

function renderDetail(
  access: "analysis" | "discovery",
  sale = EXAMPLE_SALE_RECORDS.bordeaux.sale,
  publicDemo = true,
  adjudicationStatisticsEnabled = false,
  marketEstimate: MarketEstimate = EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate,
  aiReviewProjections: { projections: AiReviewProjectionReadModel[] } = { projections: [] },
) {
  mocks.fetchAiReviewProjections.mockResolvedValue(aiReviewProjections);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      {access === "analysis" ? (
        <AnalysisSaleDetailView
          sale={sale}
          marketEstimateOverride={marketEstimate}
          publicDemo={publicDemo}
          adjudicationStatisticsEnabled={adjudicationStatisticsEnabled}
        />
      ) : (
        <FreeSaleDetailView
          sale={sale}
          adjudicationStatisticsEnabled={adjudicationStatisticsEnabled}
        />
      )}
    </QueryClientProvider>,
  );
}

/** Les anciens onglets et la section de la fiche sur une seule page qui reprend leur contenu. */
const SECTION_FOR_TAB: Record<string, string> = {
  Aperçu: "bien",
  apercu: "bien",
  "Prix et plafond": "prix",
  estimation: "prix",
  Statistiques: "marche",
  statistiques: "marche",
  Quartier: "marche",
  quartier: "marche",
  Travaux: "travaux-financement",
  travaux: "travaux-financement",
  Financement: "travaux-financement",
  financement: "travaux-financement",
  Démarches: "demarches",
  demarches: "demarches",
};

/** La section qui reprend l'ancien onglet. */
function sectionOf(tab: string): SaleDetailSection {
  return (SECTION_FOR_TAB[tab] ?? tab) as SaleDetailSection;
}

/** Le lien de la barre d'étapes vers l'étape de la section qui reprend l'ancien onglet. */
function tocLink(tab: string): HTMLAnchorElement {
  const link = document.querySelector<HTMLAnchorElement>(
    `nav[aria-label="Sommaire de la fiche"] a[href="#${stepForSection(sectionOf(tab))}"]`,
  );
  expect(link).not.toBeNull();
  return link!;
}

/**
 * Va à la section qui reprend l'ancien onglet : par la barre d'étapes quand elle ouvre une étape,
 * sinon par son ancre dans l'adresse.
 */
function selectTab(label: string) {
  const section = sectionOf(label);
  if (stepForSection(section) === section) {
    fireEvent.click(tocLink(label));
  } else {
    act(() => {
      window.history.pushState(null, "", `#${section}`);
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
  }
  // L'ancien onglet Quartier s'étend sur deux sections : l'urbanisme et les risques ont la leur.
  if (label.toLowerCase() === "quartier") selectTab("urbanisme-risques");
}

/** « true » quand la barre d'étapes met en avant l'étape de la section de l'ancien onglet. */
function sectionCurrent(tab: string): string {
  return tocLink(tab).getAttribute("aria-current") === "step" ? "true" : "false";
}

function expectActivePanel(container: HTMLElement, tab: string): HTMLElement {
  const id = sectionOf(tab);
  const section = container.querySelector<HTMLElement>(`section#${id}`);
  expect(section).not.toBeNull();
  expect(sectionCurrent(tab)).toBe("true");
  return section!;
}

const PEPITE_CRITERIA = pepiteCriteriaViews(
  ["pass:regime_open", "pass:sale_upcoming", "pass:test_b_chance", "pass:test_c_cost"],
  [],
  "tribunal",
);
const PEPITE_LOCKED = pepiteCriteriaPayload(PEPITE_CRITERIA);
const PEPITE_OPEN = pepiteDetailPayload(
  PEPITE_CRITERIA,
  pepiteDetailView(
    {
      regime: "tribunal",
      referenceCeilingEur: 118_000,
      chanceShare: 0.78,
      probablePriceEur: 90_000,
      rangeLowEur: 75_000,
      rangeHighEur: 110_000,
      costRatio: 0.68,
      scenarios: { reliability: "good", courtSample: 40, nationalSample: 800 },
    },
    "2026-11-05T09:00:00.000Z",
    PEPITE_CRITERIA,
  )!,
);

describe("plafond verrouillé d'un visiteur (garde d'ouverture du paiement)", () => {
  const lockedText = (container: HTMLElement) => (container.textContent ?? "").replace(/\s+/g, " ");

  // Le déblocage s'applique de lui-même à la première fiche ouverte : aucun geste après l'inscription.
  const invite = `Créez un compte gratuit : il débloque ${FIRST_OPENED_SALE_TEXT}`;

  it("ne propose l’offre Analyse que si elle s’achète vraiment", () => {
    mocks.checkoutOpen = true;
    const open = renderDetail("discovery");
    expect(lockedText(open.container)).toContain(`${invite}. Ou choisissez l’offre Analyse`);
    expect(lockedText(open.container)).not.toMatch(/débloquez/);
    open.unmount();

    for (const state of [false, null]) {
      mocks.checkoutOpen = state;
      const closed = renderDetail("discovery");
      expect(lockedText(closed.container)).toContain(invite);
      expect(lockedText(closed.container)).not.toMatch(/débloquez/);
      expect(lockedText(closed.container)).not.toContain("choisissez l’offre Analyse");
      expect(closed.queryByTestId("visitor-next-sale")).toBeNull();
      closed.unmount();
    }
  });

  it("dit les prix de la suite dès la première visite, seulement quand l’achat à l’unité est ouvert", () => {
    mocks.checkoutOpen = true;
    const withoutPurchase = renderDetail("discovery");
    expect(withoutPurchase.queryByTestId("visitor-next-sale")).toBeNull();
    withoutPurchase.unmount();

    mocks.unitPurchase = { label: "19 € TTC", amountCents: 1900 };
    const open = renderDetail("discovery");
    expect(lockedText(open.getByTestId("visitor-next-sale"))).toBe(
      "Ensuite, chaque autre vente s’ouvre à l’unité pour 19 € TTC, ou toutes avec l’offre Analyse (59 € TTC / mois, sans engagement).",
    );
    open.unmount();

    // Abonnement fermé : le prix de la vente seul, jamais celui d'un abonnement qui ne se souscrit pas.
    mocks.checkoutOpen = false;
    const unitOnly = renderDetail("discovery");
    expect(lockedText(unitOnly.getByTestId("visitor-next-sale"))).toBe(
      "Ensuite, chaque autre vente s’ouvre à l’unité pour 19 € TTC, ou toutes avec l’offre Analyse.",
    );
    expect(lockedText(unitOnly.container)).not.toContain("choisissez l’offre Analyse");
  });
});

describe("repère « Pépite » de la fiche", () => {
  it("ne change rien tant que la vente n'est pas une pépite (mode shadow, panne)", () => {
    mocks.authUser = { id: "user-1" };
    mocks.pepite.mockReturnValue(null);
    renderDetail("analysis", EXAMPLE_SALE_RECORDS.bordeaux.sale, false);
    expect(screen.queryByTestId("pepite-badge")).toBeNull();
    expect(screen.queryByRole("link", { name: "Pourquoi ?" })).toBeNull();
    expect(screen.queryByRole("region", { name: /Pépite :/ })).toBeNull();
    expect(document.body.textContent).not.toMatch(/pépite/i);
  });

  it("Analyse : la pastille et « Pourquoi ? » en tête, le bloc complet après les points à vérifier", () => {
    mocks.authUser = { id: "user-1" };
    mocks.pepite.mockReturnValue(PEPITE_OPEN);
    renderDetail("analysis", EXAMPLE_SALE_RECORDS.bordeaux.sale, false);

    expect(mocks.pepite).toHaveBeenCalledWith(expect.objectContaining({ view: "detail" }));
    expect(screen.getByTestId("pepite-badge").textContent).toBe("Pépite");
    expect(screen.getByRole("link", { name: "Pourquoi ?" }).getAttribute("href")).toBe("#pepite");
    const block = screen.getByRole("region", { name: "Pépite : 2 critères remplis sur 2" });
    expect(block.id).toBe("pepite");
    expect(block.textContent).toMatch(/Prix de référence : environ 90\s000\s€/u);
    expect(block.textContent).toMatch(/Enchère plafond estimée : 118\s000\s€/u);
    // « À vérifier » (ListingChecks) ouvre la section « Le bien » ; le bloc « Pépite » le suit.
    const checks = document.getElementById("points-a-verifier");
    expect(checks).not.toBeNull();
    expect(checks!.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("Découverte non débloqué : critères et cadenas, aucun montant, route demandée au niveau criteria", () => {
    mocks.authUser = { id: "user-1" };
    mocks.pepite.mockReturnValue(PEPITE_LOCKED);
    renderDetail("discovery", EXAMPLE_SALE_RECORDS.bordeaux.sale);

    expect(mocks.pepite).toHaveBeenCalledWith(expect.objectContaining({ view: "criteria" }));
    const block = screen.getByRole("region", { name: "Pépite : 2 critères remplis sur 2" });
    // La seule ligne d'un bloc fermé ; sans carte du déblocage lue, elle ne renvoie nulle part.
    expect(block.textContent).toContain("Fermé pour cette vente.");
    expect(block.textContent).not.toContain("débloquez cette vente");
    expect(block.textContent).not.toContain(
      "Montant et détail réservés à l’offre Analyse ou à une vente débloquée",
    );
    expect(block.textContent).not.toMatch(/Prix de référence|fourchette|Voir avec mes hypothèses/);
    expect(block.textContent).not.toMatch(/\b\d{2,3}[\s\u00a0\u202f]\d{3}\s€/u);
    expect(within(block).queryByRole("button", { name: "Utile" })).toBeNull();
    expect(block.innerHTML).not.toMatch(/blur/);
  });

  it("visiteur non connecté : la ligne verrouillée dit que le détail est réservé à l’offre Analyse ou à une vente débloquée", () => {
    mocks.pepite.mockReturnValue(PEPITE_LOCKED);
    renderDetail("discovery", EXAMPLE_SALE_RECORDS.bordeaux.sale);

    const block = screen.getByRole("region", { name: "Pépite : 2 critères remplis sur 2" });
    expect(block.textContent).toContain(
      "Montant et détail réservés à l’offre Analyse ou à une vente débloquée",
    );
    expect(block.textContent).not.toContain("débloquez cette vente");
  });

  it("visiteur non connecté : l'action du bloc mène à l'inscription, pas à l'offre Analyse", () => {
    mocks.pepite.mockReturnValue(PEPITE_LOCKED);
    const sale = EXAMPLE_SALE_RECORDS.bordeaux.sale;
    renderDetail("discovery", sale);

    const block = screen.getByRole("region", { name: "Pépite : 2 critères remplis sur 2" });
    // L'invitation commune au compte gratuit (`VisitorSignupInvite`), sans promesse sur cette vente.
    expect(block.textContent).toContain(
      `Créez un compte gratuit : il débloque ${FIRST_OPENED_SALE_TEXT}`,
    );
    expect(block.textContent).not.toContain("pour voir le détail du calcul");
    const signup = within(block).getByRole("link", { name: "Créez un compte gratuit" });
    expect(signup.getAttribute("href")).toBe(
      loginPathWithRedirect(saleDetailPath(sale.id), { reason: "fiche" }),
    );
    expect(signup.getAttribute("href")).toMatch(/^\/login\?/);
    expect(within(block).queryByRole("link", { name: "Découvrir l’offre Analyse" })).toBeNull();
  });

  it("compte connecté (pas de lien d'inscription) : la ligne du bloc mène à la carte du déblocage, jamais à l'offre", () => {
    mocks.authUser = { id: "user-1" };
    mocks.pepite.mockReturnValue(PEPITE_LOCKED);
    // Déblocage utilisé : la carte propose d'ouvrir la vente une fois l'offre lue (abonnement ouvert).
    mocks.checkoutOpen = true;
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <FreeSaleDetailView
          sale={EXAMPLE_SALE_RECORDS.bordeaux.sale}
          unlockStatus={{
            saleId: EXAMPLE_SALE_RECORDS.bordeaux.sale.id,
            unlocked: false,
            unlockable: true,
            analysisAccess: false,
            limit: 1,
            used: 1,
            remaining: 0,
          }}
        />
      </QueryClientProvider>,
    );

    const block = screen.getByRole("region", { name: "Pépite : 2 critères remplis sur 2" });
    expect(within(block).queryByRole("link", { name: /Créez un compte gratuit/ })).toBeNull();
    expect(within(block).queryByRole("link", { name: "Découvrir l’offre Analyse" })).toBeNull();
    expect(
      within(block).getByRole("link", { name: "Voir comment l’ouvrir" }).getAttribute("href"),
    ).toBe("#debloquer");
  });

  it("session en cours de lecture : la ligne verrouillée ne traite pas encore le lecteur en visiteur", () => {
    mocks.authLoading = true;
    mocks.pepite.mockReturnValue(PEPITE_LOCKED);
    renderDetail("discovery", EXAMPLE_SALE_RECORDS.bordeaux.sale);

    const block = screen.getByRole("region", { name: "Pépite : 2 critères remplis sur 2" });
    expect(block.textContent).not.toContain("réservés à l’offre Analyse");
  });

  it("vente débloquée : le détail est demandé (la route vérifie le droit pour cette vente)", () => {
    mocks.authUser = { id: "user-1" };
    mocks.pepite.mockReturnValue(PEPITE_OPEN);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <UnlockedSaleDetailView sale={EXAMPLE_SALE_RECORDS.bordeaux.sale} />
      </QueryClientProvider>,
    );
    expect(mocks.pepite).toHaveBeenCalledWith(expect.objectContaining({ view: "detail" }));
  });

  it("le panneau de déblocage liste le détail de la pépite parmi ce qui s'ouvre", () => {
    mocks.authUser = { id: "user-1" };
    mocks.pepite.mockReturnValue(PEPITE_LOCKED);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <FreeSaleDetailView
          sale={EXAMPLE_SALE_RECORDS.bordeaux.sale}
          unlockStatus={
            {
              saleId: EXAMPLE_SALE_RECORDS.bordeaux.sale.id,
              unlocked: false,
              unlockable: true,
              analysisAccess: false,
              limit: 1,
              used: 0,
              remaining: 1,
            } satisfies SaleUnlockStatus
          }
        />
      </QueryClientProvider>,
    );
    expect(document.getElementById("debloquer")?.textContent).toContain("le détail de la pépite");
  });

  it("n'appelle pas le repère sur l'annonce exemple (démonstration publique)", () => {
    mocks.pepite.mockReturnValue(null);
    renderDetail("analysis", EXAMPLE_SALE_RECORDS.bordeaux.sale, true);
    expect(mocks.pepite).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }));
  });
});

describe("après la vente : prix d'adjudication et plafond estimé", () => {
  const past = {
    ...EXAMPLE_SALE_RECORDS.bordeaux.sale,
    sale_date: "2020-01-15T10:00:00Z",
  };

  it("place le prix connu par rapport au plafond du compte, sur un ton neutre", () => {
    mocks.authUser = { id: "user-1" };
    mocks.pepite.mockReturnValue(null);
    renderDetail("analysis", { ...past, adjudication_price_eur: 1 }, false);
    const line = screen.queryByTestId("adjudication-vs-ceiling");
    // Au prix de 1 €, la vente est en dessous du plafond estimé.
    expect(line?.textContent).toMatch(
      /^Adjugée 1\s€ : en dessous de votre enchère plafond estimée \(/u,
    );
    expect(line?.textContent).not.toMatch(/bonne affaire|manqué|raté/i);
  });

  it("n'affiche rien sans prix d'adjudication, sans plafond (Découverte) ou pour une vente à venir", () => {
    mocks.authUser = { id: "user-1" };
    mocks.pepite.mockReturnValue(null);
    const none = renderDetail("analysis", { ...past, adjudication_price_eur: null }, false);
    expect(screen.queryByTestId("adjudication-vs-ceiling")).toBeNull();
    none.unmount();

    window.history.replaceState(null, "", "/");
    const free = renderDetail("discovery", { ...past, adjudication_price_eur: 150_000 });
    expect(screen.queryByTestId("adjudication-vs-ceiling")).toBeNull();
    free.unmount();

    window.history.replaceState(null, "", "/");
    renderDetail(
      "analysis",
      { ...EXAMPLE_SALE_RECORDS.bordeaux.sale, adjudication_price_eur: 150_000 },
      false,
    );
    expect(screen.queryByTestId("adjudication-vs-ceiling")).toBeNull();
  });
});

describe("vente reportée, annulée ou passée : ce qu'il reste à préparer", () => {
  const NEW_DATE = "2099-03-12T09:00:00Z";
  const planner = (container: HTMLElement) => container.querySelector("#calculation")!;
  const amounts = () =>
    screen.getByRole("heading", { name: "Le prix" }).closest("section")!.textContent;

  function renderSale(values: Partial<AuctionSale>) {
    mocks.authUser = { id: "user-1" };
    mocks.pepite.mockReturnValue(null);
    return renderDetail(
      "analysis",
      { ...EXAMPLE_SALE_RECORDS.bordeaux.sale, ...values } as AuctionSale,
      false,
    );
  }

  it.each([
    [
      "annulée",
      { status: "cancelled" },
      "Vente annulée",
      "Il n’y a rien à préparer pour cette vente.",
      "Rien à préparer : vente annulée",
    ],
    [
      "passée",
      { sale_date: "2020-01-15T10:00:00Z" },
      "Date de vente passée · résultat à confirmer",
      "Il n’y a plus rien à préparer pour cette vente.",
      "Rien à préparer : date de vente passée",
    ],
  ])("%s : le dit à la place du plafond, et replie le calcul", (_, values, status, text, note) => {
    const { container } = renderSale(values);
    expect(screen.queryByTestId("sale-verdict")).toBeNull();
    const notices = screen.getAllByTestId("sale-over-notice");
    expect(notices.map((notice) => notice.textContent)).toEqual([
      `${status}${text}`,
      `${status}${text}`,
    ]);
    expect(amounts()).toContain(note);
    expect(screen.queryByRole("link", { name: "Préparer mon enchère" })).toBeNull();
    const calculation = planner(container).querySelector("details")!;
    expect(calculation.open).toBe(false);
    expect(within(calculation).getByText("Voir le calcul du plafond")).toBeTruthy();
    expect(within(calculation).getByText("Votre enchère plafond")).toBeTruthy();
  });

  it.each([
    [
      "sans nouvelle date",
      { postponed_new_date: null },
      "Vente reportée · nouvelle date à confirmer",
      "L’ancienne date ne vaut plus. Faites confirmer la nouvelle par l’organisateur. Le calcul du plafond reste utile d’ici là.",
      true,
    ],
    [
      "nouvelle date connue",
      { sale_date: NEW_DATE, postponed_new_date: NEW_DATE },
      "Vente reportée au 12 mars 2099",
      "Faites confirmer la nouvelle date par l’organisateur. Le calcul du plafond reste utile pour cette date.",
      false,
    ],
  ])("reportée, %s : garde le plafond et son calcul", (_, values, status, text, pending) => {
    const { container } = renderSale({ status: "postponed", ...values });
    expect(screen.queryByTestId("sale-verdict")).toBeNull();
    expect(screen.getAllByTestId("sale-over-notice")[0].textContent).toBe(`${status}${text}`);
    expect(amounts()).toMatch(/selon vos hypothèses/);
    expect(amounts()?.includes("date de vente à confirmer")).toBe(pending);
    expect(
      within(planner(container) as HTMLElement).getByText("Votre enchère plafond"),
    ).toBeTruthy();
    expect(screen.queryByText("Voir le calcul du plafond")).toBeNull();
  });

  it("reportée, offres ouvertes : le suivi des changements reçoit la clôture", () => {
    mocks.authUser = { id: "user-1" };
    mocks.fetchAiReviewProjections.mockResolvedValue({ projections: [] });
    const opens_at = "2026-01-12T08:30:00Z";
    const sale = {
      ...EXAMPLE_SALE_RECORDS.bordeaux.sale,
      status: "postponed",
      sale_date: opens_at,
      postponed_new_date: opens_at,
      sale_venue_type: "notary",
      sale_legal_framework: "voluntary_notarial",
      sale_procedure: { sale_window: { opens_at, closes_at: "2099-03-20T11:00:00Z" } },
      source_blocks: null,
      sale_conditions: { procedure: "online_tender", negotiation_fee_payer: "ACQUEREUR" },
    } as unknown as AuctionSale;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AnalysisSaleDetailView
          sale={sale}
          marketEstimateOverride={EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate}
          openFeeRegimes={["notary_online"]}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId("follow-changes").textContent).toBe("clôture le 20 mars 2099");
  });

  it("vente à venir : aucun avis, la phrase de tête reste", () => {
    renderSale({});
    expect(screen.queryByTestId("sale-over-notice")).toBeNull();
    expect(screen.getByTestId("sale-verdict")).toBeTruthy();
  });

  it("bien annoncé libre, bail cité dans l'annonce : le dit en tête et au plafond, sans changer le calcul", () => {
    const plain = renderSale({ occupancy_status: "vacant" });
    const ceiling = plain.container.querySelector("#mon-dossier")?.getAttribute("data-ceiling");
    plain.unmount();
    window.history.replaceState(null, "", "/");
    const { container } = renderSale({
      occupancy_status: "vacant",
      source_description: "Appartement loué suivant bail d'habitation.",
    });
    expect(screen.getByTestId("sale-verdict").textContent).toContain(
      "Bien annoncé libre, mais un locataire ou un bail est cité",
    );
    expect(planner(container).textContent).toContain(
      "Un locataire ou un bail est pourtant cité dans l’annonce.",
    );
    expect(container.querySelector("#mon-dossier")?.getAttribute("data-ceiling")).toBe(ceiling);
  });
});

describe("estimation de marché à compléter", () => {
  const FALLBACK = "L’estimation est momentanément indisponible.";

  function renderWithoutOverride(sale: AuctionSale = EXAMPLE_SALE_RECORDS.bordeaux.sale) {
    mocks.authUser = { id: "user-1" };
    mocks.pepite.mockReturnValue(null);
    mocks.fetchAiReviewProjections.mockResolvedValue({ projections: [] });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <AnalysisSaleDetailView sale={sale} publicDemo={false} />
      </QueryClientProvider>,
    );
  }

  async function findBanner(): Promise<HTMLElement> {
    const title = await screen.findByText("Estimation de marché à compléter");
    const banner = title.closest<HTMLElement>('[role="status"]');
    expect(banner).not.toBeNull();
    return banner!;
  }

  it("dit l'erreur renvoyée par le serveur et relance l'estimation", async () => {
    mocks.fetchMarket.mockResolvedValue({
      ok: false,
      error: "Surface habitable introuvable.",
      estimate: null,
      status: "failed",
    });
    renderWithoutOverride();

    const banner = await findBanner();
    expect(banner.textContent).toContain("Surface habitable introuvable.");
    expect(banner.textContent).not.toContain(FALLBACK);
    fireEvent.click(within(banner).getByRole("button", { name: "Relancer l’estimation" }));
    await waitFor(() => expect(mocks.fetchMarket).toHaveBeenCalledTimes(2));
  });

  const PARTIAL_RIGHTS = {
    ok: false,
    error:
      "Estimation automatique indisponible : l’annonce mentionne une nue-propriété, et l’estimation est calculée pour une pleine propriété.",
    estimate: null,
    status: "insufficient_data",
    code: "PARTIAL_RIGHTS",
  };

  it("droit partiel mentionné : dit pourquoi, sans rien proposer de relancer ni de compléter", async () => {
    mocks.fetchMarket.mockResolvedValue(PARTIAL_RIGHTS);
    renderWithoutOverride();

    const title = await screen.findByText("Pas d’estimation de marché");
    const banner = title.closest<HTMLElement>('[role="status"]')!;
    expect(banner.textContent).toContain(PARTIAL_RIGHTS.error);
    expect(within(banner).queryByRole("button")).toBeNull();
    expect(screen.queryByText("Estimation de marché à compléter")).toBeNull();
    expect(document.body.textContent).toContain(PARTIAL_RIGHTS_MENTION);
    expect(document.body.textContent).not.toMatch(/bientôt affichées|pleine propriété vérifiée/);
    expect(document.body.textContent).toContain(`Non calculé : ${PARTIAL_RIGHTS_MENTION}`);
    expect(document.body.textContent).not.toContain(`À compléter : ${PARTIAL_RIGHTS_MENTION}`);
  });

  it.each([
    ["de l'annonce", false],
    ["sur la surface saisie", true],
  ])(
    "droit partiel dit par la seule requête %s : jamais de bouton pour relancer",
    async (_label, byEnteredSurface) => {
      const { sale } = EXAMPLE_SALE_RECORDS.bordeaux;
      mocks.favoriteDossier = { dossier: { userSurfaceM2: 62 } as FavoriteDossier };
      const other = { ...PARTIAL_RIGHTS, code: null, error: "Estimation indisponible." };
      mocks.fetchMarket.mockImplementation(
        async ({ enteredSurface }: { enteredSurface?: boolean }) =>
          Boolean(enteredSurface) === byEnteredSurface ? PARTIAL_RIGHTS : other,
      );
      renderWithoutOverride({
        ...sale,
        id: "51515151-5151-4515-8515-515151515151",
        app_surface_m2: null,
        habitable_surface_m2: null,
        carrez_surface_m2: null,
      } as AuctionSale);
      const title = await screen.findByText("Pas d’estimation de marché");
      expect(mocks.fetchMarket).toHaveBeenCalledTimes(2);
      expect(title.closest('[role="status"]')!.textContent).toContain(PARTIAL_RIGHTS.error);
      expect(screen.queryByRole("button", { name: "Relancer l’estimation" })).toBeNull();
    },
  );

  it("vente passée : dit que l'estimation n'est plus calculée, sans rien à compléter ni relancer", async () => {
    const error = "La vente est passée : son estimation n’est plus calculée.";
    mocks.fetchMarket.mockResolvedValue({
      ok: false,
      error,
      estimate: null,
      status: "failed",
      salePast: true,
    });
    renderWithoutOverride();

    const title = await screen.findByText("Pas d’estimation de marché");
    expect(title.closest('[role="status"]')!.textContent).toContain(error);
    expect(screen.queryByText("Estimation de marché à compléter")).toBeNull();
    expect(screen.queryByRole("button", { name: "Relancer l’estimation" })).toBeNull();
  });

  it("sans réponse du serveur, dit l'échec de la requête", async () => {
    const failure = new Error("Failed to fetch");
    mocks.fetchMarket.mockRejectedValue(failure);
    renderWithoutOverride();

    const banner = await findBanner();
    expect(banner.textContent).toContain(userMessage(failure, FALLBACK));
  });

  it("n'apparaît pas quand la fiche reçoit son estimation (annonce exemple)", () => {
    mocks.authUser = { id: "user-1" };
    mocks.pepite.mockReturnValue(null);
    renderDetail("analysis", EXAMPLE_SALE_RECORDS.bordeaux.sale, false);
    expect(screen.queryByText("Estimation de marché à compléter")).toBeNull();
    expect(mocks.fetchMarket).not.toHaveBeenCalled();
  });
});

describe("example page ceiling", () => {
  it("starts from the example's works level, so it shows the home page ceiling", () => {
    window.localStorage.clear();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mocks.fetchAiReviewProjections.mockResolvedValue({ projections: [] });
    render(
      <QueryClientProvider client={client}>
        <AnalysisSaleDetailView
          sale={EXAMPLE_SALE_RECORDS.bordeaux.sale}
          marketEstimateOverride={EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate}
          publicDemo
          defaultCeilingChoices={exampleCeilingChoices("bordeaux")}
        />
      </QueryClientProvider>,
    );
    // Le plafond de l'accueil (travaux de l'exemple compris) est celui de la carte « Le prix ».
    const summary = screen.getByRole("region", { name: "Le prix" });
    expect(summary.textContent).toContain(formatPrice(exampleHeadlineFigures().ceiling));
    expect(summary.textContent).toContain("selon vos hypothèses");
  });
});

describe("integrated listing", () => {
  it("brings « Retour aux ventes » back to the card of this sale, in a 44 px target", () => {
    const sale = EXAMPLE_SALE_RECORDS.bordeaux.sale;
    renderDetail("analysis", sale, true);
    const back = screen.getByRole("link", { name: /Retour aux ventes/ });
    expect(back.getAttribute("href")).toBe(`/sales#sale-card-${encodeURIComponent(sale.id)}`);
    expect(back.className).toContain("min-h-11");
  });

  it("place le bandeau de tête dans le contenu, avant le lien de retour (sous la pilule)", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mocks.fetchAiReviewProjections.mockResolvedValue({ projections: [] });
    render(
      <QueryClientProvider client={client}>
        <AnalysisSaleDetailView
          sale={EXAMPLE_SALE_RECORDS.bordeaux.sale}
          marketEstimateOverride={EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate}
          publicDemo
          topNotice={<aside aria-label="Exemple fictif">Exemple fictif</aside>}
        />
      </QueryClientProvider>,
    );
    const notice = screen.getByRole("complementary", { name: "Exemple fictif" });
    // Dans le <main>, que l'en-tête fixe décale sous la pilule : plus derrière elle.
    expect(notice.closest("main")).not.toBeNull();
    const back = screen.getByRole("link", { name: /Retour aux ventes/ });
    expect(notice.compareDocumentPosition(back) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("names the page the visitor came from in the back link, and keeps an explicit label", () => {
    const sale = EXAMPLE_SALE_RECORDS.bordeaux.sale;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (returnTo: string, backLabel?: string) => (
      <QueryClientProvider client={client}>
        <AnalysisSaleDetailView
          sale={sale}
          marketEstimateOverride={EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate}
          publicDemo
          returnTo={returnTo}
          backLabel={backLabel}
        />
      </QueryClientProvider>
    );
    mocks.fetchAiReviewProjections.mockResolvedValue({ projections: [] });
    const { rerender } = render(view("/favoris"));
    expect(screen.getByRole("link", { name: /Retour à mes ventes/ }).getAttribute("href")).toBe(
      "/favoris",
    );
    rerender(view("/sales?city=Lyon&map=true"));
    expect(screen.getByRole("link", { name: /Retour à la carte/ }).getAttribute("href")).toBe(
      `/sales?city=Lyon&map=true#sale-card-${encodeURIComponent(sale.id)}`,
    );
    rerender(view("/annonce-exemple", "Retour aux exemples"));
    expect(screen.getByRole("link", { name: /Retour aux exemples/ })).toBeTruthy();
  });

  it("ouverte depuis la recherche : vente précédente et suivante sous le haut de la fiche", () => {
    // Identifiants de vente réels (UUID), seule forme que la liste gardée accepte.
    const [before, id, after] = [1, 2, 3].map(
      (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    );
    const sale = { ...EXAMPLE_SALE_RECORDS.bordeaux.sale, id };
    const returnTo = "/sales?city=Bordeaux";
    rememberSearchTrail({ returnTo, saleIds: [before, id, after], offset: 0, total: 24 });
    window.history.replaceState(null, "", `/sales/${id}?from=${encodeURIComponent(returnTo)}`);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mocks.fetchAiReviewProjections.mockResolvedValue({ projections: [] });
    try {
      render(
        <QueryClientProvider client={client}>
          <AnalysisSaleDetailView
            sale={sale}
            marketEstimateOverride={EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate}
            returnTo={returnTo}
          />
        </QueryClientProvider>,
      );
      const nav = screen.getByRole("navigation", { name: "Ventes de votre recherche" });
      expect(nav.textContent).toContain("2 sur 24 dans votre recherche");
      expect(
        within(nav)
          .getByRole("link", { name: "Vente suivante de votre recherche" })
          .getAttribute("href"),
      ).toBe(`/sales/${after}?from=%2Fsales%3Fcity%3DBordeaux`);
      // Après « Retour » et avant le titre de la vente ; « Retour » ne change pas.
      const back = screen.getByRole("link", { name: /Retour aux ventes/ });
      expect(back.getAttribute("href")).toBe(
        `/sales?city=Bordeaux#sale-card-${encodeURIComponent(sale.id)}`,
      );
      expect(back.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      const title = screen.getByRole("heading", { level: 1 });
      expect(nav.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    } finally {
      window.sessionStorage.clear();
      window.history.replaceState(null, "", "/");
    }
  });

  it("reprend sur la fiche les points à vérifier de la pastille, sous #points-a-verifier", () => {
    const sale = {
      ...EXAMPLE_SALE_RECORDS.bordeaux.sale,
      status: "upcoming",
      sale_date: "2099-01-20T09:00:00Z",
      app_surface_m2: null,
      occupancy_status: null,
    } as AuctionSale;
    renderDetail("analysis", sale, true);
    const section = document.getElementById("points-a-verifier");
    expect(section?.tagName).toBe("SECTION");
    // Offre Analyse : le point relevé dans les pièces remplace celui de la pastille, sans doublon.
    expect(section?.textContent).toContain("Occupation à confirmer");
    expect(section?.textContent).not.toContain("Occupation du bien à vérifier");
    expect(section?.textContent).toContain("La liste n’est pas exhaustive");
  });

  it("ne promet pas d'informations complémentaires tant que l'agent d'information est coupé", () => {
    renderDetail("analysis", undefined, true, true);

    for (const tab of ["Aperçu", "Prix et plafond", "Statistiques", "Travaux", "Démarches"]) {
      selectTab(tab);
      expect(document.body.textContent).not.toContain("Informations complémentaires");
      expect(document.body.textContent).not.toContain("seront ajoutées à cette annonce");
    }
  });

  it("ranges the seven sections in four steps, shows the first one, and the one chosen in the step bar", () => {
    const { container } = renderDetail("analysis", undefined, true, true);

    const nav = screen.getByRole("navigation", { name: "Sommaire de la fiche" });
    expect(nav.hasAttribute("data-sale-tabs")).toBe(true);
    // Nom accessible : le numéro puis le nom de l'étape ; vente au tribunal : « L’audience ».
    expect(
      within(nav)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["01 Le bien", "02 Le prix", "03 Les pièces", "04 L’audience"]);
    for (const name of ["01 Le bien", "02 Le prix", "03 Les pièces", "04 L’audience"]) {
      expect(within(nav).getByRole("link", { name })).toBeTruthy();
    }
    expect(
      within(nav)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual(["#bien", "#prix", "#pieces", "#demarches"]);

    // Les étapes et leurs sections, dans cet ordre ; seule la première section d'une étape porte
    // son numéro.
    const steps = [...container.querySelectorAll<HTMLElement>("[data-sale-step]")];
    expect(
      steps.map((step) => [
        step.dataset.saleStep,
        [...step.querySelectorAll(":scope > section")].map((section) => section.id),
      ]),
    ).toEqual([
      ["bien", ["bien", "urbanisme-risques"]],
      ["prix", ["prix", "marche", "travaux-financement"]],
      ["pieces", ["pieces"]],
      ["demarches", ["demarches"]],
    ]);
    const numbers = steps.flatMap((step) =>
      [...step.querySelectorAll(":scope > section")].map(
        (section) => section.firstElementChild?.textContent ?? "",
      ),
    );
    expect(numbers).toEqual(["01", "", "02", "", "", "03", "04"]);
    expect(container.querySelector("section#prix h2")?.getAttribute("tabindex")).toBe("-1");
    expect(container.querySelector('[role="tab"], [role="tabpanel"]')).toBeNull();

    // Première étape affichée d'emblée ; le texte des quatre étapes reste dans la page.
    expect(steps.map((step) => step.hasAttribute("data-active"))).toEqual([
      true,
      false,
      false,
      false,
    ]);
    expect(container.querySelector("section#demarches")?.textContent).toContain(
      "Préparer mon audience",
    );

    expect(sectionCurrent("Aperçu")).toBe("true");
    selectTab("Prix et plafond");
    expect(sectionCurrent("Prix et plafond")).toBe("true");
    expect(sectionCurrent("Aperçu")).toBe("false");
    expect(steps.map((step) => step.hasAttribute("data-active"))).toEqual([
      false,
      true,
      false,
      false,
    ]);
    selectTab("Démarches");
    expectActivePanel(container, "demarches");
  });

  it.each([
    ["tribunal", "04 L’audience"],
    ["notary", "04 La séance"],
    ["state", "04 L’échéance"],
    ["online", "04 Démarches"],
    ["unknown", "04 Démarches"],
  ] as const)("names the last step after the appointment of a %s sale", (venue, name) => {
    renderDetail("analysis", {
      ...EXAMPLE_SALE_RECORDS.bordeaux.sale,
      sale_venue_type: venue,
      sale_procedure: null,
      source_blocks: null,
    } as AuctionSale);
    const nav = screen.getByRole("navigation", { name: "Sommaire de la fiche" });
    expect(within(nav).getByRole("link", { name }).getAttribute("href")).toBe("#demarches");
  });

  it("gives the focus to the title of the step after a click in the step bar", async () => {
    phoneLayout();
    renderDetail("analysis");
    fireEvent.click(tocLink("pieces"));
    expect(sectionCurrent("pieces")).toBe("true");
    expect(window.location.hash).toBe("#pieces");
    await waitFor(() =>
      expect(document.activeElement).toBe(document.getElementById("pieces-title")),
    );
  });

  it("opens the « Démarches » step with the single list of steps, no longer above the step bar", () => {
    renderDetail("analysis");
    const list = screen.getByRole("region", { name: "Préparer mon audience" });
    expect(stepOf(list)).toBe("demarches");
    // Premier bloc de la section, avant les rendez-vous ; aucune autre liste d'étapes.
    expect(list.parentElement?.firstElementChild).toBe(list);
    expect(
      list.compareDocumentPosition(document.getElementById("rendez-vous")!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const nav = screen.getByRole("navigation", { name: "Sommaire de la fiche" });
    expect(nav.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const gone of [
      "Première vente aux enchères ?",
      "Le déroulé de la vente",
      "Vos prochaines étapes",
      "Réafficher le guide de première vente",
    ]) {
      expect(screen.queryByText(gone)).toBeNull();
    }
    // Un titre de bloc sous le titre de la section.
    expect(screen.getByRole("heading", { name: "Préparer mon audience", level: 3 }).id).toBe(
      "sale-timeline-title",
    );
  });

  it("opens the price step from the « Fixer votre enchère plafond » link of the list (phone)", () => {
    phoneLayout();
    renderDetail("analysis");
    fireEvent.click(tocLink("Démarches"));
    const list = screen.getByRole("region", { name: "Préparer mon audience" });
    expect(hiddenStepOf(list)).toBeNull();
    const link = within(list).getByRole("link", { name: "Fixer votre enchère plafond" });
    expect(link.getAttribute("href")).toBe("#calculation");

    expect(fireEvent.click(link)).toBe(false);
    expect(window.location.hash).toBe("#calculation");
    expect(sectionCurrent("Prix et plafond")).toBe("true");
    expect(hiddenStepOf(document.getElementById("calculation")!)).toBeNull();
    expect(hiddenStepOf(list)).toBe("demarches");
  });

  it("keeps « Mandater un avocat » of the list in the « Démarches » step, on #lawyer (phone)", () => {
    phoneLayout();
    renderDetail("analysis");
    fireEvent.click(tocLink("Démarches"));
    const list = screen.getByRole("region", { name: "Préparer mon audience" });
    const link = within(list).getByRole("link", { name: "Mandater un avocat" });
    expect(link.getAttribute("href")).toBe("#lawyer");
    expect(stepOf(document.getElementById("lawyer")!)).toBe("demarches");
    fireEvent.click(link);
    expect(sectionCurrent("Démarches")).toBe("true");
    expect(hiddenStepOf(list)).toBeNull();
  });

  it("opens the documents step from the « Consulter les conditions… » link of the list (phone)", () => {
    phoneLayout();
    renderDetail("analysis");
    fireEvent.click(tocLink("Démarches"));
    const list = screen.getByRole("region", { name: "Préparer mon audience" });
    const link = within(list).getByRole("link", {
      name: "Consulter les conditions et les pièces officielles",
    });
    expect(link.getAttribute("href")).toBe("#pieces");

    expect(fireEvent.click(link)).toBe(false);
    expect(window.location.hash).toBe("#pieces");
    expect(sectionCurrent("pieces")).toBe("true");
    expect(hiddenStepOf(document.getElementById("pieces")!)).toBeNull();
    expect(hiddenStepOf(list)).toBe("demarches");
  });

  it("leads the ceiling step of the list to the price panel for a sale the account has not unlocked", () => {
    mocks.authUser = { id: "user-1" };
    renderDetail("discovery");
    const list = screen.getByRole("region", { name: "Préparer mon audience" });
    expect(
      within(list).getByRole("link", { name: "Fixer votre enchère plafond" }).getAttribute("href"),
    ).toBe("#summary");
  });

  it("opens the « Démarches » step on the list from /sales/<id>#sale-timeline", () => {
    window.history.replaceState(null, "", "#sale-timeline");
    const { container } = renderDetail("analysis");
    expect(sectionCurrent("Démarches")).toBe("true");
    expectActivePanel(container, "demarches");
    const list = document.getElementById("sale-timeline")!;
    expect(list).toBe(screen.getByRole("region", { name: "Préparer mon audience" }));
    expect(stepOf(list)).toBe("demarches");
  });

  it("shows no list of steps once the sale is over", () => {
    renderDetail("analysis", {
      ...EXAMPLE_SALE_RECORDS.bordeaux.sale,
      sale_date: "2020-01-15T10:00:00Z",
    });
    expect(document.getElementById("demarches")).not.toBeNull();
    expect(document.getElementById("sale-timeline")).toBeNull();
    expect(screen.queryByText("Vos prochaines étapes")).toBeNull();
  });

  it("goes back to the first step when the address loses its anchor (back to the arrival)", () => {
    renderDetail("analysis");
    fireEvent.click(tocLink("Démarches"));
    expect(sectionCurrent("Démarches")).toBe("true");

    act(() => {
      window.history.replaceState(null, "", "/");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(sectionCurrent("Aperçu")).toBe("true");
    expect(sectionCurrent("Démarches")).toBe("false");
  });

  it("opens the hidden step of a link target in the page, and leaves visible targets to the browser", () => {
    phoneLayout();
    const { container } = renderDetail("analysis");
    expect(document.getElementById("rendez-vous")?.closest("[data-sale-step]")).toBe(
      container.querySelector('[data-sale-step="demarches"]'),
    );
    const hiddenTarget = document.createElement("a");
    hiddenTarget.href = "#rendez-vous";
    container.querySelector("section#bien")!.append(hiddenTarget);
    expect(hiddenStepOf(document.getElementById("rendez-vous")!)).toBe("demarches");

    // Dans une étape masquée : la fiche ouvre l'étape et y va elle-même.
    expect(fireEvent.click(hiddenTarget)).toBe(false);
    expect(sectionCurrent("Démarches")).toBe("true");
    expect(window.location.hash).toBe("#rendez-vous");
    expect(hiddenStepOf(document.getElementById("rendez-vous")!)).toBeNull();
    // L'étape du lien est masquée à son tour : la cible prend le focus.
    expect(document.activeElement).toBe(document.getElementById("rendez-vous"));

    // Dans l'étape affichée : le navigateur suit le lien.
    const visibleTarget = document.createElement("a");
    visibleTarget.href = "#demarches";
    container.querySelector("section#demarches")!.append(visibleTarget);
    expect(fireEvent.click(visibleTarget)).toBe(true);
  });

  it("leaves to the browser a link to a step that is displayed without being active (desktop)", () => {
    const { container } = renderDetail("analysis");
    const link = document.createElement("a");
    link.href = "#rendez-vous";
    container.querySelector("section#bien")!.append(link);
    expect(
      container.querySelector('[data-sale-step="demarches"]')!.hasAttribute("data-active"),
    ).toBe(false);

    expect(fireEvent.click(link)).toBe(true);
    expect(window.location.hash).toBe("");
    expect(document.activeElement).toBe(document.body);
  });

  it("leaves to the browser a link opened in another tab or window", () => {
    phoneLayout();
    const { container } = renderDetail("analysis");
    const link = document.createElement("a");
    link.href = "#rendez-vous";
    container.querySelector("section#bien")!.append(link);

    for (const options of [
      { ctrlKey: true },
      { metaKey: true },
      { shiftKey: true },
      { altKey: true },
      { button: 1 },
    ]) {
      expect(fireEvent.click(link, options), JSON.stringify(options)).toBe(true);
      expect(sectionCurrent("Aperçu")).toBe("true");
      expect(window.location.hash).toBe("");
    }
  });

  it("leaves the focus alone when the link does not hide its own step", () => {
    phoneLayout();
    const { container } = renderDetail("analysis");
    // Le lien est hors des étapes : il reste affiché.
    const link = document.createElement("a");
    link.href = "#rendez-vous";
    container.querySelector("nav[aria-label='Sommaire de la fiche']")!.after(link);
    link.focus();

    expect(fireEvent.click(link)).toBe(false);
    expect(sectionCurrent("Démarches")).toBe("true");
    expect(document.activeElement).toBe(link);
  });

  it("opens the step of a target that arrives after the anchor visit", () => {
    phoneLayout();
    window.history.replaceState(null, "", "#bloc-tardif");
    const { container } = renderDetail("analysis");
    // L'ancre n'appartient à aucune section : l'étape ne change pas tant que sa cible n'existe pas.
    expect(sectionCurrent("Aperçu")).toBe("true");

    const late = document.createElement("div");
    late.id = "bloc-tardif";
    late.scrollIntoView = vi.fn();
    act(() => {
      container.querySelector("section#demarches")!.append(late);
      retargetPendingAnchor("summary", true);
    });
    expect(sectionCurrent("Démarches")).toBe("true");
    // L'étape affichée, la fiche revient à la cible.
    expect(late.scrollIntoView).toHaveBeenCalledWith({ block: "start" });
  });

  it("mounts the heavy blocks of a section only when it is reached", () => {
    const { container } = renderDetail("analysis", undefined, true, true);

    expect(container.querySelector("#stats-overview")).toBeNull();
    expect(screen.getByText("Chargement des statistiques du tribunal…")).toBeTruthy();
    selectTab("Statistiques");
    expect(screen.getByText("Statistiques du tribunal")).toBeTruthy();
  });

  it("maps legacy deep links to the corresponding compact panel", () => {
    window.history.replaceState(null, "", "#works");
    const { container } = renderDetail("analysis");

    expect(sectionCurrent("Travaux")).toBe("true");
    expectActivePanel(container, "travaux");

    window.history.pushState(null, "", "#market");
    fireEvent(window, new Event("hashchange"));
    expect(sectionCurrent("Quartier")).toBe("true");
    expectActivePanel(container, "quartier");
  });

  it("defers tribunal forecast loading until its disclosure opens", () => {
    const sale = EXAMPLE_SALE_RECORDS.bordeaux.sale;
    renderDetail("analysis", sale, false);
    selectTab("Prix et plafond");

    expect(mocks.forecast).toHaveBeenLastCalledWith(sale.id, false);
    const summary = screen.getByText("Perspective d’adjudication");
    const details = summary.closest("details");
    expect(details?.open).toBe(false);

    fireEvent.click(summary);
    expect(details?.open).toBe(true);
    expect(mocks.forecast).toHaveBeenLastCalledWith(sale.id, true);

    fireEvent.click(summary);
    fireEvent.click(summary);
    expect(details?.open).toBe(true);
    expect(mocks.forecast).toHaveBeenLastCalledWith(sale.id, true);
  });

  it.each([
    { anchor: "works", tab: "Travaux", panel: "travaux" },
    { anchor: "financing", tab: "Financement", panel: "financement" },
  ])("selects and scrolls to the lazy $anchor section", ({ anchor, tab, panel }) => {
    window.history.replaceState(null, "", `#${anchor}`);
    const scrollIntoView = vi.fn();
    const prototype = HTMLElement.prototype as HTMLElement & {
      scrollIntoView: typeof scrollIntoView;
    };
    const previousScrollIntoView = prototype.scrollIntoView;
    prototype.scrollIntoView = scrollIntoView;

    try {
      const { container } = renderDetail("analysis");

      expect(sectionCurrent(tab)).toBe("true");
      expectActivePanel(container, panel);
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    } finally {
      prototype.scrollIntoView = previousScrollIntoView;
    }
  });

  it.each([
    {
      anchor: "budget",
      tab: "estimation",
      target: "budget",
      summary: "Frais et hypothèses",
      sale: {
        ...EXAMPLE_SALE_RECORDS.bordeaux.sale,
        sale_venue_type: "notary",
        sale_procedure: null,
        source_blocks: null,
      } as AuctionSale,
    },
    { anchor: "budget-analysis", tab: "estimation" },
    {
      anchor: "participation",
      tab: "demarches",
      target: "participation",
      summary: "Voir toutes les conditions de la vente",
    },
    {
      anchor: "tribunal-perspective",
      tab: "estimation",
      target: "tribunal-perspective",
      summary: "Perspective d’adjudication",
      publicDemo: false,
    },
  ] as const)(
    "routes #%s to the expected panel and opens its detail when the target exists",
    (expectation) => {
      window.history.replaceState(null, "", `#${expectation.anchor}`);
      const { container } = renderDetail(
        "analysis",
        expectation.sale,
        expectation.publicDemo ?? false,
      );

      expect(sectionCurrent(expectation.tab)).toBe("true");
      expectActivePanel(container, expectation.tab);

      const target = expectation.target ? container.querySelector(`#${expectation.target}`) : null;
      if (!expectation.target) {
        expect(target).toBeNull();
        return;
      }

      expect(target).not.toBeNull();
      const details = screen.getByText(expectation.summary).closest("details");
      expect(details).not.toBeNull();
      expect(details?.contains(target)).toBe(true);
      expect(details?.open).toBe(true);
    },
  );

  it.each(["calculation", "why-this-ceiling"])(
    "lands #%s on the bid ceiling planner, with its detail opened",
    (anchor) => {
      window.history.replaceState(null, "", `#${anchor}`);
      const { container } = renderDetail("analysis", EXAMPLE_SALE_RECORDS.bordeaux.sale, false);

      expect(sectionCurrent("Prix et plafond")).toBe("true");
      const target = container.querySelector(`#${anchor}`);
      expect(target).not.toBeNull();
      // « Le calcul, étape par étape » est replié par défaut : l'ancre l'ouvre.
      expect(target?.closest("details:not([open])")).toBeNull();
      expect(screen.getByRole("heading", { name: "Votre enchère plafond" })).toBeTruthy();
    },
  );

  it("opens the documents disclosure when #documents targets « Pièces du dossier »", () => {
    window.history.replaceState(null, "", "#documents");
    const { container } = renderDetail("analysis");

    expect(sectionCurrent("pieces")).toBe("true");
    expectActivePanel(container, "pieces");

    const documents = container.querySelector<HTMLElement>("#documents");
    expect(documents).not.toBeNull();
    const details = documents?.querySelector("details");
    expect(details).not.toBeNull();
    expect(details?.open).toBe(true);
  });

  it("opens the budget detail for #budget-analysis when a tribunal valuation conflicts", () => {
    const conflictingSale: AuctionSale = {
      ...EXAMPLE_SALE_RECORDS.bordeaux.sale,
      property_type: "land",
      source_blocks: {
        ...(EXAMPLE_SALE_RECORDS.bordeaux.sale.source_blocks ?? {}),
        titre_detail: "Appartement T5 avec terrasse et garage",
      },
    };
    window.history.replaceState(null, "", "#budget-analysis");
    const { container } = renderDetail("analysis", conflictingSale, false);

    expect(sectionCurrent("Prix et plafond")).toBe("true");
    expectActivePanel(container, "estimation");

    const budget = container.querySelector<HTMLElement>("#budget");
    expect(budget).not.toBeNull();
    const details = budget?.closest("details");
    expect(details).not.toBeNull();
    expect(details?.open).toBe(true);
    expect(screen.queryByText("Ajuster les hypothèses")).toBeNull();
    expect(screen.queryByText("Simulateur d’enchère plafond chargé")).toBeNull();
  });

  it("resets to Aperçu when navigating to another same-type sale without a hash", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={client}>
        <AnalysisSaleDetailView
          sale={EXAMPLE_SALE_RECORDS.bordeaux.sale}
          marketEstimateOverride={EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate}
          publicDemo
        />
      </QueryClientProvider>,
    );

    selectTab("Prix et plafond");
    expectActivePanel(view.container, "estimation");
    window.history.replaceState(null, "", "/");

    view.rerender(
      <QueryClientProvider client={client}>
        <AnalysisSaleDetailView
          sale={EXAMPLE_SALE_RECORDS.nantes.sale}
          marketEstimateOverride={EXAMPLE_SALE_RECORDS.nantes.marketEstimate}
          publicDemo
        />
      </QueryClientProvider>,
    );

    expect(sectionCurrent("Aperçu")).toBe("true");
    expectActivePanel(view.container, "apercu");
  });

  it("loads a cadastral candidate only for an authenticated analysis", async () => {
    mocks.authUser = { id: "user-1" };
    mocks.fetchUrbanism.mockResolvedValue({
      cadastralParcels: [
        {
          parcelKey: "33063-AB-123",
          parcelId: "33063000AB0123",
          codeInsee: "33063",
          department: "33",
          city: "Bordeaux",
          section: "AB",
          parcelNumber: "123",
          surfaceM2: 480,
          centroidLat: 44.8378,
          centroidLng: -0.5792,
          matchKind: "point_intersection",
          confidence: 0.88,
          sourceApi: "API Carto Cadastre",
        },
      ],
      urbanPlanningSignals: [],
    });

    const live = renderDetail("analysis", EXAMPLE_SALE_RECORDS.bordeaux.sale, false);
    // L'urbanisme et le cadastre sont dans l'onglet Quartier.
    selectTab("Quartier");
    expect(await screen.findByText("Section AB n° 123")).toBeTruthy();
    expect(screen.getByText("Référence cadastrale à recouper")).toBeTruthy();
    expect(screen.getByText("Point géocodé · à recouper")).toBeTruthy();
    expect(mocks.fetchUrbanism).toHaveBeenCalledWith(EXAMPLE_SALE_RECORDS.bordeaux.sale.id);
    live.unmount();

    mocks.fetchUrbanism.mockClear();
    renderDetail("analysis", EXAMPLE_SALE_RECORDS.bordeaux.sale, true);
    selectTab("Quartier");
    expect(mocks.fetchUrbanism).not.toHaveBeenCalled();
  });

  it("loads the authorized AI review projection and masks blocked listing fields", async () => {
    mocks.authUser = { id: "user-1" };
    mocks.fetchFactReliabilities.mockResolvedValue({ facts: {}, source: "legacy" });

    renderDetail("analysis", EXAMPLE_SALE_RECORDS.bordeaux.sale, false, false, undefined, {
      projections: [
        {
          auction_sale_id: EXAMPLE_SALE_RECORDS.bordeaux.sale.id,
          field_key: "property.property_type",
          review_state: "unverified",
          citation_status: "unverified",
          is_publishable: false,
          source_name: "AGRASC",
          source_url: "https://example.test/source/1",
        },
      ],
    });

    expect(await screen.findAllByText(/Type de bien à confirmer/)).not.toHaveLength(0);
    expect(mocks.fetchAiReviewProjections).toHaveBeenCalledWith(
      EXAMPLE_SALE_RECORDS.bordeaux.sale.id,
    );
  });

  it("does not reuse a blocked city in the property title or photo alt text", async () => {
    mocks.authUser = { id: "user-1" };
    const projections: AiReviewProjectionReadModel[] = AI_REVIEW_FIELD_KEYS.map((fieldKey) => ({
      auction_sale_id: EXAMPLE_SALE_RECORDS.bordeaux.sale.id,
      field_key: fieldKey,
      review_state: fieldKey === "property.city" ? "unresolved" : "resolved",
      citation_status: fieldKey === "property.city" ? "not_required" : "verified",
      is_publishable: fieldKey !== "property.city",
      source_name: "AGRASC",
      source_url: "https://example.test/source/1",
    }));

    const { container } = render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <AnalysisSaleDetailView
          sale={EXAMPLE_SALE_RECORDS.bordeaux.sale}
          marketEstimateOverride={EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate}
          publicDemo={false}
          aiReviewProjections={projections}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("heading", { level: 1 }).textContent).not.toContain("Bordeaux");
    const line = screen.getByText(/localisation à confirmer/);
    expect(line.textContent).not.toContain("Bordeaux");
    expect(line.textContent).not.toContain("Gironde");
    selectTab("Quartier");
    const map = await screen.findByTestId("cadastral-map");
    expect(map.getAttribute("data-lat")).toBe(String(EXAMPLE_SALE_RECORDS.bordeaux.sale.latitude));
    expect(map.getAttribute("data-lng")).toBe(String(EXAMPLE_SALE_RECORDS.bordeaux.sale.longitude));
    // Le plan est dans le bloc replié « Urbanisme et cadastre » de la section 04.
    expect(map.closest("details")?.id).toBe("urbanism");
    expect(mocks.fetchUrbanism).not.toHaveBeenCalled();
    expect(
      [...container.querySelectorAll<HTMLImageElement>("img")].every(
        (image) => !image.alt.includes("Bordeaux"),
      ),
    ).toBe(true);
    await settleReads();
  });

  it("does not reinsert source-block visit dates when the sale date review is blocked", async () => {
    const sale = {
      ...EXAMPLE_SALE_RECORDS.bordeaux.sale,
      visit_dates: null,
      source_description: "Visite le 2 octobre 2026 à 14 heures.",
      description: "Visite le 2 octobre 2026 à 14 heures.",
      source_blocks: {
        ...(EXAMPLE_SALE_RECORDS.bordeaux.sale.source_blocks ?? {}),
        visites: "2026-10-02 à 14:00",
      },
    } as AuctionSale;
    const projections: AiReviewProjectionReadModel[] = AI_REVIEW_FIELD_KEYS.map((fieldKey) => ({
      auction_sale_id: sale.id,
      field_key: fieldKey,
      review_state: fieldKey === "sale.sale_date" ? "unresolved" : "resolved",
      citation_status: fieldKey === "sale.sale_date" ? "not_required" : "verified",
      is_publishable: fieldKey !== "sale.sale_date",
      source_name: "AGRASC",
      source_url: "https://example.test/source/1",
    }));

    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <AnalysisSaleDetailView
          sale={sale}
          marketEstimateOverride={EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate}
          publicDemo={false}
          aiReviewProjections={projections}
        />
      </QueryClientProvider>,
    );
    selectTab("Démarches");

    expect(screen.queryByText(/2 octobre 2026/)).toBeNull();
    expect(screen.getByText("Dates de visite non renseignées")).toBeTruthy();
    await settleReads();
  });

  it("keeps address-history caveats inside the Estimation detail", () => {
    const estimate = {
      ...EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate,
      comparableMode: "address_history" as const,
      sampleSize: 0,
      recentTransactions: [],
    };
    const { container } = renderDetail(
      "analysis",
      EXAMPLE_SALE_RECORDS.bordeaux.sale,
      true,
      false,
      estimate,
    );
    selectTab("Quartier");

    // Les références de marché sont montrées directement dans « Marché et comparables ».
    const market = container.querySelector("#market")!;
    expect(container.querySelector("section#marche")?.contains(market)).toBe(true);
    expect(market.closest("details")).toBeNull();
    expect(market.textContent).toContain("1 vente à cette adresse");
    expect(market.textContent).toContain("Historique des ventes à cette adresse");
    expect(market.textContent).toContain("lots différents");
    expect(market.textContent).toContain("Transactions DVF");
  });

  it("keeps aggregate market scope explicit inside the Estimation detail", () => {
    // Repli tel que le moteur le produit depuis le n° 50 : la médiane, sans aucune fourchette.
    const estimate = {
      ...EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate,
      comparableMode: "geographic_aggregate" as const,
      geographyLevel: "epci" as const,
      actionable: false,
      estimatedValueLowEur: null,
      estimatedValueHighEur: null,
      p10PricePerM2: null,
      p25PricePerM2: null,
      p75PricePerM2: null,
      p90PricePerM2: null,
      observedP25PricePerM2: null,
      observedP75PricePerM2: null,
      minPricePerM2: null,
      maxPricePerM2: null,
      predictionInterval: undefined,
      recentTransactions: [],
    };
    const { container } = renderDetail(
      "analysis",
      EXAMPLE_SALE_RECORDS.bordeaux.sale,
      true,
      false,
      estimate,
    );
    selectTab("Quartier");

    const market = container.querySelector("#market")!;
    expect(market.textContent).toContain("12 ventes de référence");
    expect(market.textContent).toContain("Échelle de l’intercommunalité");
    expect(market.textContent).not.toContain("Rayon de recherche");
    // Ni rayon ni période de recherche pour un repli : sa période n'est pas connue.
    expect(market.textContent).not.toContain("Période de recherche");
    expect(market.textContent).toContain("Pas de fourchette : trop peu de ventes comparables");
    expect(market.textContent).not.toContain("À compléter");
    const snapshot = container.querySelector('[aria-label="Repères de marché"]')!;
    expect(snapshot.textContent).toContain("Pas de fourchette : trop peu de ventes comparables");
    expect(snapshot.textContent).not.toContain("Références à compléter");
    expect(market.querySelector('[aria-label="Comparables de marché"]')).toBeNull();
    const text = (market.textContent ?? "").replace(/[\u00a0\u202f]/g, " ");
    expect(text).toMatch(
      /Médiane des ventes de l’intercommunalité : [\d ]+ €\/m² \(12 ventes\)\. Trop peu de ventes comparables pour donner une fourchette\./,
    );
    expect(text).not.toMatch(/€ – |zone retenue|la moitié des ventes/);
  });

  it("puts the date, venue and contact in Démarches", () => {
    const { container } = renderDetail("analysis");
    selectTab("Démarches");

    const practical = container.querySelector("#rendez-vous")!;
    expect(practical.textContent).toContain("Tribunal judiciaire de Bordeaux");
    expect(practical.textContent).toContain("Me Camille Durand");
    const hearingDay = new Intl.DateTimeFormat("fr-FR", {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "Europe/Paris",
    })
      .format(new Date(EXAMPLE_SALE_RECORDS.bordeaux.sale.sale_date!))
      // La fiche écrit « 1er » : la date de l'exemple suit le jour courant et peut tomber un 1er.
      .replace(/^1 /, "1er ");
    expect(practical.textContent).toContain(hearingDay);
    expect(practical.textContent).toContain("Visites");
  });

  it("exposes report export only in a real analysis Démarches panel", () => {
    const sale = EXAMPLE_SALE_RECORDS.bordeaux.sale;
    const live = renderDetail("analysis", sale, false);
    selectTab("Démarches");
    expect(screen.getByRole("button", { name: "Export PDF" }).getAttribute("data-sale-id")).toBe(
      sale.id,
    );
    live.unmount();

    window.history.replaceState(null, "", "/");
    renderDetail("analysis", sale, true);
    selectTab("Démarches");
    expect(screen.queryByRole("button", { name: "Export PDF" })).toBeNull();
  });

  it("shows « Mon plafond face au tribunal » under the planner only when the statistics are open", () => {
    mocks.authUser = { id: "user-1" };
    const sale = EXAMPLE_SALE_RECORDS.bordeaux.sale;

    const open = renderDetail("analysis", sale, false, true);
    selectTab("Prix et plafond");
    const section = screen.getByRole("region", { name: "Mon plafond face au tribunal" });
    expect(Number(section.getAttribute("data-ceiling"))).toBeGreaterThan(0);
    expect(section.closest("#calculation")).not.toBeNull();
    open.unmount();

    // Statistiques fermées (drapeau), démonstration publique ou visiteur : aucune requête, aucun bloc.
    window.history.replaceState(null, "", "/");
    const closed = renderDetail("analysis", sale, false, false);
    selectTab("Prix et plafond");
    expect(screen.queryByRole("region", { name: "Mon plafond face au tribunal" })).toBeNull();
    closed.unmount();

    window.history.replaceState(null, "", "/");
    renderDetail("analysis", sale, true, true);
    selectTab("Prix et plafond");
    expect(screen.queryByRole("region", { name: "Mon plafond face au tribunal" })).toBeNull();
  });

  it("shows « Mes questions pour l'avocat » in Démarches of a judicial sale, not in the public demo", () => {
    mocks.authUser = { id: "user-1" };
    const sale = EXAMPLE_SALE_RECORDS.bordeaux.sale;

    const live = renderDetail("analysis", sale, false);
    selectTab("Démarches");
    expect(screen.getByRole("region", { name: "Mes questions pour l’avocat" })).toBeTruthy();
    live.unmount();

    window.history.replaceState(null, "", "/");
    renderDetail("analysis", sale, true);
    selectTab("Démarches");
    expect(screen.queryByRole("region", { name: "Mes questions pour l’avocat" })).toBeNull();
  });

  it("lays out « Prix et plafond » : the three amounts, the scale, the visible hypotheses and the calculation", () => {
    renderDetail("analysis", EXAMPLE_SALE_RECORDS.bordeaux.sale, false);
    selectTab("Prix et plafond");
    const section = within(document.getElementById("prix")!);

    const trio = section.getByRole("region", { name: "Le prix" });
    expect(trio.textContent).toMatch(/Mise à prix.*Enchère plafond.*Valeur d’un bien libre/);
    expect(section.getByTestId("price-scale")).toBeTruthy();
    // Les hypothèses sont visibles d'emblée, sans ouvrir de panneau.
    for (const name of ["Votre projet", "Niveau de prudence", "Travaux"]) {
      expect(section.getByRole("radiogroup", { name })).toBeTruthy();
    }
    expect(section.getByRole("heading", { name: "Le calcul, étape par étape" })).toBeTruthy();
    expect(section.getByRole("heading", { name: "Votre plafond selon les travaux" })).toBeTruthy();
    // Le panneau de décision des ventes débloquées laisse place au trio et à la réglette.
    expect(section.queryByRole("link", { name: "Ajuster mes hypothèses" })).toBeNull();
  });

  it("turns the sticky summary into « Votre analyse » for Analyse, and keeps the locked one for Découverte", () => {
    const analysis = renderDetail("analysis", EXAMPLE_SALE_RECORDS.bordeaux.sale, false);
    const summary = screen.getByRole("region", { name: "Synthèse de la vente" });
    expect(within(summary).getByText("Votre analyse")).toBeTruthy();
    expect(within(summary).getByRole("link", { name: "Modifier les hypothèses" })).toBeTruthy();
    expect(summary.textContent).toMatch(/par rapport à la mise à prix|sous la mise à prix/);
    analysis.unmount();

    window.history.replaceState(null, "", "/");
    renderDetail("discovery");
    const locked = screen.getByRole("region", { name: "Synthèse de la vente" });
    expect(within(locked).queryByText("Votre analyse")).toBeNull();
  });

  it("recalculates the ceiling from the works pills of « Prix et plafond »", () => {
    renderDetail("analysis", EXAMPLE_SALE_RECORDS.bordeaux.sale, false);
    const trio = screen.getByRole("region", { name: "Le prix" });
    const before = trio.textContent;
    const works = within(screen.getByRole("radiogroup", { name: "Travaux" })).getAllByRole("radio");
    fireEvent.click(works[works.length - 1]);
    expect(works[works.length - 1].getAttribute("aria-checked")).toBe("true");
    expect(trio.textContent).not.toBe(before);
  });

  it("keeps the photo gallery action functional in the Aperçu panel", () => {
    renderDetail("analysis");
    fireEvent.click(screen.getByRole("button", { name: "Ouvrir la photo 1 sur 4" }));
    expect(screen.getByRole("dialog", { name: "Galerie photos" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Fermer les photos" }));
    expect(screen.queryByRole("dialog", { name: "Galerie photos" })).toBeNull();
  });

  it("keeps protected market and risk evidence out of discovery access", () => {
    const discovery = renderDetail("discovery");
    expect(screen.queryByText("Marché local")).toBeNull();
    expect(screen.queryByTestId("risk-proof")).toBeNull();
    expect(mocks.fetchMarket).not.toHaveBeenCalled();
    discovery.unmount();

    window.history.replaceState(null, "", "/");
    const analysis = renderDetail("analysis");
    expect(screen.getAllByTestId("risk-proof").length).toBeGreaterThan(0);
    selectTab("Quartier");
    expect(analysis.container.querySelector("#market")).not.toBeNull();
    // La valeur estimée mise en phrase, chiffres surlignés, en tête de « Marché et comparables ».
    expect(screen.getByTestId("market-sentence").textContent).toMatch(
      /^Valeur estimée à .+, d’après \d+ ventes? comparables? à moins de \d+ m/,
    );
  });

  it("never places the starting price against the value while the occupancy is under review", async () => {
    mocks.authUser = { id: "user-1" };
    // Le serveur juge l'écart montrable sur l'occupation brute (« libre ») ; la relecture IA la bloque.
    mocks.fetchValuePreview.mockResolvedValue({
      access: "full",
      available: true,
      lowEur: 215_000,
      highEur: 247_000,
      discountPct: 59,
      discountNotSignificant: false,
      startingPricePerM2: null,
      reliability: "forte",
      gapWithheld: null,
    });
    renderDetail(
      "analysis",
      { ...EXAMPLE_SALE_RECORDS.bordeaux.sale, occupancy_status: "vacant" },
      false,
      false,
      undefined,
      {
        projections: [
          {
            auction_sale_id: EXAMPLE_SALE_RECORDS.bordeaux.sale.id,
            field_key: "property.occupancy_status",
            review_state: "unresolved",
            citation_status: "not_required",
            is_publishable: false,
            source_name: "AGRASC",
            source_url: "https://example.test/source/1",
          },
        ],
      },
    );

    const reference = await screen.findByTestId("market-reference");
    await waitFor(() => expect(reference.textContent).toMatch(/215.000/));
    expect(within(reference).queryByRole("img")).toBeNull();
    expect(reference.textContent).toContain("Occupation du bien non précisée");
  });

  it("lists what to check in the listing for an implausible gap (N25)", async () => {
    mocks.authUser = { id: "user-1" };
    // Ce que `buildValuePreview` peut rendre pour cette vente : sous 9 m², la surface enregistrée
    // n'est pas celle de l'estimation, qui en présume une (4 pièces) ; d'où aucun prix au m². Une
    // mise à prix de 95 000 € pour une valeur de 330 000 à 380 000 € est un écart de plus de 70 %.
    mocks.fetchValuePreview.mockResolvedValue({
      access: "full",
      available: true,
      lowEur: 330_000,
      highEur: 380_000,
      discountPct: null,
      discountNotSignificant: true,
      startingPricePerM2: null,
      reliability: "forte",
      gapWithheld: null,
    });
    renderDetail(
      "analysis",
      {
        ...EXAMPLE_SALE_RECORDS.bordeaux.sale,
        occupancy_status: "vacant",
        property_type: "apartment",
        rooms_count: 4,
        app_surface_m2: 1.4,
        habitable_surface_m2: null,
        carrez_surface_m2: null,
      },
      false,
    );

    const notice = await screen.findByTestId("market-gap-plausibility");
    expect(notice.textContent).toContain(
      "Écart inhabituel entre la mise à prix et la valeur estimée : l’une ou l’autre peut reposer sur une donnée mal lue dans l’annonce (surface, lot ou type de bien).",
    );
    expect(notice.textContent).toContain(
      "Incohérences relevées automatiquement (liste non exhaustive) :",
    );
    expect(notice.textContent).toContain("Vérifiez ces données dans les pièces de la vente.");
    expect(notice.textContent?.replace(/\s/g, " ")).toContain(
      "surface de 1,4 m² pour un appartement de 4 pièces",
    );
    expect(screen.getByTestId("market-reference").textContent).not.toMatch(
      /non significatif|€\/m²/,
    );
  });

  it("lists the starting price per m² sent by the server first, for a commercial premises without any finding", async () => {
    mocks.authUser = { id: "user-1" };
    // 95 000 € sur les 120 m² enregistrés : le prix au m² que `buildValuePreview` renvoie.
    mocks.fetchValuePreview.mockResolvedValue({
      access: "full",
      available: true,
      lowEur: 330_000,
      highEur: 380_000,
      discountPct: null,
      discountNotSignificant: true,
      startingPricePerM2: 792,
      reliability: "forte",
      gapWithheld: null,
    });
    renderDetail(
      "analysis",
      {
        ...EXAMPLE_SALE_RECORDS.bordeaux.sale,
        occupancy_status: "vacant",
        title: "Local commercial",
        property_type: "commercial",
        rooms_count: null,
        app_surface_m2: 120,
        habitable_surface_m2: null,
        carrez_surface_m2: null,
      },
      false,
    );

    const notice = await screen.findByTestId("market-gap-plausibility");
    const list = within(notice).getByRole("list", {
      name: /^Incohérences relevées automatiquement/,
    });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent?.replace(/\s/g, " ")),
    ).toEqual(["mise à prix de 792 €/m², rapportée à la surface enregistrée sur la fiche"]);
    expect(screen.getByTestId("market-reference").textContent).not.toMatch(
      /non significatif|\d+ %/,
    );
  });

  it("drops the plausibility notice while the occupancy shown is not a known vacant property", async () => {
    mocks.authUser = { id: "user-1" };
    // Le serveur juge l'écart aberrant sur l'occupation brute (« libre ») ; la relecture IA la bloque,
    // et la fiche retient l'écart (`use-sale-price-summary`) : ni notice ni liste, ni prix au m².
    mocks.fetchValuePreview.mockResolvedValue({
      access: "full",
      available: true,
      lowEur: 330_000,
      highEur: 380_000,
      discountPct: null,
      discountNotSignificant: true,
      startingPricePerM2: 14_286,
      reliability: "forte",
      gapWithheld: null,
    });
    renderDetail(
      "analysis",
      {
        ...EXAMPLE_SALE_RECORDS.bordeaux.sale,
        occupancy_status: "vacant",
        property_type: "apartment",
        rooms_count: 4,
        app_surface_m2: 1.4,
        habitable_surface_m2: null,
        carrez_surface_m2: null,
      },
      false,
      false,
      undefined,
      {
        projections: [
          {
            auction_sale_id: EXAMPLE_SALE_RECORDS.bordeaux.sale.id,
            field_key: "property.occupancy_status",
            review_state: "unresolved",
            citation_status: "not_required",
            is_publishable: false,
            source_name: "AGRASC",
            source_url: "https://example.test/source/1",
          },
        ],
      },
    );

    const reference = await screen.findByTestId("market-reference");
    await waitFor(() => expect(reference.textContent).toMatch(/330.000/));
    expect(reference.textContent).toContain("Occupation du bien non précisée");
    expect(screen.queryByTestId("market-gap-plausibility")).toBeNull();
    expect(reference.textContent).not.toMatch(/Écart inhabituel|sous réserve|€\/m²/);
  });

  it.each([
    ["occupied", "Bien occupé"],
    [null, "Occupation non précisée"],
  ] as const)(
    "never places a free property's value against the starting price (occupancy %s)",
    (occupancy, reason) => {
      const sale = { ...EXAMPLE_SALE_RECORDS.bordeaux.sale, occupancy_status: occupancy };
      renderDetail("analysis", sale, false);
      selectTab("Prix et plafond");
      const trio = screen.getByRole("region", { name: "Le prix" });
      expect(trio.textContent).toContain("Valeur d’un bien libre comparable");
      expect(trio.textContent).toContain(
        `${reason} : cette valeur s’appuie sur des ventes de biens libres.`,
      );
      expect(trio.textContent).not.toContain("Valeur estimée");
      // La réglette garde la mise à prix et le plafond, sans la valeur ni sa fourchette.
      const scale = screen.getByTestId("price-scale");
      expect(scale.textContent).not.toMatch(/Valeur|Fourchette/);
      expect(within(scale).getByRole("img").getAttribute("aria-label")).not.toMatch(
        /valeur|fourchette/,
      );
      const summary = screen.getByRole("region", { name: "Synthèse de la vente" });
      // La tête « Votre analyse » ne met plus « · valeur estimée » à côté de la mise à prix.
      expect(summary.textContent).not.toMatch(/Mise à prix [^·]+· valeur estimée/);
    },
  );

  it("keeps « Valeur estimée » and its marker for a vacant property", () => {
    const sale = { ...EXAMPLE_SALE_RECORDS.bordeaux.sale, occupancy_status: "vacant" };
    renderDetail("analysis", sale, false);
    selectTab("Prix et plafond");
    const trio = screen.getByRole("region", { name: "Le prix" });
    expect(trio.textContent).toContain("Valeur estimée");
    expect(trio.textContent).toContain("d’après 12 ventes comparables");
    expect(within(screen.getByTestId("price-scale")).getByText("Valeur")).toBeTruthy();
  });

  it("shows the range only, without « d’après N ventes », below the public gate", () => {
    const thin = {
      ...EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate,
      sampleSize: 5,
      effectiveSampleSize: 3.4,
    };
    const sale = { ...EXAMPLE_SALE_RECORDS.bordeaux.sale, occupancy_status: "vacant" };
    renderDetail("analysis", sale, true, false, thin);
    selectTab("Prix et plafond");
    const trio = screen.getByRole("region", { name: "Le prix" });
    expect(trio.textContent).toMatch(/215.000.€.–.247.000.€/);
    expect(trio.textContent).not.toContain("d’après");
    expect(within(screen.getByTestId("price-scale")).queryByText("Valeur")).toBeNull();
    selectTab("Quartier");
    expect(screen.queryByTestId("market-sentence")).toBeNull();
  });

  it("says « des ventes comparables et un modèle statistique » for a hybrid estimate", () => {
    const hybrid = {
      ...EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate,
      engineKind: "hybrid_lightgbm" as const,
    };
    const sale = { ...EXAMPLE_SALE_RECORDS.bordeaux.sale, occupancy_status: "vacant" };
    renderDetail("analysis", sale, true, false, hybrid);
    selectTab("Prix et plafond");
    const trio = screen.getByRole("region", { name: "Le prix" });
    expect(trio.textContent).toContain("d’après des ventes comparables et un modèle statistique");
    expect(trio.textContent).not.toMatch(/d’après \d+ ventes/);
    selectTab("Quartier");
    expect(screen.getByTestId("market-sentence").textContent).toMatch(
      /^Valeur estimée à .+, d’après des ventes comparables et un modèle statistique\.$/,
    );
  });

  it("shows a free account the level of the gap only, never the range, a percentage nor a count", async () => {
    mocks.authUser = { id: "free-account" };
    mocks.fetchValuePreview.mockResolvedValue({
      access: "teaser",
      band: "under",
      comparables: { count: 12, radiusM: 500 },
    });
    // A vacant property: the level of the gap is situated, not withheld.
    const vacant = { ...EXAMPLE_SALE_RECORDS.bordeaux.sale, occupancy_status: "vacant" };
    const { container } = renderDetail("discovery", vacant, true, true);

    const reference = await screen.findByTestId("market-reference");
    expect(reference.textContent).toContain(
      "Mise à prix inférieure à la fourchette des ventes comparables",
    );
    selectTab("Prix et plafond");
    const trio = screen.getByRole("region", { name: "Le prix" });
    expect(trio.textContent).toContain("Repère marché");
    expect(trio.textContent).not.toContain("Valeur estimée");
    // Their number is not said before the sale is opened.
    expect(screen.queryByTestId("comparables-teaser")).toBeNull();
    expect(container.textContent).not.toContain("12 ventes comparables");
    // No range, no percentage of gap, anywhere on the page: the starting price is the only amount
    // next to a « Repère marché ».
    const text = (container.textContent ?? "").replace(/\s+/g, " ");
    // (The percentages of the deposit and of the overbid are rules of the sale, not a gap.)
    expect(text).not.toMatch(
      /\d+ % (sous|au-dessus)|sous la valeur estimée|Écart non significatif|Écart inhabituel/,
    );
    expect(text).not.toMatch(/€ – \d/);
    expect(text).not.toContain("Fourchette indicative");
    expect(screen.queryByTestId("market-gap-plausibility")).toBeNull();
    expect(screen.queryByRole("heading", { name: /Les comparables et les travaux/ })).toBeNull();

    selectTab("Travaux");
    expect(screen.getByRole("region", { name: "Travaux et état du bien" }).textContent).toContain(
      "Fermé pour cette vente.",
    );
    expect(screen.queryByText("Simulateur d’enchère plafond chargé")).toBeNull();
    selectTab("Statistiques");
    expect(
      screen.getByRole("region", { name: "Les statistiques du tribunal" }).textContent,
    ).toContain("Fermé pour cette vente.");
    expect(screen.queryByText("Statistiques du tribunal")).toBeNull();
    expect(mocks.fetchMarket).not.toHaveBeenCalled();
    expect(mocks.fetchAiReviewProjections).not.toHaveBeenCalled();
    expect(mocks.fetchFactReliabilities).not.toHaveBeenCalled();
  });

  it("shows no comparables line to a free account when their count is unknown", async () => {
    mocks.authUser = { id: "free-account" };
    mocks.fetchValuePreview.mockResolvedValue({ access: "teaser", band: null, comparables: null });
    renderDetail("discovery");
    selectTab("Prix et plafond");
    expect(await screen.findByText("Pas encore d’estimation")).toBeTruthy();
    expect(screen.queryByTestId("comparables-teaser")).toBeNull();
    expect(screen.queryByTestId("market-reference")).toBeNull();
  });

  it.each(["notary", "state", "unknown"] as const)(
    "keeps court-specific calculations out of %s sales",
    (venue) => {
      const sale = {
        ...EXAMPLE_SALE_RECORDS.bordeaux.sale,
        sale_venue_type: venue,
        sale_procedure: null,
        source_blocks: null,
      } as AuctionSale;
      const { container } = renderDetail("analysis", sale, false);
      expect(screen.queryByText("Chargement des statistiques du tribunal…")).toBeNull();
      selectTab("Prix et plafond");

      expect(screen.getByRole("heading", { name: "Prix et marché" })).toBeTruthy();
      expect(screen.queryByRole("link", { name: "Ajuster mes hypothèses" })).toBeNull();
      expect(container.querySelector("#calculation")).toBeNull();
    },
  );

  it.each([
    "statistiques",
    "tribunal-history",
    "stats-calendrier",
    "stats-adjudications",
    "stats-ventes",
    "stats-avocats",
    // Bloc chargé dans le pli : la cible elle-même.
    "stats-overview",
  ])("opens the tribunal statistics panel from #%s without loading it in Aperçu", (anchor) => {
    const fold = () => document.getElementById("statistiques") as HTMLDetailsElement | null;
    const initial = renderDetail("analysis", undefined, true, true);
    expect(screen.queryByText("Statistiques du tribunal")).toBeNull();
    // Les statistiques sont repliées sous leur titre, sans phrase de résumé.
    expect(fold()?.open).toBe(false);
    expect(fold()?.querySelector("summary")?.textContent).toBe("Les statistiques du tribunal");
    initial.unmount();
    window.history.replaceState(null, "", `#${anchor}`);
    const { container } = renderDetail("analysis", undefined, true, true);
    expectActivePanel(container, "statistiques");
    expect(sectionCurrent("Statistiques")).toBe("true");
    expect(screen.getByText("Statistiques du tribunal")).toBeTruthy();
    // L'ancre ouvre le pli (`revealAnchor`).
    expect(fold()?.open).toBe(true);
  });

  it.each(["analysis", "discovery"] as const)(
    "hides the tribunal statistics, their locked card and their preview while the flag is closed (%s)",
    (access) => {
      const { container } = renderDetail(access);

      expect(container.querySelector("#stats-overview")).toBeNull();
      expect(screen.queryByText("Chargement des statistiques du tribunal…")).toBeNull();
      expect(container.textContent).not.toContain(
        "Prix d’adjudication accessibles avec l’offre Analyse",
      );
      expect(container.textContent).not.toContain(
        "Les statistiques du tribunal avec l’offre Analyse",
      );
    },
  );

  it.each(["analysis", "discovery"] as const)(
    "falls back to Aperçu for a statistics deep link while the flag is closed (%s)",
    (access) => {
      window.history.replaceState(null, "", "#stats-adjudications");
      const { container } = renderDetail(access);

      expectActivePanel(container, "apercu");
      expect(screen.queryByText("Chargement des statistiques du tribunal…")).toBeNull();
      expect(screen.queryByText("Statistiques du tribunal")).toBeNull();
      expect(container.textContent).not.toContain(
        "Prix d’adjudication accessibles avec l’offre Analyse",
      );
    },
  );

  it.each(["notary", "state", "online", "unknown"] as const)(
    "falls back to Aperçu for a statistics deep link on a %s sale",
    (venue) => {
      window.history.replaceState(null, "", "#statistiques");
      const { container } = renderDetail("analysis", {
        ...EXAMPLE_SALE_RECORDS.bordeaux.sale,
        sale_venue_type: venue,
        sale_procedure: null,
        source_blocks: null,
      } as AuctionSale);
      expectActivePanel(container, "apercu");
      expect(screen.queryByText("Chargement des statistiques du tribunal…")).toBeNull();
      expect(screen.queryByText("Statistiques du tribunal")).toBeNull();
    },
  );

  it("keeps the announcement’s tribunal on a relocated sale and preserves price access", () => {
    const sale = { ...EXAMPLE_SALE_RECORDS.bordeaux.sale, city: "Paris" };
    const { container } = renderDetail("analysis", sale, false, true);
    selectTab("Statistiques");
    const statistics = container.querySelector("#stats-overview");
    expect(statistics?.getAttribute("data-sale-id")).toBe(sale.id);
    expect(statistics?.getAttribute("data-court-code")).toBe("tj-bordeaux");
    expect(statistics?.getAttribute("data-premium")).toBe("true");
  });

  it("preserves the no-photo and no-location states", () => {
    const { container } = renderDetail("discovery", {
      ...EXAMPLE_SALE_RECORDS.bordeaux.sale,
      media: [],
      latitude: null,
      longitude: null,
    });

    expect(screen.getByText("Visuel indisponible")).toBeTruthy();
    const location = container.querySelector("#localisation")!;
    expect(location.textContent).toContain("La carte sera disponible lorsque les coordonnées");
    expect(screen.queryByRole("button", { name: "Explorer le quartier" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Ouvrir la galerie/ })).toBeNull();
  });

  it("has no structural accessibility violations on the compact discovery page", async () => {
    const { container } = renderDetail("discovery");
    const result = await axe(container, { rules: { "color-contrast": { enabled: false } } });
    expect(
      result.violations.map((violation) => ({ id: violation.id, help: violation.help })),
    ).toEqual([]);
  });
});

/** The value preview of a sale whose data is open (Analyse, unlocked sale). */
const UNLOCKED_VALUE_PREVIEW = {
  available: true,
  lowEur: 215_000,
  highEur: 247_000,
  discountPct: 59,
  discountNotSignificant: false,
  startingPricePerM2: null,
  reliability: "forte",
  gapWithheld: null,
};

describe("the free unlock on the sale page", () => {
  const unlockStatus = (overrides: Partial<SaleUnlockStatus> = {}): SaleUnlockStatus => ({
    saleId: EXAMPLE_SALE_RECORDS.bordeaux.sale.id,
    unlocked: false,
    unlockable: true,
    analysisAccess: false,
    limit: 1,
    used: 0,
    remaining: 1,
    ...overrides,
  });

  function renderFree(
    status: SaleUnlockStatus | null,
    sale: AuctionSale = EXAMPLE_SALE_RECORDS.bordeaux.sale,
  ) {
    mocks.authUser = { id: "free-account" };
    mocks.fetchValuePreview.mockResolvedValue({ access: "teaser", band: null, comparables: null });
    return render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <FreeSaleDetailView sale={sale} adjudicationStatisticsEnabled unlockStatus={status} />
      </QueryClientProvider>,
    );
  }

  function renderUnlocked(
    sale: AuctionSale = EXAMPLE_SALE_RECORDS.bordeaux.sale,
    estimate: MarketEstimate = EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate,
  ) {
    mocks.authUser = { id: "free-account" };
    mocks.fetchAiReviewProjections.mockResolvedValue({ projections: [] });
    mocks.fetchFactReliabilities.mockResolvedValue({ facts: {}, source: "legacy" });
    // An unlocked sale receives the detailed estimate, as Analyse does for every sale.
    mocks.fetchMarket.mockResolvedValue({
      status: "ready",
      estimate,
      computedAt: "2026-10-12T08:00:00.000Z",
    });
    mocks.fetchValuePreview.mockResolvedValue({ access: "full", ...UNLOCKED_VALUE_PREVIEW });
    return render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <UnlockedSaleDetailView
          sale={sale}
          adjudicationStatisticsEnabled
          unlockStatus={unlockStatus({ unlocked: true })}
        />
      </QueryClientProvider>,
    );
  }

  it("offers the single unlock of the free account on a locked sale of a Découverte account", () => {
    renderFree(unlockStatus());

    expect(screen.getByRole("heading", { name: "Débloquer cette vente" })).toBeTruthy();
    expect(
      screen.getByText(
        "Votre déblocage gratuit est disponible : utilisez-le sur cette vente pour voir son analyse complète.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    ).toBeTruthy();
  });

  it("says before the unlock that partial rights leave no ceiling, without asking for a surface", async () => {
    renderFree(unlockStatus());
    expect(document.body.textContent).not.toContain(PARTIAL_RIGHTS_MENTION);
    cleanup();
    // « Mon dossier » est lu : la carte attend de savoir s'il porte une surface.
    mocks.favoriteDossier = { dossier: {} as FavoriteDossier };
    mocks.fetchValuePreview.mockReset();
    mocks.authUser = { id: "free-account" };
    mocks.fetchValuePreview.mockResolvedValue({
      access: "teaser",
      band: "partial_rights",
      comparables: null,
    });
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <FreeSaleDetailView
          sale={EXAMPLE_SALE_RECORDS.bordeaux.sale}
          adjudicationStatisticsEnabled
          unlockStatus={unlockStatus()}
        />
      </QueryClientProvider>,
    );
    await screen.findAllByText(MARKET_GAP_BAND_LABELS.partial_rights, { exact: false });
    fireEvent.click(
      screen.getByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    );
    const warning = screen.getByTestId("unlock-ceiling-gap").textContent;
    expect(warning).toContain(`Plafond non calculé : ${PARTIAL_RIGHTS_MENTION}.`);
    expect(warning).not.toMatch(/surface|compléter/);
  });

  it("avant le déblocage, un droit partiel lu par le serveur retire le rendement malgré une bande ancienne", async () => {
    const block = async (partialRights: boolean | null) => {
      mocks.authUser = { id: "free-account" };
      mocks.fetchValuePreview.mockReset();
      mocks.fetchValuePreview.mockResolvedValue({
        access: "teaser",
        band: "around",
        comparables: null,
      });
      render(
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <FreeSaleDetailView
            sale={{ ...EXAMPLE_SALE_RECORDS.bordeaux.sale, occupancy_status: "vacant" }}
            unlockStatus={unlockStatus()}
            rentReference={{
              rentPerM2: 15,
              lowPerM2: 12,
              highPerM2: 20,
              source: "anil_commune",
              reliability: "reliable",
              segment: "apt_all",
              communeCode: "33063",
              observations: 100,
              vintage: 2025,
              sourceUpdatedOn: "2025-12-11",
            }}
            partialRights={partialRights}
          />
        </QueryClientProvider>,
      );
      const text = (await screen.findByTestId("rental-market-block")).textContent!;
      cleanup();
      return text;
    };

    expect(await block(false)).toMatch(/Rendement brut à la mise à prix .*\d %/);
    const partial = await block(true);
    expect(partial).toContain(`non calculé, ${PARTIAL_RIGHTS_MENTION}`);
    expect(partial).not.toMatch(/\d %/);
    // Lecture en échec : ni rendement, ni motif.
    expect(await block(null)).not.toContain("Rendement brut");
  });

  it("keeps the credit on the card at the top: its own button, nothing in the hero, never a price", () => {
    mocks.checkoutOpen = true;
    mocks.unitPurchase = { label: "19 € TTC", amountCents: 1900 };
    renderFree(unlockStatus({ used: 1, remaining: 0, credits: 1 }));
    expect(
      screen.getByRole("button", { name: "Débloquer cette vente avec mon crédit" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("link", { name: "Débloquer cette vente avec mon crédit" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /Ouvrir cette vente pour/ })).toBeNull();
    expect(document.body.textContent).not.toContain("19 €");
    cleanup();

    renderFree(unlockStatus({ used: 1, remaining: 0 }));
    expect(
      screen.queryByRole("link", { name: "Débloquer cette vente avec mon crédit" }),
    ).toBeNull();
  });

  it("opens the calculation tab once the unlock succeeded, and keeps the confirmation", async () => {
    const saleId = EXAMPLE_SALE_RECORDS.bordeaux.sale.id;
    mocks.unlockSale.mockResolvedValue(unlockStatus({ unlocked: true, used: 1, remaining: 0 }));
    window.history.replaceState(null, "", "/");
    renderFree(unlockStatus());
    expect(sectionCurrent("Aperçu")).toBe("true");

    fireEvent.click(
      screen.getByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Confirmer le déblocage" }));

    await waitFor(() => expect(sectionCurrent("Prix et plafond")).toBe("true"));
    expect(mocks.unlockSale).toHaveBeenCalledWith(saleId);
    expect(window.location.hash).toBe("#calculation");
    // The confirmation of the unlock stays on the page.
    expect(
      screen.getAllByRole("status").some((node) => node.textContent === "Vente débloquée."),
    ).toBe(true);
    window.history.replaceState(null, "", "/");
  });

  const notarialSale = (conditions: Record<string, unknown> | null) =>
    ({
      ...EXAMPLE_SALE_RECORDS.bordeaux.sale,
      sale_venue_type: "notary",
      sale_legal_framework: "voluntary_notarial",
      sale_procedure: null,
      source_blocks: null,
      sale_conditions: conditions,
    }) as AuctionSale;

  it("promises both terms of the ceiling on a locked notarial sale, whose mode a Découverte account cannot read", () => {
    renderFree(unlockStatus(), notarialSale(null));

    expect(
      screen.getByText(/l’enchère plafond ou l’offre plafond, l’estimation détaillée/),
    ).toBeTruthy();
    // The hero teaser names both terms too.
    expect(
      screen.getAllByText("Enchère plafond ou offre plafond (simulation)").length,
    ).toBeGreaterThan(0);
  });

  it("promises no ceiling on an unlocked notarial sale whose mode stays unknown, and names the exact term once known", async () => {
    const unknown = renderUnlocked(notarialSale({}));
    expect(screen.getByText("Cette vente est débloquée")).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Voir mon/ })).toBeNull();
    expect(document.body.textContent).not.toContain("l’offre plafond");
    expect(document.body.textContent).not.toContain("simulation fondée sur des hypothèses");
    unknown.unmount();

    renderUnlocked(notarialSale({ procedure: "online_tender" }));
    expect(screen.getByRole("link", { name: "Voir mon offre plafond" })).toBeTruthy();
  });

  it("shows nothing about unlocking before the status is known, or to a visitor", () => {
    const pending = renderFree(null);
    expect(
      screen.queryByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    ).toBeNull();
    pending.unmount();

    mocks.authUser = null;
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <FreeSaleDetailView
          sale={EXAMPLE_SALE_RECORDS.bordeaux.sale}
          unlockStatus={unlockStatus()}
        />
      </QueryClientProvider>,
    );
    expect(
      screen.queryByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    ).toBeNull();
  });

  it("does not offer the unlock to an Analyse account", () => {
    mocks.authUser = { id: "analysis-account" };
    renderDetail("analysis", undefined, false);
    expect(
      screen.queryByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    ).toBeNull();
    expect(screen.queryByText("Cette vente est débloquée")).toBeNull();
    expect(screen.queryByText("Votre enchère plafond est débloquée")).toBeNull();
  });

  it("opens the market estimate, the bid ceiling and the statistics of an unlocked sale", async () => {
    const { container } = renderUnlocked();

    // A court sale with an open fee regime: the result first.
    expect(screen.getByText("Votre enchère plafond est débloquée")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    ).toBeNull();
    expect(mocks.fetchMarket).toHaveBeenCalledWith({
      saleId: EXAMPLE_SALE_RECORDS.bordeaux.sale.id,
    });

    selectTab("Prix et plafond");
    expect(await screen.findByRole("heading", { name: "Le calcul, étape par étape" })).toBeTruthy();
    expect(container.querySelector("#calculation")).not.toBeNull();

    selectTab("Statistiques");
    const statistics = container.querySelector("#stats-overview");
    expect(statistics?.getAttribute("data-sale-id")).toBe(EXAMPLE_SALE_RECORDS.bordeaux.sale.id);
    expect(statistics?.getAttribute("data-premium")).toBe("true");
    // The list of the other upcoming sales of the tribunal is not sent to an unlocked account.
    expect(statistics?.getAttribute("data-upcoming-listings")).toBe("false");
  });

  it("reads the forecast of the hearing of an unlocked sale, but never the reliability of the facts", () => {
    renderUnlocked();

    expect(mocks.fetchFactReliabilities).not.toHaveBeenCalled();
    selectTab("Prix et plafond");
    const summary = screen.getByText("Perspective d’adjudication");
    expect(mocks.forecast).toHaveBeenLastCalledWith(EXAMPLE_SALE_RECORDS.bordeaux.sale.id, false);
    fireEvent.click(summary);
    expect(mocks.forecast).toHaveBeenLastCalledWith(EXAMPLE_SALE_RECORDS.bordeaux.sale.id, true);
  });

  it("says a whole number of sales on an unlocked sale, never the effective sample (D4)", async () => {
    const sale = { ...EXAMPLE_SALE_RECORDS.bordeaux.sale, occupancy_status: "vacant" };
    renderUnlocked(sale, {
      ...EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate,
      sampleSize: 9,
      effectiveSampleSize: 5.3,
    });
    selectTab("Prix et plafond");
    const trio = await screen.findByRole("region", { name: "Le prix" });
    await waitFor(() => expect(trio.textContent).toContain("d’après 9 ventes comparables"));
    expect(document.body.textContent).not.toMatch(/5[.,]3 ventes/);
  });

  it("shows every block about an unlocked sale as for a subscriber, and keeps the workspace closed", async () => {
    const { container } = renderUnlocked();

    // Aperçu: the points read in the documents stay with Analyse (the unlocked view serves none), and
    // the block says so.
    expect(screen.queryByTestId("risk-proof")).toBeNull();
    expect(
      screen.getByText(/Les points relevés dans les pièces ne figurent pas dans cette liste\./),
    ).toBeTruthy();
    // Prix: the range of the value and the scale of the subscriber.
    selectTab("Prix et plafond");
    await waitFor(() => expect(screen.getByTestId("price-scale")).toBeTruthy());
    expect(screen.queryByRole("link", { name: "Ajuster mes hypothèses" })).toBeNull();
    // Marché et comparables: the detailed estimate, its comparables, urbanism and the land file.
    selectTab("Quartier");
    await waitFor(() => expect(container.querySelector("#market")).not.toBeNull());
    expect(screen.getByTestId("market-sentence")).toBeTruthy();
    const urbanism = screen.getByTestId("urbanism");
    expect(urbanism.getAttribute("data-structured")).toBe("true");
    // Forcing a new read of the official sources stays with the subscription.
    expect(urbanism.getAttribute("data-land-refresh")).toBe("false");
    // Travaux: the works of the listing instead of the preview of the offer.
    selectTab("Travaux");
    expect(
      screen.queryByRole("heading", {
        name: "Estimez vos travaux avec un déblocage ou l’offre Analyse",
      }),
    ).toBeNull();
    // Démarches: the report of this sale; the work file stays with the subscription.
    selectTab("Démarches");
    expect(screen.getByText("Conserver votre analyse")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Export PDF" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Ouvrir le dossier de travail" })).toBeNull();
    // The reliability of the facts and the tribunal's other upcoming sales stay closed.
    expect(mocks.fetchFactReliabilities).not.toHaveBeenCalled();
    selectTab("Statistiques");
    expect(container.querySelector("#stats-overview")?.getAttribute("data-upcoming-listings")).toBe(
      "false",
    );
  });

  it("keeps the land refresh and the workspace for the subscriber", () => {
    mocks.authUser = { id: "analysis-account" };
    renderDetail("analysis", EXAMPLE_SALE_RECORDS.bordeaux.sale, false);
    selectTab("Quartier");
    expect(screen.getByTestId("urbanism").getAttribute("data-land-refresh")).toBe("true");
  });

  it("reads the open value again once the sale is unlocked, instead of the cached level of gap", async () => {
    const sale = { ...EXAMPLE_SALE_RECORDS.bordeaux.sale, occupancy_status: "vacant" };
    mocks.authUser = { id: "free-account" };
    mocks.fetchAiReviewProjections.mockResolvedValue({ projections: [] });
    mocks.fetchFactReliabilities.mockResolvedValue({ facts: {}, source: "legacy" });
    mocks.fetchMarket.mockResolvedValue({
      status: "ready",
      estimate: EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate,
      computedAt: "2026-10-12T08:00:00.000Z",
    });
    mocks.fetchValuePreview
      .mockResolvedValueOnce({ access: "teaser", band: "under", comparables: null })
      .mockResolvedValue({ access: "full", ...UNLOCKED_VALUE_PREVIEW });
    mocks.unlockSale.mockResolvedValue(unlockStatus({ unlocked: true, used: 1, remaining: 0 }));
    // As the sale page does: once unlocked, the unlocked view replaces the free one.
    function SalePage() {
      const [unlocked, setUnlocked] = useState(false);
      return unlocked ? (
        <UnlockedSaleDetailView
          sale={sale}
          unlockStatus={unlockStatus({ unlocked: true, used: 1, remaining: 0 })}
          justUnlocked
        />
      ) : (
        <FreeSaleDetailView
          sale={sale}
          unlockStatus={unlockStatus()}
          onSaleUnlocked={() => setUnlocked(true)}
        />
      );
    }
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <SalePage />
      </QueryClientProvider>,
    );

    const before = await screen.findByTestId("market-reference");
    expect(before.getAttribute("data-band")).toBe("under");
    expect(mocks.fetchMarket).not.toHaveBeenCalled();

    fireEvent.click(
      screen.getByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Confirmer le déblocage" }));

    await waitFor(() =>
      expect(screen.getByTestId("market-reference").textContent).toMatch(/215.000/),
    );
    expect(mocks.fetchValuePreview).toHaveBeenCalledTimes(2);
    expect(mocks.fetchMarket).toHaveBeenCalled();
    window.history.replaceState(null, "", "/");
  });

  it("dit la clôture d'une vente ouverte plusieurs jours dans la barre mobile", async () => {
    mocks.authUser = { id: "user-1" };
    mocks.fetchAiReviewProjections.mockResolvedValue({ projections: [] });
    const { sale, marketEstimate } = EXAMPLE_SALE_RECORDS.bordeaux;
    const opens_at = "2099-12-21T13:00:00Z";
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <AnalysisSaleDetailView
          sale={
            {
              ...sale,
              sale_venue_type: "notary",
              sale_legal_framework: "voluntary_notarial",
              source_blocks: null,
              sale_date: opens_at,
              sale_procedure: { sale_window: { opens_at, closes_at: "2099-12-27T17:00:00Z" } },
              sale_conditions: { procedure: "notarial_auction", deposit_eur: 12_000 },
            } as AuctionSale
          }
          marketEstimateOverride={marketEstimate}
          adjudicationStatisticsEnabled={false}
          openFeeRegimes={["tribunal", "notary_auction", "notary_online"]}
        />
      </QueryClientProvider>,
    );
    const hero = document.querySelector<HTMLElement>("[data-hero-actions]")!;
    hero.getBoundingClientRect = () => ({ bottom: -40 }) as DOMRect;
    await waitFor(() => {
      fireEvent.scroll(window);
      expect(screen.getByTestId("mobile-action-bar").textContent).toMatch(
        /votre plafond · clôture le 27 déc. 2099/,
      );
    });
  });

  it("offers « Mon dossier » (free storage) to a signed-in account, with the ceiling of the calculator", async () => {
    renderUnlocked();

    const card = await screen.findByRole("region", { name: "Mon dossier" });
    // In « Démarches », no longer at the top of the main column.
    expect(stepOf(card)).toBe("demarches");
    // The unlocked sale opens the calculator: its result (once the estimate is in) is what the account can save.
    await waitFor(() =>
      expect(
        Number(screen.getByRole("region", { name: "Mon dossier" }).getAttribute("data-ceiling")),
      ).toBeGreaterThan(0),
    );
  });

  it("shows the same ceiling as computeSaleCeiling and as the saved report", async () => {
    mocks.authUser = { id: "user-1" };
    const { sale, marketEstimate } = EXAMPLE_SALE_RECORDS.bordeaux;
    renderDetail("analysis", sale, false, false, marketEstimate);

    const card = await screen.findByRole("region", { name: "Mon dossier" });
    expect(stepOf(card)).toBe("demarches");
    const onPage = Number(card.getAttribute("data-ceiling"));
    const shared = computeSaleCeiling({
      sale,
      estimate: marketEstimate,
      aiProjections: [],
      aiReviewStatus: "ready",
    });
    const report = buildCeilingSnapshot(sale, marketEstimate, {}, [...DEFAULT_OPEN_FEE_REGIMES]);

    expect(onPage).toBeGreaterThan(0);
    expect(shared.enabled).toBe(true);
    expect(onPage).toBe(shared.plan.maxBid);
    expect(report.maxBid).toBe(onPage);
  });

  it.each(["notary", "state"] as const)(
    "opens no ceiling on a %s sale whose mode is unknown, even when its regimes are listed as open",
    (venue) => {
      const sale = {
        ...EXAMPLE_SALE_RECORDS.bordeaux.sale,
        sale_venue_type: venue,
        sale_procedure: null,
        source_blocks: null,
        // No conditions: a notarial sale is neither a candle sale nor an interactive one for the page.
        sale_conditions: null,
      } as AuctionSale;
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      mocks.fetchAiReviewProjections.mockResolvedValue({ projections: [] });
      const { container } = render(
        <QueryClientProvider client={client}>
          <AnalysisSaleDetailView
            sale={sale}
            marketEstimateOverride={EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate}
            openFeeRegimes={["tribunal", "notary_auction", "notary_online", "state_auction"]}
          />
        </QueryClientProvider>,
      );
      selectTab("Prix et plafond");

      expect(screen.getByRole("heading", { name: "Prix et marché" })).toBeTruthy();
      expect(container.querySelector("#calculation")).toBeNull();
    },
  );

  it.each([
    ["notarial_auction", "Prix et enchère plafond", "Enchère plafond"],
    ["online_tender", "Prix et offre plafond", "Offre plafond"],
  ] as const)(
    "opens the ceiling of a notarial sale whose procedure is %s, with its own wording",
    (procedure, heading, term) => {
      const sale = {
        ...EXAMPLE_SALE_RECORDS.bordeaux.sale,
        sale_venue_type: "notary",
        sale_legal_framework: "voluntary_notarial",
        sale_procedure: null,
        source_blocks: null,
        sale_conditions: {
          procedure,
          ...(procedure === "online_tender"
            ? { negotiation_fee_rate: 0.045, negotiation_fee_payer: "ACQUEREUR" }
            : { deposit_eur: 12_000 }),
        },
      } as AuctionSale;
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      mocks.fetchAiReviewProjections.mockResolvedValue({ projections: [] });
      const { container } = render(
        <QueryClientProvider client={client}>
          <AnalysisSaleDetailView
            sale={sale}
            marketEstimateOverride={EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate}
          />
        </QueryClientProvider>,
      );
      selectTab("Prix et plafond");

      expect(screen.getByRole("heading", { name: heading })).toBeTruthy();
      expect(container.querySelector("#calculation")).not.toBeNull();
      expect(container.textContent).toContain(`${term} (simulation)`);
      // An interactive sale never speaks of an auction or an adjudication in its ceiling titles.
      if (procedure === "online_tender") {
        const titles = [...container.querySelectorAll("#calculation h2, #calculation h3")].map(
          (node) => node.textContent ?? "",
        );
        expect(titles.join(" | ")).not.toMatch(/ench[èe]re|adjudication/i);
      }
    },
  );

  it("closes the ceiling of a notarial sale when the server switch lists the tribunal only", () => {
    const sale = {
      ...EXAMPLE_SALE_RECORDS.bordeaux.sale,
      sale_venue_type: "notary",
      sale_legal_framework: "voluntary_notarial",
      sale_procedure: null,
      source_blocks: null,
      sale_conditions: { procedure: "online_tender" },
    } as AuctionSale;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mocks.fetchAiReviewProjections.mockResolvedValue({ projections: [] });
    const { container } = render(
      <QueryClientProvider client={client}>
        <AnalysisSaleDetailView
          sale={sale}
          marketEstimateOverride={EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate}
          openFeeRegimes={["tribunal"]}
        />
      </QueryClientProvider>,
    );
    selectTab("Prix et plafond");

    expect(screen.getByRole("heading", { name: "Prix et marché" })).toBeTruthy();
    expect(container.querySelector("#calculation")).toBeNull();
  });

  it("offers « Mon dossier » without any ceiling to a free account that has not unlocked the sale", async () => {
    renderFree(unlockStatus());

    const card = await screen.findByRole("region", { name: "Mon dossier" });
    expect(card.getAttribute("data-ceiling")).toBe("null");
    // In « Démarches », below the step bar, like for every signed-in account.
    expect(stepOf(card)).toBe("demarches");
    expect(screen.getAllByRole("region", { name: "Mon dossier", hidden: true })).toHaveLength(1);
  });

  it("opens the work dossier from « Mon dossier » for an Analyse account, with no « Préparer » disclosure left", async () => {
    mocks.authUser = { id: "user-1" };
    renderDetail("analysis", EXAMPLE_SALE_RECORDS.bordeaux.sale, false);

    const card = await screen.findByRole("region", { name: "Mon dossier" });
    expect(stepOf(card)).toBe("demarches");
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Ouvrir le dossier de travail" }));
    expect(screen.getByRole("dialog")).toBeTruthy();

    // Plus de seconde porte : le détail « Préparer le dossier de travail » a disparu de Démarches.
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: /Close|Fermer/ }),
    );
    selectTab("Démarches");
    expect(screen.queryByText("Préparer le dossier de travail")).toBeNull();
  });

  it("does not offer the work dossier to a free account", async () => {
    mocks.authUser = { id: "user-1" };
    renderDetail("discovery", EXAMPLE_SALE_RECORDS.bordeaux.sale, false);

    const card = await screen.findByRole("region", { name: "Mon dossier" });
    expect(stepOf(card)).toBe("demarches");
    expect(within(card).queryByRole("button", { name: "Ouvrir le dossier de travail" })).toBeNull();
  });

  it("opens the « Démarches » step of a free account that arrives on #mon-dossier (« Mon démarrage », phone)", async () => {
    phoneLayout();
    window.history.replaceState(null, "", `${saleDetailPath("sale-1")}#mon-dossier`);
    renderFree(unlockStatus());

    const card = await screen.findByRole("region", { name: "Mon dossier" });
    expect(sectionCurrent("Démarches")).toBe("true");
    expect(hiddenStepOf(card)).toBeNull();
  });

  it("opens the « Démarches » step on #mon-dossier before the card is there, then reaches it (phone)", async () => {
    phoneLayout();
    window.history.replaceState(null, "", `${saleDetailPath("sale-1")}#mon-dossier`);
    // La session n'est pas encore lue à l'arrivée : la carte n'existe pas.
    mocks.authLoading = true;
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // Un nouvel élément à chaque rendu : `useAuth` (simulé) est relu.
    const view = () => (
      <QueryClientProvider client={client}>
        <FreeSaleDetailView
          sale={EXAMPLE_SALE_RECORDS.bordeaux.sale}
          adjudicationStatisticsEnabled
          unlockStatus={unlockStatus()}
        />
      </QueryClientProvider>
    );
    const { rerender } = render(view());
    expect(screen.queryByRole("region", { name: "Mon dossier", hidden: true })).toBeNull();
    expect(sectionCurrent("Démarches")).toBe("true");

    mocks.authUser = { id: "free-account" };
    mocks.authLoading = false;
    mocks.fetchValuePreview.mockResolvedValue({ access: "teaser", band: null, comparables: null });
    rerender(view());
    const card = await screen.findByRole("region", { name: "Mon dossier" });
    expect(sectionCurrent("Démarches")).toBe("true");
    expect(hiddenStepOf(card)).toBeNull();
  });

  it.each([
    [
      "the unlock card (« Saisir la surface lue dans les pièces »)",
      "free",
      () => screen.getByRole("heading", { name: "Débloquer cette vente" }).parentElement!,
    ],
    [
      "the ceiling calculator (surface to enter)",
      "free",
      () => {
        selectTab("Prix et plafond");
        return document.querySelector<HTMLElement>("section#prix")!;
      },
    ],
    [
      "the « Votre analyse » panel (reminders)",
      "analysis",
      () => screen.getByRole("region", { name: "Synthèse de la vente" }),
    ],
  ] as const)(
    "opens the « Démarches » step from a #mon-dossier link of %s (phone)",
    async (_, account, origin) => {
      phoneLayout();
      if (account === "free") {
        renderFree(unlockStatus());
      } else {
        mocks.authUser = { id: "user-1" };
        renderDetail("analysis", EXAMPLE_SALE_RECORDS.bordeaux.sale, false);
      }
      const card = await screen.findByRole("region", { name: "Mon dossier", hidden: true });
      expect(hiddenStepOf(card)).toBe("demarches");
      const link = document.createElement("a");
      link.href = "#mon-dossier";
      link.textContent = "Mon dossier";
      origin().append(link);

      expect(fireEvent.click(link)).toBe(false);
      expect(window.location.hash).toBe("#mon-dossier");
      expect(sectionCurrent("Démarches")).toBe("true");
      expect(hiddenStepOf(card)).toBeNull();
      // Lien d'une étape désormais masquée : la carte prend le focus.
      if (stepOf(link)) expect(document.activeElement).toBe(card);
    },
  );

  it("does not show « Mon dossier » to a visitor", () => {
    renderDetail("discovery");
    expect(screen.queryByRole("region", { name: "Mon dossier" })).toBeNull();
  });

  it("states that the unlocked elements are neither legal nor financial advice", () => {
    renderUnlocked();
    expect(
      screen.getByText(/ne constituent ni un conseil juridique ni un conseil financier/),
    ).toBeTruthy();
    expect(screen.getByText(/l’enchère plafond est une simulation/)).toBeTruthy();
  });

  it("loads the market estimate of an unlocked notary sale for its market blocks, without ceiling", async () => {
    const { container } = renderUnlocked({
      ...EXAMPLE_SALE_RECORDS.bordeaux.sale,
      sale_venue_type: "notary",
      sale_procedure: null,
      source_blocks: null,
    } as AuctionSale);
    expect(mocks.fetchMarket).toHaveBeenCalled();
    expect(screen.queryByText("Chargement des statistiques du tribunal…")).toBeNull();
    selectTab("Prix et plafond");
    expect(container.querySelector("#calculation")).toBeNull();
    expect(screen.getByRole("heading", { name: "Prix et marché" })).toBeTruthy();
  });
});

describe("vente fermée d'un compte gratuit : un seul bloc d'ouverture", () => {
  const sale = EXAMPLE_SALE_RECORDS.bordeaux.sale;
  const spent = (overrides: Partial<SaleUnlockStatus> = {}): SaleUnlockStatus => ({
    saleId: sale.id,
    unlocked: false,
    unlockable: true,
    analysisAccess: false,
    limit: 1,
    used: 1,
    remaining: 0,
    ...overrides,
  });

  /** La barre du bas ne s'affiche qu'une fois la synthèse passée au-dessus de l'écran. */
  class PassedObserver {
    readonly root = null;
    readonly rootMargin = "";
    readonly thresholds = [];
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe(target: Element) {
      this.callback(
        [
          {
            target,
            isIntersecting: false,
            boundingClientRect: { top: -10 } as DOMRectReadOnly,
          } as IntersectionObserverEntry,
        ],
        this as unknown as IntersectionObserver,
      );
    }
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }

  function renderSpent(
    status: SaleUnlockStatus | null,
    purchaseReturn: "pending" | "delayed" | "credited" | null = null,
    shownSale: AuctionSale = sale,
  ) {
    mocks.authUser = { id: "free-account" };
    mocks.fetchValuePreview.mockResolvedValue({ access: "teaser", band: null, comparables: null });
    return render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <FreeSaleDetailView
          sale={shownSale}
          adjudicationStatisticsEnabled
          unlockStatus={status}
          purchaseReturn={purchaseReturn}
        />
      </QueryClientProvider>,
    );
  }

  function mobileAction(): HTMLElement | null {
    const bar = screen.queryByTestId("mobile-action-bar");
    return bar ? within(bar).queryByRole("link", { name: "Ouvrir cette vente" }) : null;
  }

  it("puts the card at the top, before the photos and the sections, as the only offer of the page", () => {
    mocks.checkoutOpen = true;
    mocks.unitPurchase = { label: "19 € TTC", amountCents: 1900 };
    const { container } = renderSpent(spent());

    const card = container.querySelector("#debloquer");
    expect(card).not.toBeNull();
    expect(card!.querySelector("h2")?.textContent).toBe("Chiffrer aussi cette vente");
    const toc = screen.getByRole("navigation", { name: "Sommaire de la fiche" });
    expect(card!.compareDocumentPosition(toc) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const summary = container.querySelector("[data-hero-actions]");
    expect(card!.compareDocumentPosition(summary!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // One button with the price, in the card; every closed block says so in one line.
    expect(screen.getAllByRole("button", { name: /Ouvrir cette vente pour/ })).toHaveLength(1);
    expect(
      card!.contains(screen.getByRole("button", { name: "Ouvrir cette vente pour 19 € TTC" })),
    ).toBe(true);
    const lines = screen.getAllByRole("link", { name: "Voir comment l’ouvrir" });
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) {
      expect(line.getAttribute("href")).toBe("#debloquer");
      expect(card!.contains(line)).toBe(false);
    }
    // No scattered invitation left outside the card.
    const outside = (container.textContent ?? "").replace(card!.textContent ?? "", "");
    expect(outside).not.toMatch(
      /débloquant cette vente|Découvrir l’offre Analyse|Acheter cette vente|19 €|pièces? au dossier/,
    );
    const heroAction = container.querySelector("[data-hero-actions] a");
    expect(heroAction?.getAttribute("href")).not.toBe("#debloquer");
  });

  it("during the payment return: no 19 € button, no « Voir comment l’ouvrir », no « Ouvrir cette vente » at the bottom", () => {
    mocks.checkoutOpen = true;
    mocks.unitPurchase = { label: "19 € TTC", amountCents: 1900 };
    vi.stubGlobal("IntersectionObserver", PassedObserver);
    try {
      for (const phase of ["pending", "delayed", "credited"] as const) {
        const view = renderSpent(spent(), phase);
        expect(screen.getByTestId("sale-purchase-return")).toBeTruthy();
        expect(screen.queryByRole("button", { name: /Ouvrir cette vente/ })).toBeNull();
        expect(screen.queryByRole("link", { name: "Voir comment l’ouvrir" })).toBeNull();
        expect(screen.getByTestId("mobile-action-bar")).toBeTruthy();
        expect(mobileAction()).toBeNull();
        expect(document.body.textContent).not.toContain("19 €");
        view.unmount();
      }
    } finally {
      vi.stubGlobal("IntersectionObserver", NeverIntersectingObserver);
    }
  });

  it("offers « Ouvrir cette vente » at the bottom only when the purchase or the subscription is open", () => {
    vi.stubGlobal("IntersectionObserver", PassedObserver);
    try {
      const cases: Array<[boolean | null, { label: string; amountCents: number } | null, boolean]> =
        [
          [true, { label: "19 € TTC", amountCents: 1900 }, true],
          [false, { label: "19 € TTC", amountCents: 1900 }, true],
          [true, null, true],
          [false, null, false],
          [null, null, false],
        ];
      for (const [open, purchase, shown] of cases) {
        mocks.checkoutOpen = open;
        mocks.unitPurchase = purchase;
        const view = renderSpent(spent());
        const action = mobileAction();
        if (shown) expect(action?.getAttribute("href")).toBe("#debloquer");
        else expect(action).toBeNull();
        view.unmount();
      }
    } finally {
      vi.stubGlobal("IntersectionObserver", NeverIntersectingObserver);
    }
  });

  it("follows the card at the bottom with the free unlock or the credit, whatever the offer", () => {
    vi.stubGlobal("IntersectionObserver", PassedObserver);
    try {
      const offers: Array<[string, () => void]> = [
        ["closed", () => ((mocks.checkoutOpen = false), (mocks.unitPurchase = null))],
        ["loading", () => (mocks.checkoutOpen = null)],
        ["error", () => (mocks.offerError = true)],
      ];
      const cases: Array<[SaleUnlockStatus, string]> = [
        // The label the bar had for these cases before the single card.
        [spent({ used: 0, remaining: 1 }), "Débloquer l’enchère plafond"],
        [spent({ credits: 1 }), "Débloquer cette vente avec mon crédit"],
      ];
      for (const [status, label] of cases) {
        for (const [offer, setOffer] of offers) {
          mocks.checkoutOpen = null;
          mocks.unitPurchase = null;
          mocks.offerError = false;
          setOffer();
          const view = renderSpent(status);
          const bar = screen.getByTestId("mobile-action-bar");
          expect(
            within(bar).getByRole("link", { name: label }).getAttribute("href"),
            `${label}, offre ${offer}`,
          ).toBe("#debloquer");
          // The lines of the closed blocks lead to the same card.
          expect(
            screen.getAllByRole("link", { name: "Voir comment l’ouvrir" }).length,
          ).toBeGreaterThan(0);
          view.unmount();
        }
      }
    } finally {
      vi.stubGlobal("IntersectionObserver", NeverIntersectingObserver);
    }
  });

  it("leads « Voir comment l’ouvrir » to the card without changing the step nor the address", () => {
    mocks.checkoutOpen = true;
    mocks.unitPurchase = { label: "19 € TTC", amountCents: 1900 };
    phoneLayout();
    const { container } = renderSpent(spent());
    const nav = screen.getByRole("navigation", { name: "Sommaire de la fiche" });
    const currentStep = () => nav.querySelector('[aria-current="step"]')?.getAttribute("href");

    // Une ligne fermée d'une étape masquée (sous 1024 px) : la carte est au-dessus des étapes.
    const line = screen
      .getAllByRole("link", { name: "Voir comment l’ouvrir", hidden: true })
      .find((link) => hiddenStepOf(link));
    expect(line).toBeTruthy();
    expect(fireEvent.click(line!)).toBe(false);

    expect(currentStep()).toBe("#bien");
    expect(window.location.hash).toBe("");
    expect(document.activeElement).toBe(container.querySelector("#debloquer #sale-unlock-title"));
  });

  it("links no closed block while the spent card has nothing to open (offer closed, read, unreadable)", () => {
    for (const setOffer of [
      () => ((mocks.checkoutOpen = false), (mocks.unitPurchase = null)),
      () => (mocks.checkoutOpen = null),
      () => (mocks.offerError = true),
    ]) {
      mocks.checkoutOpen = null;
      mocks.offerError = false;
      setOffer();
      const view = renderSpent(spent());
      expect(screen.queryByRole("link", { name: "Voir comment l’ouvrir" })).toBeNull();
      expect(screen.getAllByText(/Fermé pour cette vente\./).length).toBeGreaterThan(0);
      view.unmount();
    }
  });

  it("reads the offer once for the page, and hands it to the card", () => {
    mocks.checkoutOpen = true;
    mocks.unitPurchase = { label: "19 € TTC", amountCents: 1900 };
    for (const status of [spent(), spent({ used: 0, remaining: 1 })]) {
      mocks.offerReaders = 0;
      mocks.offerReads = [];
      const view = renderSpent(status);
      expect(mocks.offerReaders).toBe(1);
      expect(mocks.offerReads.every(Boolean)).toBe(true);
      view.unmount();
    }
    // Nothing the card could offer: the offer is not read at all.
    mocks.offerReads = [];
    const view = renderSpent(spent({ unlockable: false }));
    expect(mocks.offerReads.some(Boolean)).toBe(false);
    view.unmount();
  });

  it.each([
    ["annulée", { status: "cancelled" }],
    ["passée, fiche restée ouverte", { sale_date: "2020-01-15T10:00:00Z", sale_procedure: null }],
  ])("ne propose rien à ouvrir pour une vente %s", (_, values) => {
    mocks.checkoutOpen = true;
    mocks.unitPurchase = { label: "19 € TTC", amountCents: 1900 };
    vi.stubGlobal("IntersectionObserver", PassedObserver);
    const closed = { ...sale, source_blocks: null, ...values } as AuctionSale;
    for (const status of [spent({ used: 0, remaining: 1 }), spent({ credits: 1 }), spent()]) {
      const view = renderSpent(status, null, closed);
      expect(view.container.textContent).toContain(
        "Cette vente ne peut pas être débloquée pour le moment.",
      );
      expect(view.container.querySelector("#debloquer")).toBeNull();
      expect(view.container.querySelector('a[href="#debloquer"]')).toBeNull();
      expect(screen.queryByRole("button", { name: /Débloquer|Acheter/ })).toBeNull();
      view.unmount();
    }
  });

  it("retour de paiement sur une vente devenue passée : le message du paiement reste", () => {
    const past = { ...sale, sale_date: "2020-01-15T10:00:00Z", sale_procedure: null };
    for (const phase of ["pending", "delayed", "credited"] as const) {
      const view = renderSpent(spent(), phase, past as AuctionSale);
      expect(screen.getByTestId("sale-over-notice").textContent).toContain("Date de vente passée");
      expect(screen.getByTestId("sale-purchase-return")).toBeTruthy();
      expect(view.container.textContent).not.toContain("ne peut pas être débloquée");
      view.unmount();
    }
  });

  it("garde l'ouverture d'une vente reportée", () => {
    renderSpent(spent({ used: 0, remaining: 1 }), null, {
      ...sale,
      status: "postponed",
      postponed_new_date: null,
    } as AuctionSale);
    expect(
      screen.getByRole("button", { name: "Débloquer cette vente avec mon compte gratuit" }),
    ).toBeTruthy();
  });

  it("links no closed block to a card that cannot open the sale", () => {
    mocks.checkoutOpen = true;
    mocks.unitPurchase = { label: "19 € TTC", amountCents: 1900 };
    const { container } = renderSpent(spent({ unlockable: false }));
    expect(container.textContent).toContain(
      "Cette vente ne peut pas être débloquée pour le moment.",
    );
    expect(container.querySelector("#debloquer")).toBeNull();
    expect(screen.queryByRole("link", { name: "Voir comment l’ouvrir" })).toBeNull();
    expect(screen.getAllByText(/Fermé pour cette vente\./).length).toBeGreaterThan(0);
  });

  it("keeps the card of an unlocked sale at the start of the sections, the verdict at the top", () => {
    mocks.authUser = { id: "free-account" };
    mocks.fetchAiReviewProjections.mockResolvedValue({ projections: [] });
    mocks.fetchFactReliabilities.mockResolvedValue({ facts: {}, source: "legacy" });
    mocks.fetchMarket.mockReturnValue(new Promise(() => undefined));
    mocks.fetchValuePreview.mockReturnValue(new Promise(() => undefined));
    const { container } = render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <UnlockedSaleDetailView sale={sale} unlockStatus={spent({ unlocked: true })} />
      </QueryClientProvider>,
    );
    const card = container.querySelector("#debloquer");
    const summary = container.querySelector("[data-hero-actions]");
    expect(summary!.compareDocumentPosition(card!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Voir comment l’ouvrir" })).toBeNull();
  });
});

describe("barre du bas pendant les démarches : la première étape non faite de la liste", () => {
  const { sale, marketEstimate } = EXAMPLE_SALE_RECORDS.bordeaux;
  const NOTHING_DONE = { visite: false, pieces: false, avocat: false, garantie: false };
  const EVERYTHING_DONE = { visite: true, pieces: true, avocat: true, garantie: true };

  /** La barre du bas ne s'affiche qu'une fois la synthèse passée au-dessus de l'écran. */
  class PassedObserver {
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe(target: Element) {
      this.callback(
        [
          {
            target,
            isIntersecting: false,
            boundingClientRect: { top: -10 } as DOMRectReadOnly,
          } as IntersectionObserverEntry,
        ],
        this as unknown as IntersectionObserver,
      );
    }
    unobserve() {}
    disconnect() {}
  }

  function followed(overrides: Partial<FavoriteDossier> = {}) {
    return {
      dossier: {
        ...emptyFavoriteDossier(sale.id),
        followed: true,
        preparationSteps: NOTHING_DONE,
        ...overrides,
      },
    };
  }

  /** Vente débloquée d'un compte gratuit : ni carte de déblocage, ni mode « Mon dossier » d'Analyse. */
  function renderUnlockedSale() {
    mocks.authUser = { id: "free-account" };
    mocks.fetchAiReviewProjections.mockResolvedValue({ projections: [] });
    mocks.fetchFactReliabilities.mockResolvedValue({ facts: {}, source: "legacy" });
    mocks.fetchMarket.mockResolvedValue({
      status: "ready",
      estimate: marketEstimate,
      computedAt: "2026-10-12T08:00:00.000Z",
    });
    mocks.fetchValuePreview.mockResolvedValue({ access: "full", ...UNLOCKED_VALUE_PREVIEW });
    return render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <UnlockedSaleDetailView
          sale={sale}
          adjudicationStatisticsEnabled
          unlockStatus={{
            saleId: sale.id,
            unlocked: true,
            unlockable: true,
            analysisAccess: false,
            limit: 1,
            used: 1,
            remaining: 0,
          }}
        />
      </QueryClientProvider>,
    );
  }

  function barLink(): HTMLAnchorElement | null {
    const bar = screen.queryByTestId("mobile-action-bar");
    return bar ? within(bar).queryByRole<HTMLAnchorElement>("link") : null;
  }

  /** L'action de la barre une fois le dossier lu (les cases de la liste en sont le signe). */
  async function actionOnStep(step: "bien" | "Démarches") {
    // Une fiche tout juste débloquée (tests précédents) s'ouvre sur le prix : l'étape est choisie.
    selectTab(step === "bien" ? "Aperçu" : "Démarches");
    const link = await waitFor(() => barLink() ?? Promise.reject(new Error("no action")));
    return [link.textContent, link.getAttribute("href")];
  }

  function withPhoneBar(run: () => Promise<void>) {
    return async () => {
      phoneLayout();
      vi.stubGlobal("IntersectionObserver", PassedObserver);
      try {
        await run();
      } finally {
        vi.stubGlobal("IntersectionObserver", NeverIntersectingObserver);
      }
    };
  }

  it(
    "leads to the first step not done during the démarches only, then to the next one",
    withPhoneBar(async () => {
      mocks.favoriteDossier = followed({ preparationSteps: { ...NOTHING_DONE, visite: true } });
      renderUnlockedSale();
      await screen.findAllByRole("checkbox", { hidden: true });
      const hero = await actionOnStep("bien");
      expect(hero[0]).not.toBe("Consulter les pièces");

      // Le titre court de la ligne, qui tient dans la barre.
      expect(await actionOnStep("Démarches")).toEqual(["Consulter les pièces", "#pieces"]);
      // Hors des démarches, la barre reprend son action.
      expect(await actionOnStep("bien")).toEqual(hero);
    }),
  );

  it(
    "keeps its action until a first box is checked, then leads to the next step",
    withPhoneBar(async () => {
      const ceiling = { bidCeilingEur: 150_000, bidCeilingSavedAt: "2026-12-01T10:00:00Z" };
      // Un plafond enregistré seul ne suffit pas : aucune case n'est cochée.
      mocks.favoriteDossier = followed(ceiling);
      mocks.saveFavoriteDossier.mockResolvedValue(
        followed({ ...ceiling, preparationSteps: { ...NOTHING_DONE, visite: true } }),
      );
      renderUnlockedSale();
      await screen.findAllByRole("checkbox", { hidden: true });
      const hero = await actionOnStep("bien");
      expect(await actionOnStep("Démarches")).toEqual(hero);

      fireEvent.click(
        screen.getByRole("checkbox", {
          name: /^(Visiter le bien|Confirmer les visites).* : fait$/,
        }),
      );
      await waitFor(() => expect(barLink()?.textContent).toBe("Consulter les pièces"));
      expect(barLink()?.getAttribute("href")).toBe("#pieces");
    }),
  );

  it(
    "reads the box as checked at once, in the list and in the bar, and puts both back on failure",
    withPhoneBar(async () => {
      const ceiling = { bidCeilingEur: 150_000, bidCeilingSavedAt: "2026-12-01T10:00:00Z" };
      mocks.favoriteDossier = followed({
        ...ceiling,
        preparationSteps: { ...NOTHING_DONE, visite: true },
      });
      const pieces = () =>
        screen.getByRole<HTMLInputElement>("checkbox", {
          name: "Consulter les conditions et les pièces officielles : fait",
        });

      // Un enregistrement qui ne répond pas : la case et la barre ont déjà avancé.
      mocks.saveFavoriteDossier.mockReturnValue(new Promise(() => undefined));
      const slow = renderUnlockedSale();
      await screen.findAllByRole("checkbox", { hidden: true });
      expect(await actionOnStep("Démarches")).toEqual(["Consulter les pièces", "#pieces"]);
      fireEvent.click(pieces());
      // Le client de test n'a pas de fraîcheur : une relecture peut être en cours, que
      // l'enregistrement interrompt d'abord (quelques microtâches d'attente).
      await waitFor(() => expect(pieces().checked).toBe(true));
      expect(barLink()?.textContent).toBe("Mandater un avocat");
      slow.unmount();
      window.history.replaceState(null, "", "/");

      // Un enregistrement en échec : la case et la barre reviennent ensemble.
      let fail: (error: Error) => void = () => undefined;
      mocks.saveFavoriteDossier.mockReturnValue(new Promise((_, reject) => (fail = reject)));
      renderUnlockedSale();
      await screen.findAllByRole("checkbox", { hidden: true });
      expect(await actionOnStep("Démarches")).toEqual(["Consulter les pièces", "#pieces"]);
      fireEvent.click(pieces());
      await waitFor(() => expect(pieces().checked).toBe(true));
      expect(barLink()?.textContent).toBe("Mandater un avocat");
      act(() => fail(new Error("Enregistrement du dossier impossible")));
      await waitFor(() => expect(pieces().checked).toBe(false));
      expect(barLink()?.textContent).toBe("Consulter les pièces");
      expect(barLink()?.getAttribute("href")).toBe("#pieces");
    }),
  );

  it(
    "keeps its action when every step is done, without a followed sale or without the checkboxes",
    withPhoneBar(async () => {
      const cases: Array<[string, { dossier: FavoriteDossier }]> = [
        [
          "tout est fait",
          followed({
            preparationSteps: EVERYTHING_DONE,
            bidCeilingEur: 150_000,
            bidCeilingSavedAt: "2026-12-01T10:00:00Z",
          }),
        ],
        ["vente non suivie", { dossier: emptyFavoriteDossier(sale.id) }],
        ["colonne absente", followed({ preparationSteps: null })],
      ];
      for (const [label, dossier] of cases) {
        mocks.favoriteDossier = dossier;
        const view = renderUnlockedSale();
        await screen.findByRole("region", { name: "Préparer mon audience", hidden: true });
        const hero = await actionOnStep("bien");
        expect(await actionOnStep("Démarches"), label).toEqual(hero);
        view.unmount();
        window.history.replaceState(null, "", "/");
      }
    }),
  );

  it(
    "never replaces the opening of a closed sale",
    withPhoneBar(async () => {
      mocks.favoriteDossier = followed({ preparationSteps: { ...NOTHING_DONE, visite: true } });
      mocks.authUser = { id: "free-account" };
      mocks.fetchValuePreview.mockResolvedValue({
        access: "teaser",
        band: null,
        comparables: null,
      });
      render(
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <FreeSaleDetailView
            sale={sale}
            adjudicationStatisticsEnabled
            unlockStatus={{
              saleId: sale.id,
              unlocked: false,
              unlockable: true,
              analysisAccess: false,
              limit: 1,
              used: 0,
              remaining: 1,
            }}
          />
        </QueryClientProvider>,
      );
      await screen.findAllByRole("checkbox", { hidden: true });
      expect(await actionOnStep("Démarches")).toEqual([
        "Débloquer l’enchère plafond",
        "#debloquer",
      ]);
    }),
  );

  it(
    "never replaces « Mon dossier » of Analyse",
    withPhoneBar(async () => {
      mocks.favoriteDossier = followed({ preparationSteps: { ...NOTHING_DONE, visite: true } });
      mocks.authUser = { id: "user-1" };
      renderDetail("analysis", sale, false, false, marketEstimate);
      await screen.findAllByRole("checkbox", { hidden: true });
      selectTab("Démarches");
      const bar = await screen.findByTestId("mobile-action-bar");
      await waitFor(() =>
        expect(within(bar).getByRole("button", { name: "Mon dossier" })).toBeTruthy(),
      );
      expect(within(bar).queryByRole("link")).toBeNull();
    }),
  );
});

describe("titre de la fiche hors de son en-tête : photos, galerie, partage, dossier exporté", () => {
  // Titre stocké qui redit la surface : il ne doit sortir nulle part.
  const sale: AuctionSale = {
    ...EXAMPLE_SALE_RECORDS.bordeaux.sale,
    title: "Appartement 45 m²",
    property_type: "apartment",
    app_surface_m2: 45,
    habitable_surface_m2: 45,
    carrez_surface_m2: null,
    city: "Lormont",
    starting_price_eur: 92_000,
  };

  afterEach(() => {
    Reflect.deleteProperty(window.navigator, "share");
  });

  it.each([
    ["property.habitable_surface_m2", /45\s?m²/, "Appartement à Lormont"],
    ["property.property_type", /Appartement/, "Type de bien à confirmer à Lormont"],
    ["property.city", /Lormont/, "Appartement de 45 m² · Localisation à confirmer"],
    ["sale.starting_price_eur", /92\s?000/, "Appartement de 45 m² à Lormont"],
  ] as const)("n'y met jamais un champ retenu (%s)", async (field, value, expected) => {
    mocks.authUser = { id: "user-1" };
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, "share", { configurable: true, value: share });
    const { container } = render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <AnalysisSaleDetailView
          sale={sale}
          marketEstimateOverride={EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate}
          publicDemo={false}
          aiReviewProjections={[
            {
              auction_sale_id: sale.id,
              field_key: field,
              review_state: "unresolved",
              citation_status: "not_required",
              is_publishable: false,
              source_name: "AGRASC",
              source_url: "https://example.test/source/1",
            },
          ]}
        />
      </QueryClientProvider>,
    );

    const photos = [...container.querySelectorAll("img")]
      .map((image) => image.alt)
      .filter((alt) => alt.startsWith("Photo"));
    const carousel = container.querySelector('[aria-roledescription="carrousel"]');
    fireEvent.click(screen.getAllByRole("button", { name: "Ouvrir la galerie photos" })[0]!);
    const gallery = screen.getByRole("dialog", { name: "Galerie photos" });
    const galleryWords = [
      gallery.querySelector("h2")?.textContent ?? "",
      ...[...gallery.querySelectorAll("img")].map((image) => image.alt),
    ];
    fireEvent.click(within(gallery).getByRole("button", { name: "Fermer les photos" }));
    fireEvent.click(screen.getByRole("button", { name: "Partager cette annonce" }));
    await waitFor(() => expect(share).toHaveBeenCalledOnce());
    const card = await screen.findByRole("region", { name: "Mon dossier" });
    fireEvent.click(within(card).getByRole("button", { name: "Ouvrir le dossier de travail" }));
    const workspace = await screen.findByRole("region", { name: "Dossier de travail" });

    expect(photos.length).toBeGreaterThan(0);
    expect(photos[0]).toBe(`Photo principale de ${expected}`);
    expect(carousel?.getAttribute("aria-label")).toBe(`Photos de ${expected}`);
    expect(galleryWords[0]).toBe(expected);
    expect(share.mock.calls[0]?.[0]?.title).toBe(expected);
    expect(workspace.getAttribute("data-sale-title")).toBe(expected);
    for (const words of [
      ...photos,
      carousel?.getAttribute("aria-label") ?? "",
      ...galleryWords,
      share.mock.calls[0]?.[0]?.title ?? "",
      workspace.getAttribute("data-sale-title") ?? "",
    ]) {
      expect(words).not.toMatch(value);
    }
    await settleReads();
  });

  /** Une ligne de relecture qui retient le champ. */
  const heldRow = (fieldKey: string) => ({
    auction_sale_id: sale.id,
    field_key: fieldKey,
    review_state: "unresolved" as const,
    citation_status: "not_required" as const,
    is_publishable: false,
    source_name: "AGRASC",
    source_url: "https://example.test/source/1",
  });

  it("ne déduit rien du titre stocké « Studio » quand le type est retenu (ni surface présumée)", async () => {
    mocks.authUser = { id: "user-1" };
    const { container } = render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <AnalysisSaleDetailView
          sale={{
            ...sale,
            title: "Studio",
            app_surface_m2: null,
            habitable_surface_m2: null,
            carrez_surface_m2: null,
            land_surface_m2: null,
            rooms_count: null,
          }}
          marketEstimateOverride={EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate}
          publicDemo={false}
          aiReviewProjections={[heldRow("property.property_type")]}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain(
      "Type de bien à confirmer à Lormont",
    );
    expect(container.textContent).not.toMatch(/20\s?m²|studio/i);
    await settleReads();
  });

  it("titre la fiche sans type ni commune quand les deux sont retenus", async () => {
    mocks.authUser = { id: "user-1" };
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, "share", { configurable: true, value: share });
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <AnalysisSaleDetailView
          sale={sale}
          marketEstimateOverride={EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate}
          publicDemo={false}
          aiReviewProjections={[heldRow("property.property_type"), heldRow("property.city")]}
        />
      </QueryClientProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Partager cette annonce" }));
    await waitFor(() => expect(share).toHaveBeenCalledOnce());
    expect(share.mock.calls[0]?.[0]?.title).toBe("Type de bien à confirmer");
    await settleReads();
  });

  it("titre « Type de bien à confirmer » un type contredit par le titre de la source", async () => {
    mocks.authUser = { id: "user-1" };
    const share = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window.navigator, "share", { configurable: true, value: share });
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <AnalysisSaleDetailView
          sale={{
            ...sale,
            property_type: "land",
            app_surface_m2: 600,
            source_blocks: { titre_detail: "Maison d'habitation" },
          }}
          marketEstimateOverride={EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate}
          publicDemo={false}
          aiReviewProjections={[]}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("heading", { level: 1 }).textContent).toContain(
      "Type de bien à confirmer à Lormont",
    );
    fireEvent.click(screen.getByRole("button", { name: "Partager cette annonce" }));
    await waitFor(() => expect(share).toHaveBeenCalledOnce());
    expect(share.mock.calls[0]?.[0]?.title).toBe("Type de bien à confirmer à Lormont");
    await settleReads();
  });

  it("nomme la commune de la même façon dans le titre et le fil d'Ariane", async () => {
    mocks.authUser = { id: "user-1" };
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <AnalysisSaleDetailView
          sale={{ ...sale, city: "Aix-En-Provence" }}
          marketEstimateOverride={EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate}
          publicDemo={false}
          aiReviewProjections={[]}
        />
      </QueryClientProvider>,
    );

    const trail = screen.getByRole("navigation", { name: "Fil d’Ariane" });
    expect(trail.querySelector('[aria-current="page"]')?.textContent).toBe("Aix-en-Provence");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toMatch(
      /Appartement de 45\sm² à Aix-en-Provence/,
    );
    await settleReads();
  });

  it.each(["   ", "-"])("n'ajoute au fil d'Ariane aucune commune vide (%j)", async (city) => {
    mocks.authUser = { id: "user-1" };
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <AnalysisSaleDetailView
          sale={{ ...sale, city }}
          marketEstimateOverride={EXAMPLE_SALE_RECORDS.bordeaux.marketEstimate}
          publicDemo={false}
          aiReviewProjections={[]}
        />
      </QueryClientProvider>,
    );

    const trail = screen.getByRole("navigation", { name: "Fil d’Ariane" });
    expect(trail.querySelector('[aria-current="page"]')).toBeNull();
    expect(trail.querySelectorAll("li")).toHaveLength(2);
    await settleReads();
  });
});

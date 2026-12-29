"use client";

import { Fragment, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import dynamic from "next/dynamic";
import { listingSaleStatus } from "@/lib/listing-evidence";
import { useAuth } from "@/hooks/use-auth";
import { SaleUnlockPanel } from "@/components/sale-detail/SaleUnlockPanel";
export { SaleAutoUnlockNotice } from "@/components/sale-detail/SaleAutoUnlockNotice"; // pour `sale-detail-page.tsx`
import type { SalePurchaseReturnPhase } from "@/components/sale-detail/use-sale-unlock-purchase-return";
import { useInvestorProfile } from "@/hooks/use-investor-profile";
import { useSalePepite } from "@/hooks/use-sale-pepite";
import {
  UNLOCK_CALL_TO_ACTION_LABEL,
  saleUnlockOpening,
  saleUnlockPanelChoice,
  type SaleUnlockResult,
  type SaleUnlockStatus,
} from "@/lib/sale-unlocks";
import { UNLOCK_CREDIT_CALL_TO_ACTION_LABEL } from "@/lib/sale-unlock-purchase-texts";
import { isPersistedSale } from "@/lib/example-sale-identity";
import { buildTribunalPilot } from "@/lib/professional-pilot-tribunal";
import { buildNotaryPilot } from "@/lib/professional-pilot-notary";
import { buildStatePilot } from "@/lib/professional-pilot-state";
import {
  ListingOverview,
  type CeilingWording,
  type OverviewAction,
  SaleDetailHeading,
  saleDetailTitle,
} from "@/components/sale-detail/SaleListing";
import { FavoriteButton } from "@/components/FavoriteButton";
import { MarketReference } from "@/components/sale-detail/MarketReference";
import { MobileActionBar } from "@/components/sale-detail/MobileActionBar";
import { Terme } from "@/components/ceiling/Terme";
import { loginPathWithRedirect, saleDetailPath } from "@/lib/navigation";
import {
  ClosedForSaleProvider,
  UNLOCK_PANEL_ID,
} from "@/components/sale-detail/UnlockCallToAction";
import { useSaleUnlockPurchaseOffer } from "@/hooks/use-sale-unlock-purchase-offer";
import type { WorksBreakdownItem } from "@/lib/works-breakdown";
import type { FinancingDraft, FinancingResult } from "@/components/sale-detail/FinancingSimulator";
import type { ListingRentalDraft } from "@/components/sale-detail/ListingRental";
import { SaleDetailToc } from "@/components/sale-detail/SaleDetailToc";
import { SaleDetailStep } from "@/components/sale-detail/SaleDetailLayout";
import { useSaleDossier } from "@/components/sale-detail/use-sale-dossier";
import {
  nextPreparationStep,
  preparationState,
  preparationSteps,
} from "@/components/sale-detail/SalePreparationSteps";
import layoutStyles from "@/components/sale-detail/SaleDetailLayout.module.css";
import listingStyles from "@/components/sale-detail/SaleListing.module.css";
import {
  fetchPrecomputedMarketEstimate,
  fetchSaleAiReviewProjections,
  fetchSaleFactReliabilities,
} from "@/lib/client-api";
import type { MarketEstimate } from "@/lib/market.server";
import { isDetailedMarketEstimate } from "@/lib/market-estimate-ceiling";
import {
  computeAcquisitionCosts,
  estimateWorksBudget,
  type WorksScenarioKey,
} from "@/lib/profitability";
import { ceilingTermsFor, feeRegimeKeysForVenue, type FeeRegimeKey } from "@/lib/fee-regime";
import {
  assessSaleCeilingInputs,
  computeSaleCeiling,
  withEnteredSurface,
} from "@/lib/sale-ceiling";
import { investorProfileFinancingDraft, investorProfileToChoices } from "@/lib/investor-profile";
import { acceptsEnteredBuiltSurface, getSaleSurface } from "@/lib/surface";
import { SaleHearingSlot } from "@/components/sale-detail/SaleHearingSlot";
import { SaleVerdict } from "@/components/sale-detail/SaleVerdict";
import { SaleOverNotice } from "@/components/sale-detail/SaleOverNotice";
import { useDocumentReading } from "@/components/sale-detail/DocumentReadingSection";
import { AnalysisLead, hypothesesSummary } from "@/components/sale-detail/SaleAnalysisPanel";
import type { HousingTension } from "@/lib/housing-tension";
import type { RentReference } from "@/lib/rent-reference";
import { limitCeilingChoices, type CeilingUserChoices } from "@/lib/bid-ceiling-defaults";
import { ceilingGap, unlockCeilingGap, valueGapReason } from "@/lib/bid-ceiling-gaps";
import { PARTIAL_RIGHTS_BAND } from "@/lib/market-gap-band";
import {
  choicesWithoutWorksBreakdown,
  choicesWithWorksBreakdown,
  useCeilingChoices,
} from "@/components/ceiling/use-ceiling-choices";
import {
  getSaleProcedure,
  saleHasVerifiedTribunal,
  saleIsTribunalVenue,
} from "@/lib/sale-procedure";
import { buildReportRentalScenario } from "@/lib/report-simulation";
import {
  getAiReviewFieldResult,
  type AiReviewProjectionReadModel,
  type AiReviewRequestStatus,
} from "@/lib/ai-review-guard";
import type { AuctionSale } from "@/lib/types";
import { formatDate, formatShortDate } from "@/lib/format";
import { postponedSaleDay, saleClosesAt, saleDateIsStale } from "@/lib/sale-window";
import { userMessage } from "@/lib/user-messages";
import * as queryKeys from "@/lib/query-keys";
import { PropertyIdentity } from "@/components/sale-detail/SaleDetailPropertyIdentity";
import { ProfessionalPilotLauncher } from "@/components/ProfessionalPilotLauncher";
import { financingReference } from "@/components/sale-detail/FinancingReference";
import { SaleDetailLandSection } from "@/components/sale-detail/SaleDetailLandSection";
import { SaleDetailMarketSection } from "@/components/sale-detail/SaleDetailMarketSection";
import { SaleDetailPiecesSection } from "@/components/sale-detail/SaleDetailPiecesSection";
import { SaleDetailPriceSection } from "@/components/sale-detail/SaleDetailPriceSection";
import { SaleDetailPropertySection } from "@/components/sale-detail/SaleDetailPropertySection";
import { SaleDetailStepsSection } from "@/components/sale-detail/SaleDetailStepsSection";
import { SaleDetailTopbar } from "@/components/sale-detail/SaleDetailTopbar";
import { SaleDetailWorksFinancingSection } from "@/components/sale-detail/SaleDetailWorksFinancingSection";
import { useSaleDetailAnchors } from "@/components/sale-detail/use-sale-detail-anchors";
import {
  SALE_DETAIL_STEPS,
  type SaleDetailSection,
} from "@/components/sale-detail/sale-detail-anchors";
import { useSalePriceSummary } from "@/components/sale-detail/use-sale-price-summary";
import { saleOverNotice } from "@/lib/sale-over-notice";
import { leaseMentionSources } from "@/lib/lease-mention";
import { saleTimeZone } from "@/lib/sale-timezone";

// « Mon dossier » gratuit (point 68) : chargé à la demande, hors du JavaScript initial de la fiche.
const SaleFileCard = dynamic(
  () => import("@/components/sale-detail/SaleFileCard").then((module) => module.SaleFileCard),
  { loading: () => null },
);
// Dossier du panneau « Votre analyse », changements de la vente et « Enregistrer ce plafond » (offre
// Analyse) : chargés à la demande avec « Mon dossier » (même morceau), hors du JavaScript initial.
const DossierActions = dynamic(
  () => import("@/components/sale-detail/SaleFileCard").then((module) => module.DossierActions),
  { loading: () => null },
);
const SaleFollowChanges = dynamic(
  () => import("@/components/sale-detail/SaleFileCard").then((module) => module.SaleFollowChanges),
  { loading: () => null },
);
const SaveCeilingButton = dynamic(
  () => import("@/components/sale-detail/SaleFileCard").then((module) => module.SaveCeilingButton),
  { loading: () => null },
);

/**
 * What the account reads: the free view, a sale unlocked with « déblocage du compte gratuit » (the
 * sale rows are open, and the bid ceiling, document reading, sale history, tribunal statistics and
 * official documents with them), or the full Analyse view.
 */
type SaleDetailAccess = "discovery" | "unlocked" | "analysis";

type SaleDetailProps = {
  sale: AuctionSale;
  marketEstimateOverride?: MarketEstimate | null;
  returnTo?: string;
  /** Libellé du lien de retour ; absent : il suit la page d'origine (voir `salesReturnLabel`). */
  backLabel?: string;
  publicDemo?: boolean;
  /** Choix de départ de l'enchère plafond (annonce exemple) ; ceux du visiteur passent devant. */
  defaultCeilingChoices?: CeilingUserChoices;
  adjudicationStatisticsEnabled?: boolean;
  /** Sous la synthèse du haut de page (annonce exemple : le bouton d'inscription). */
  summaryFooter?: ReactNode;
  /**
   * Bandeau en tête du contenu, sous la pilule de navigation (annonce exemple : « Exemple fictif »).
   * Placé avant la page, il passait sous l'en-tête fixe (repasse design n° 3).
   */
  topNotice?: ReactNode;
  /**
   * Fee regimes whose bid ceiling is open (server switch `CEILING_FEE_REGIMES_OPEN`, see
   * `parseOpenFeeRegimes`). Absent: every regime whose rules are defined (the tribunal is always open).
   */
  openFeeRegimes?: readonly FeeRegimeKey[];
  /** Référence de loyer de la vente (carte ANIL à la commune), résolue par le serveur ; `null` : repli départemental. */
  rentReference?: RentReference | null;
  /** Zonage « zone tendue » de la commune, lu par le serveur ; `null` : inconnu. */
  housingTension?: HousingTension | null;
  /**
   * L'annonce mentionne un droit partiel, lu par le serveur ; `null` : lecture en échec, le rendement est
   * caché sans motif. Absent (annonce exemple) : aucune mention.
   */
  partialRights?: boolean | null;
  aiReviewProjections?: readonly AiReviewProjectionReadModel[] | null;
  /**
   * Repère « Pépite » déjà lu par le serveur avec la fiche publique (`preview.pepite`, vrai
   * seulement pour une pépite) : la liste de toutes les pépites n'est alors pas relue côté client.
   */
  pepiteKnown?: boolean;
  /** Where the account stands this month; drives the « Débloquer cette vente » panel. */
  unlockStatus?: SaleUnlockStatus | null;
  /** The sale was unlocked on this page a moment ago: the result takes the focus. */
  justUnlocked?: boolean;
  onSaleUnlocked?: (result: SaleUnlockResult) => void;
  /** The account state changed elsewhere: `status` is the new one; without it, read it again. */
  onUnlockStatusStale?: (status?: SaleUnlockStatus) => void;
  /** Back from the payment of this sale: what the server has confirmed so far. */
  purchaseReturn?: SalePurchaseReturnPhase;
};

export function AnalysisSaleDetailView({
  sale,
  marketEstimateOverride = null,
  returnTo = "/sales",
  backLabel,
  publicDemo = false,
  defaultCeilingChoices,
  adjudicationStatisticsEnabled = false,
  summaryFooter,
  topNotice,
  openFeeRegimes,
  rentReference = null,
  housingTension = null,
  partialRights,
  aiReviewProjections = null,
  pepiteKnown,
}: SaleDetailProps) {
  return (
    <SimplifiedSaleDetailView
      key={sale.id}
      sale={sale}
      marketEstimateOverride={marketEstimateOverride}
      returnTo={returnTo}
      backLabel={backLabel}
      publicDemo={publicDemo}
      defaultCeilingChoices={defaultCeilingChoices}
      adjudicationStatisticsEnabled={adjudicationStatisticsEnabled}
      summaryFooter={summaryFooter}
      topNotice={topNotice}
      openFeeRegimes={openFeeRegimes}
      rentReference={rentReference}
      housingTension={housingTension}
      partialRights={partialRights}
      aiReviewProjections={aiReviewProjections}
      pepiteKnown={pepiteKnown}
      access="analysis"
    />
  );
}

export function FreeSaleDetailView({
  sale,
  returnTo = "/sales",
  adjudicationStatisticsEnabled = false,
  openFeeRegimes,
  rentReference = null,
  housingTension = null,
  partialRights,
  aiReviewProjections = null,
  unlockStatus = null,
  justUnlocked = false,
  onSaleUnlocked,
  onUnlockStatusStale,
  purchaseReturn = null,
  pepiteKnown,
}: SaleDetailProps) {
  return (
    <SimplifiedSaleDetailView
      key={sale.id}
      sale={sale}
      returnTo={returnTo}
      adjudicationStatisticsEnabled={adjudicationStatisticsEnabled}
      openFeeRegimes={openFeeRegimes}
      rentReference={rentReference}
      housingTension={housingTension}
      partialRights={partialRights}
      aiReviewProjections={aiReviewProjections}
      unlockStatus={unlockStatus}
      justUnlocked={justUnlocked}
      onSaleUnlocked={onSaleUnlocked}
      onUnlockStatusStale={onUnlockStatusStale}
      purchaseReturn={purchaseReturn}
      pepiteKnown={pepiteKnown}
      access="discovery"
    />
  );
}

/** A Découverte account reading a sale it unlocked (« déblocage du compte gratuit »). */
export function UnlockedSaleDetailView({
  sale,
  returnTo = "/sales",
  adjudicationStatisticsEnabled = false,
  openFeeRegimes,
  rentReference = null,
  housingTension = null,
  partialRights,
  aiReviewProjections = null,
  unlockStatus = null,
  justUnlocked = false,
  pepiteKnown,
}: SaleDetailProps) {
  return (
    <SimplifiedSaleDetailView
      key={sale.id}
      sale={sale}
      returnTo={returnTo}
      adjudicationStatisticsEnabled={adjudicationStatisticsEnabled}
      openFeeRegimes={openFeeRegimes}
      rentReference={rentReference}
      housingTension={housingTension}
      partialRights={partialRights}
      aiReviewProjections={aiReviewProjections}
      unlockStatus={unlockStatus}
      justUnlocked={justUnlocked}
      pepiteKnown={pepiteKnown}
      access="unlocked"
    />
  );
}

function SimplifiedSaleDetailView(props: SaleDetailProps & { access: SaleDetailAccess }) {
  const { user } = useAuth();
  return <SaleDetailWorkspace key={`${user?.id ?? "guest-demo"}:${props.sale.id}`} {...props} />;
}

function SaleDetailWorkspace({
  sale,
  marketEstimateOverride = null,
  returnTo,
  backLabel,
  publicDemo = false,
  defaultCeilingChoices,
  adjudicationStatisticsEnabled = false,
  summaryFooter,
  topNotice,
  openFeeRegimes,
  rentReference = null,
  housingTension = null,
  partialRights: serverPartialRights,
  aiReviewProjections = null,
  unlockStatus = null,
  justUnlocked = false,
  onSaleUnlocked,
  onUnlockStatusStale,
  purchaseReturn = null,
  pepiteKnown,
  access,
}: SaleDetailProps & { access: SaleDetailAccess }) {
  const [financingDraft, setFinancingDraft] = useState<FinancingDraft | null>(null);
  const [financingResult, setFinancingResult] = useState<FinancingResult | null>(null);
  const [rentalDraft, setRentalDraft] = useState<ListingRentalDraft | null>(null);
  const { user, loading: authLoading } = useAuth();
  // Profil d'investisseur du compte (n° 93) : les hypothèses de départ du plafond de chaque vente,
  // que le visiteur modifie ensuite vente par vente.
  const investor = useInvestorProfile(user?.id);
  const profileChoices = useMemo(() => {
    // Une surface estimée (20 m² d'un studio sans surface publiée) ne sert jamais à chiffrer les
    // travaux du profil : on ne multiplie pas par une surface inventée.
    const surface = getSaleSurface(sale);
    return investorProfileToChoices(investor.profile, {
      surfaceM2: surface.estimated ? null : surface.value,
    });
  }, [investor.profile, sale]);
  const profileFinancingDraft = useMemo(
    () => investorProfileFinancingDraft(investor.profile),
    [investor.profile],
  );
  const ceilingChoices = useCeilingChoices(
    user?.id ?? "guest-demo",
    sale.id,
    defaultCeilingChoices,
    profileChoices,
  );
  // Everything about THIS sale is open (Analyse, or a sale this free account unlocked): the
  // estimate and its comparables, the works, urbanism, the land file, the hearing forecast, the
  // report. What only the subscription opens stays on `access === "analysis"`: the workspace and
  // the multi-sale file, the reliability of the facts, the tribunal's upcoming listings, sharing a
  // report by link, forcing a new read of the land file, anything about other sales.
  const fullData = access !== "discovery";
  // Repère « Pépite » : sa présence (liste publique, lue une fois) et ses critères ; le détail avec le montant
  // seulement pour une fiche dont les lignes sont ouvertes (Analyse, vente débloquée), la route vérifie le droit.
  const pepite = useSalePepite({
    saleId: sale.id,
    view: fullData ? "detail" : "criteria",
    userKey: user?.id ?? "guest-demo",
    known: pepiteKnown,
    enabled: !publicDemo && !authLoading,
  });
  const aiReviewQuery = useQuery({
    queryKey: queryKeys.saleAiReview(sale.id, user?.id ?? "anonymous"),
    queryFn: () => fetchSaleAiReviewProjections(sale.id),
    enabled: Boolean(
      fullData && user && !publicDemo && !authLoading && aiReviewProjections == null,
    ),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const aiReviewStatus: AiReviewRequestStatus =
    access === "discovery"
      ? "disabled"
      : aiReviewProjections !== null
        ? "ready"
        : !user || publicDemo || authLoading
          ? "disabled"
          : aiReviewQuery.isError
            ? "error"
            : aiReviewQuery.data
              ? "ready"
              : "loading";
  const resolvedAiReviewProjections = fullData
    ? (aiReviewProjections ?? aiReviewQuery.data?.projections ?? null)
    : null;
  // Les gardes du plafond (conflit de valorisation, champs bloqués par la relecture IA, surface,
  // régime de frais) : `computeSaleCeiling` s'appuie sur le même résultat plus bas.
  const listingCeilingInputs = useMemo(
    () =>
      assessSaleCeilingInputs({
        sale,
        aiProjections: resolvedAiReviewProjections,
        aiReviewStatus,
        regimes: openFeeRegimes,
      }),
    [aiReviewStatus, openFeeRegimes, resolvedAiReviewProjections, sale],
  );
  // « Mon dossier » (la carte et les cases de la liste des étapes) : tout compte connecté, hors démo.
  const fileCardShown = Boolean(user) && !publicDemo;
  // « Surface lue dans les pièces » (« Mon dossier ») : quand l'annonce ne publie pas la surface
  // bâtie, celle que le compte a saisie sert à SON plafond. Même requête (même clé) que la carte.
  const enteredSurfaceAccepted =
    Boolean(user) &&
    !publicDemo &&
    isPersistedSale(sale) &&
    !listingCeilingInputs.blocked.critical &&
    acceptsEnteredBuiltSurface(listingCeilingInputs.displaySale);
  // Lue aussi pour l'étape suivante de la barre du bas : mêmes conditions que la carte, qui fait la
  // même requête (aucune de plus), et mêmes cases cochées que la liste, dès le clic.
  const { query: dossierQuery } = useSaleDossier(sale.id, { enabled: fileCardShown });
  const enteredSurfaceM2 = enteredSurfaceAccepted
    ? (dossierQuery.data?.dossier.userSurfaceM2 ?? null)
    : null;
  const ceilingInputs = useMemo(
    () => withEnteredSurface(listingCeilingInputs, enteredSurfaceM2),
    [enteredSurfaceM2, listingCeilingInputs],
  );
  const surfaceEnteredByUser = ceilingInputs.surfaceEnteredByUser === true;
  const { displaySale, valuationConflict, surface } = ceilingInputs;
  const priceBlocked = ceilingInputs.blocked.price;
  const propertyTypeBlocked = ceilingInputs.blocked.propertyType;
  const criticalAnalysisInputsBlocked = ceilingInputs.blocked.critical;
  // Mise à prix affichée (en-tête, « Le bien », case « Le prix », réglette, historique) : aucune
  // pendant la vérification du prix.
  const startingPrice =
    priceBlocked || !((displaySale.starting_price_eur ?? 0) > 0)
      ? null
      : displaySale.starting_price_eur!;
  const factReliabilityQuery = useQuery({
    queryKey: queryKeys.saleFactReliability(sale.id, user?.id ?? "anonymous"),
    queryFn: () => fetchSaleFactReliabilities(sale.id),
    // The reliability of the listing facts is an Analyse read: an unlocked sale does not open it.
    enabled: Boolean(access === "analysis" && user && !publicDemo && !authLoading),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const factReliabilities =
    access === "analysis" ? (factReliabilityQuery.data?.facts ?? null) : null;
  // Propre au tribunal : statistiques du tribunal, blocs des démarches, questions à l'avocat.
  const isTribunalSale = saleIsTribunalVenue(sale);
  // Ce qui décide du plafond : le régime de frais de la vente, quand son calcul est ouvert (le
  // tribunal aujourd'hui). Pas de régime, pas de plafond.
  const feeRegime = ceilingInputs.regime;
  const ceilingOpen = feeRegime != null;
  // Avant le déblocage (compte Découverte), les conditions d'une vente notariale ne sont pas lues :
  // on ne sait pas si la vente est à la bougie ou interactive. Le déblocage est promis dès qu'un des
  // régimes de ce type de vente est ouvert, avec les deux termes possibles.
  const venueCeilingTerms = ceilingTermsFor(
    feeRegimeKeysForVenue(getSaleProcedure(sale).venueType, openFeeRegimes),
  );
  const ceilingPromised = ceilingOpen || (access === "discovery" && venueCeilingTerms != null);
  // Une vente débloquée dont le mode reste inconnu (conditions illisibles) n'a pas de plafond : on ne
  // le promet plus, seul le compte qui n'a pas encore débloqué la vente reçoit les deux termes possibles.
  const ceilingTerms = feeRegime?.labels ?? (access === "discovery" ? venueCeilingTerms : null);
  // « Surface lue dans les pièces » dans « Mon dossier » : seulement quand elle peut servir au plafond.
  const surfaceEntryOpen = enteredSurfaceAccepted && ceilingPromised;
  // Vente reportée, annulée ou passée : la tête et le bloc du plafond le disent.
  const overNotice = saleOverNotice(displaySale, { ceiling: fullData && ceilingOpen });
  const nothingToPrepare = overNotice?.closed === true;
  // Bien annoncé libre, bail cité dans l'annonce ou une pièce : dit, sans toucher au calcul. La lecture
  // des pièces est la requête de la section « Pièces » (même clé).
  const { data: reading } = useDocumentReading({
    saleId: sale.id,
    enabled: fullData && !publicDemo && !authLoading && Boolean(user),
    access,
    userKey: user?.id ?? null,
  });
  const leaseSources = useMemo(
    () => leaseMentionSources(displaySale, reading?.access === "full" ? reading.points : []),
    [displaySale, reading],
  );
  // Action principale de la synthèse et du bloc « À vérifier » : le calcul du plafond quand il est
  // possible, sinon les rendez-vous et contacts du dossier.
  const preparation = nothingToPrepare
    ? { href: "#rendez-vous", label: "Rendez-vous et contacts" }
    : ceilingOpen
      ? {
          href:
            fullData && !valuationConflict && !criticalAnalysisInputsBlocked
              ? "#calculation"
              : "#rendez-vous",
          label: feeRegime.labels.planner.prepareLabel,
        }
      : { href: "#rendez-vous", label: "Préparer ma démarche" };
  // Les statistiques des tribunaux restent fermées tant que le drapeau l'est : ni l'onglet, ni
  // son aperçu verrouillé, ni les ancres qui y mènent.
  const statisticsAvailable = isTribunalSale && adjudicationStatisticsEnabled;
  const budgetTarget =
    fullData && ceilingOpen && !valuationConflict ? "calculation" : fullData ? "budget" : "summary";
  const hasVerifiedTribunal = saleHasVerifiedTribunal(sale);
  const venueType = getSaleProcedure(sale).venueType;
  // Le dossier de travail (offre Analyse) existe pour les ventes au tribunal, chez le notaire et
  // domaniales ; « Mon dossier » en est l'unique porte.
  const workspaceAvailable =
    access === "analysis" &&
    !publicDemo &&
    (venueType === "tribunal" || venueType === "notary" || venueType === "state");
  const marketQuery = useQuery({
    queryKey: queryKeys.precomputedMarketEstimate(sale.id, user?.id, access),
    queryFn: () => fetchPrecomputedMarketEstimate({ saleId: sale.id }),
    // The market estimate feeds the bid ceiling (judicial sales) and the market blocks.
    enabled:
      fullData &&
      marketEstimateOverride == null &&
      !valuationConflict &&
      !criticalAnalysisInputsBlocked,
    staleTime: 24 * 60 * 60_000,
    refetchInterval: (query) =>
      query.state.data?.status === "queued" && !query.state.data.estimate ? 15_000 : false,
  });
  // Surface saisie par le compte : la valeur du plafond est recalculée sur elle par le serveur (rien
  // n'est stocké). Les blocs de marché détaillés gardent l'estimation de l'annonce.
  const enteredSurfaceMarketQuery = useQuery({
    queryKey: queryKeys.enteredSurfaceMarketEstimate(sale.id, user?.id, enteredSurfaceM2 ?? 0),
    queryFn: () => fetchPrecomputedMarketEstimate({ saleId: sale.id, enteredSurface: true }),
    enabled:
      fullData &&
      surfaceEnteredByUser &&
      marketEstimateOverride == null &&
      !valuationConflict &&
      !criticalAnalysisInputsBlocked,
    staleTime: 24 * 60 * 60_000,
    retry: false,
  });
  const ceilingMarketQuery = surfaceEnteredByUser ? enteredSurfaceMarketQuery : marketQuery;
  const listingMarketEstimate =
    !fullData || valuationConflict || criticalAnalysisInputsBlocked
      ? null
      : (marketEstimateOverride ?? marketQuery.data?.estimate ?? null);
  // What the ceiling reads: the whole estimate (Analyse) or its ceiling projection (unlock).
  const marketEstimate =
    !fullData || valuationConflict || criticalAnalysisInputsBlocked
      ? null
      : (marketEstimateOverride ??
        (surfaceEnteredByUser
          ? (enteredSurfaceMarketQuery.data?.estimate ?? null)
          : (marketQuery.data?.estimate ?? null)));
  // The detailed blocks (range, references, comparables).
  const detailedMarketEstimate =
    fullData && isDetailedMarketEstimate(listingMarketEstimate) ? listingMarketEstimate : null;
  // Hypothèses et plan du plafond : la chaîne de `computeSaleCeiling`, la même que celle du rapport.
  const ceiling = useMemo(
    () =>
      computeSaleCeiling({
        assessed: ceilingInputs,
        estimate: marketEstimate,
        fullData,
        rentReference,
        choices: ceilingChoices.choices,
      }),
    [ceilingChoices.choices, ceilingInputs, fullData, marketEstimate, rentReference],
  );
  const { enabled: ceilingEnabled, hypotheses: ceilingHypotheses, plan: ceilingPlan } = ceiling;
  // Le vocabulaire du plafond de cette vente (« offre plafond », « première offre possible »…), pour
  // le haut de page et le panneau de prix.
  const ceilingWording: CeilingWording | null = feeRegime
    ? {
        label: feeRegime.labels.ceilingSimulationLabel,
        byOffers: feeRegime.labels.byOffers,
      }
    : venueCeilingTerms
      ? { label: venueCeilingTerms.ceilingSimulationLabel }
      : null;
  const marketPending = ceilingMarketQuery.isLoading && marketEstimate == null;
  const marketLoading = marketQuery.isLoading && marketEstimate == null;
  // L'annonce mentionne un droit partiel : pas d'estimation, donc pas de plafond, sauf sur un prix au
  // m² saisi par l'utilisateur (avec un avertissement à côté). Les deux requêtes lisent la même annonce :
  // l'une des deux suffit à le dire.
  const partialRightsContext = [marketQuery.data, enteredSurfaceMarketQuery.data].find(
    (context) => context?.code === "PARTIAL_RIGHTS",
  );
  const partialRights = partialRightsContext != null;
  // Estimation de l'annonce en échec, sans estimation de remplacement : la section du prix propose
  // de la relancer (sauf pour un droit partiel).
  const marketFailure = partialRightsContext?.error ?? marketQuery.data?.error;
  const marketError =
    fullData &&
    marketEstimateOverride == null &&
    !marketEstimate &&
    (marketFailure || marketQuery.error)
      ? (marketFailure ??
        userMessage(marketQuery.error, "L’estimation est momentanément indisponible."))
      : null;
  const valueReason = marketPending
    ? "estimation en cours"
    : valueGapReason({
        surface,
        marketStatus: ceilingMarketQuery.data?.status,
      });
  const ceilingMissing = ceilingGap(ceilingPlan, valueReason, {
    partialRights,
    manualPricePerM2: ceilingChoices.choices.manualPricePerM2,
  });
  // Aucun travaux n'est supposé tant que l'utilisateur n'en a pas chiffré.
  const retainedWorks =
    !fullData || valuationConflict || criticalAnalysisInputsBlocked
      ? null
      : ceilingHypotheses.works.amount;
  const projectCosts =
    ceilingEnabled && retainedWorks != null && (displaySale.starting_price_eur ?? 0) > 0
      ? computeAcquisitionCosts({
          price: displaySale.starting_price_eur!,
          works: retainedWorks,
          ...ceilingHypotheses.fees,
        })
      : null;
  const activeFinancingResult =
    (!valuationConflict && !criticalAnalysisInputsBlocked) ||
    financingDraft?.projectPriceSource === "manual"
      ? financingResult
      : null;
  const reportSimulation = useMemo(() => {
    // Le rapport est recalculé par le serveur sur les données de l'annonce : un plafond qui repose
    // sur la surface saisie par le compte n'y entre pas (le serveur ne le retrouverait pas).
    if (!ceilingEnabled || surfaceEnteredByUser || !ceilingPlan.available || !ceilingPlan.reachable)
      return undefined;
    const rentalScenario = buildReportRentalScenario({
      draft: rentalDraft,
      acquisitionCost: activeFinancingResult?.totalProjectCost ?? projectCosts?.totalCost ?? null,
      monthlyDebtService: activeFinancingResult?.monthlyPayment ?? null,
    });
    return {
      version: 2 as const,
      // Le détail des postes reste dans le navigateur : seul le budget retenu est enregistré.
      choices: {
        ...limitCeilingChoices(choicesWithoutWorksBreakdown(ceilingChoices.choices)),
        works: ceilingHypotheses.works,
      },
      expectedMaxBid: ceilingPlan.maxBid,
      ...(rentalScenario ? { rentalScenario } : {}),
    };
  }, [
    activeFinancingResult,
    ceilingChoices.choices,
    ceilingEnabled,
    ceilingHypotheses.works,
    ceilingPlan,
    projectCosts,
    rentalDraft,
    surfaceEnteredByUser,
  ]);
  const selectWorksScenario = (key: WorksScenarioKey | null) =>
    ceilingChoices.update((choices) => ({
      ...choices,
      works: key ? { key, amount: estimateWorksBudget(surface, key) } : { key: "aucun", amount: 0 },
    }));
  const changeWorksBreakdown = (items: WorksBreakdownItem[]) =>
    ceilingChoices.update((choices) => choicesWithWorksBreakdown(choices, items));
  const heroCeiling =
    ceilingEnabled && ceilingPlan.available && ceilingPlan.reachable ? ceilingPlan.maxBid : null;
  const shownCeiling = nothingToPrepare ? null : heroCeiling;
  // Calculé mais inatteignable : le hero le dit au lieu de rester vide.
  const heroCeilingUnreachable = ceilingEnabled && ceilingPlan.available && !ceilingPlan.reachable;
  const signupHref =
    !user && !publicDemo && !authLoading
      ? loginPathWithRedirect(saleDetailPath(sale.id), { reason: "fiche" })
      : null;
  const {
    valuePreviewLoading,
    valueGuarded,
    occupancyGapWithheld,
    marketGapBand,
    valuePreview,
    marketRange,
    priceSummaryValue,
    comparedValue,
    priceSummaryCeiling,
  } = useSalePriceSummary({
    saleId: sale.id,
    access,
    signedIn: Boolean(user),
    publicDemo,
    displaySale,
    startingPrice,
    fullData,
    valuationConflict,
    criticalAnalysisInputsBlocked,
    priceBlocked,
    marketEstimateOverride,
    marketEstimate,
    detailedMarketEstimate,
    marketPending,
    signupHref,
    ceilingPromised,
    ceilingEnabled,
    heroCeiling,
    heroCeilingUnreachable,
    ceilingMissing,
    ceilingHypotheses,
    ceilingPlan,
    feeRegime,
    overNotice,
  });
  // Avant le déblocage, l'estimation n'est pas lue : la mention lue par le serveur, ou la bande de la
  // vente (qui attend le recalcul de l'estimation), dit le droit partiel.
  const listingSaysPartialRights =
    serverPartialRights === true || marketGapBand === PARTIAL_RIGHTS_BAND;
  // Mention illisible côté serveur, et estimation (qui la relit) pas encore reçue.
  const partialRightsUnknown = serverPartialRights === null && marketQuery.data == null;
  // Ce qui empêchera (avant le déblocage) ou empêche (après) le plafond d'être chiffré : la carte du
  // déblocage le dit avant la confirmation et ne titre pas « plafond débloqué ». Avant le déblocage,
  // seules les gardes lisibles sur la vente gratuite comptent (surface, droit partiel dit par la
  // bande) ; une estimation ou une relecture en cours n'est pas un manque.
  const unlockGap =
    ceilingTerms && !dossierQuery.isLoading
      ? unlockCeilingGap({
          inputs: ceilingInputs,
          gap: fullData ? ceilingMissing : null,
          pending: !fullData || marketPending || aiReviewStatus === "loading",
          partialRights: !fullData && listingSaysPartialRights,
        })
      : null;
  // Action principale du haut de page : créer un compte (visiteur), sinon préparer l'enchère. Ouvrir
  // une vente fermée se dit à un seul endroit, la carte du déblocage en tête de fiche.
  const heroAction: OverviewAction = signupHref
    ? { href: signupHref, label: "Créer un compte gratuit" }
    : preparation;
  const ceilingSummaryLabel =
    ceilingTerms?.ceilingSimulationLabel ?? "Enchère plafond (simulation)";
  const ceilingDetailHref =
    fullData && ceilingOpen && !valuationConflict ? "#calculation" : "#summary";

  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const {
    activeSection,
    activeStep,
    forced,
    expandedDetails,
    setDetailOpen,
    goToAnchor,
    handleSectionLink,
  } = useSaleDetailAnchors({ statisticsAvailable, budgetTarget });
  const editWorks = () => goToAnchor("works");

  // Vente qu'un compte gratuit n'a pas débloquée : chaque bloc fermé le dit en une ligne. Son lien
  // « Voir comment l’ouvrir » et la barre du bas sur mobile mènent à la carte du déblocage, seulement
  // quand elle propose une façon d'ouvrir la vente (`saleUnlockOpening`, la règle de la carte).
  const freeLockedSale = !publicDemo && Boolean(user) && access === "discovery";
  const paymentReturn = Boolean(purchaseReturn);
  // Rien à ouvrir pour une vente annulée ou passée, même si l'état lu au chargement le permettait encore.
  const saleUnlock =
    unlockStatus && nothingToPrepare ? { ...unlockStatus, unlockable: false } : unlockStatus;
  // L'offre, lue une seule fois pour la fiche et transmise à la carte, qui en dit les prix.
  const purchaseOffer = useSaleUnlockPurchaseOffer(
    freeLockedSale && saleUnlockPanelChoice(saleUnlock, paymentReturn) !== null,
  );
  const unlockOpening = freeLockedSale
    ? saleUnlockOpening({ status: saleUnlock, paymentReturn, offer: purchaseOffer })
    : null;
  // Les libellés de la barre pour le déblocage gratuit et le crédit sont ceux qu'elle avait avant la
  // carte unique ; une vente sans plafond reprend le bouton de la carte.
  const openSaleAction: OverviewAction | null =
    unlockOpening === "free"
      ? {
          href: `#${UNLOCK_PANEL_ID}`,
          label: ceilingTerms
            ? `Débloquer ${ceilingTerms.ceilingTermWithArticle}`
            : UNLOCK_CALL_TO_ACTION_LABEL,
        }
      : unlockOpening === "credit"
        ? { href: `#${UNLOCK_PANEL_ID}`, label: UNLOCK_CREDIT_CALL_TO_ACTION_LABEL }
        : unlockOpening
          ? { href: `#${UNLOCK_PANEL_ID}`, label: "Ouvrir cette vente" }
          : null;
  const cityBlocked = getAiReviewFieldResult(
    resolvedAiReviewProjections,
    "property.city",
    aiReviewStatus,
  ).blocked;
  const saleTitle = saleDetailTitle(displaySale, {
    aiReviewProjections: resolvedAiReviewProjections,
    aiReviewStatus,
  });
  // Offre Analyse, vente dont le plafond existe : le panneau de droite devient « Votre analyse ».
  const analysisPanel = access === "analysis" && ceilingPromised;
  // Le panneau suit la section lue : pendant « Travaux et financement », les montants qu'elle fait
  // varier, sous les yeux quand la fenêtre est assez haute pour qu'il colle.
  const sectionReference =
    analysisPanel && activeSection === "travaux-financement"
      ? financingReference(retainedWorks, activeFinancingResult?.monthlyPayment ?? null)
      : null;
  const dossierInPanel = analysisPanel && Boolean(user) && !publicDemo;
  const dateBlocked = getAiReviewFieldResult(
    resolvedAiReviewProjections,
    "sale.sale_date",
    aiReviewStatus,
  ).blocked;
  const followHiddenTopics = useMemo(() => {
    const hidden = new Set<"price" | "date">();
    if (priceBlocked) hidden.add("price");
    if (dateBlocked) hidden.add("date");
    return hidden;
  }, [dateBlocked, priceBlocked]);

  // L'étape « Fixer votre enchère plafond » de la liste des démarches : où se prépare le plafond.
  const preparationCeiling =
    ceilingPromised && ceilingTerms
      ? { href: ceilingDetailHref, term: ceilingTerms.ceilingTerm }
      : null;
  // Pendant les démarches, la barre du bas mène à la première étape non faite de la liste (même
  // liste, même dossier) ; après l'ouverture de la vente et le mode « Mon dossier » d'Analyse.
  const accountPreparation =
    activeStep === "demarches" ? preparationState(dossierQuery.data?.dossier) : null;
  const nextStepAction = accountPreparation
    ? nextPreparationStep(
        preparationSteps({
          sale: displaySale,
          ceiling: preparationCeiling,
          dateBlocked,
        })?.steps ?? [],
        accountPreparation,
      )
    : null;

  // « Mon dossier », à l'ancre `#mon-dossier` des démarches, pour tout compte connecté. « Mon
  // dossier » est l'unique porte du dossier de travail.
  const fileCard = (
    <SaleFileCard
      saleId={sale.id}
      saleDate={sale.sale_date}
      calculatedCeiling={heroCeiling}
      calculationPending={ceilingEnabled && marketPending}
      surfaceEntry={surfaceEntryOpen}
      onOpenWorkspace={workspaceAvailable ? () => setWorkspaceOpen(true) : undefined}
    />
  );

  // La carte du déblocage : en tête de fiche pour une vente fermée (le seul endroit qui dit comment
  // l'ouvrir), au début des sections pour une vente débloquée, dont la tête porte le verdict.
  const unlockPanel =
    !publicDemo && user && access !== "analysis" ? (
      <SaleUnlockPanel
        saleId={sale.id}
        status={saleUnlock}
        // Just unlocked, while the unlocked read is still loading: the free view stays on
        // screen and the card already says so.
        unlocked={access === "unlocked" || unlockStatus?.unlocked === true}
        opens={{
          ceiling: ceilingTerms?.ceilingTermWithArticle ?? null,
          ceilingTerm: ceilingTerms?.ceilingTerm ?? null,
          statistics: statisticsAvailable,
          pepite: pepite != null,
          ceilingGap: unlockGap,
        }}
        announce={justUnlocked}
        purchaseReturn={purchaseReturn}
        offer={purchaseOffer}
        onStatusStale={(next) => onUnlockStatusStale?.(next)}
        onUnlocked={(result) => {
          onSaleUnlocked?.(result);
          // Le plafond est ce que le déblocage ouvre : on y va, la confirmation reste en haut.
          if (ceilingTerms) goToAnchor("calculation");
        }}
      />
    ) : null;

  const startLabelText =
    getSaleProcedure(displaySale).venueType === "state"
      ? "Prix publié"
      : ceilingWording?.byOffers
        ? "Première offre possible"
        : "Mise à prix";

  // Date courte pour une clôture : la barre tient sur une ligne. Une cession de l'État garde sa date de vente.
  const barClosesAt = venueType === "state" ? null : saleClosesAt(displaySale);
  const barDate = saleDateIsStale(displaySale)
    ? null
    : barClosesAt
      ? `clôture le ${formatShortDate(barClosesAt, "—", saleTimeZone(displaySale))}`
      : formatDate(displaySale.sale_date, null, saleTimeZone(displaySale));

  // Les sections de la fiche, rangées dans leurs étapes par `SALE_DETAIL_STEPS`.
  const detailSections: Record<SaleDetailSection, ReactNode> = {
    bien: (
      <SaleDetailPropertySection
        saleId={sale.id}
        displaySale={displaySale}
        access={access}
        publicDemo={publicDemo}
        userId={user?.id}
        authLoading={authLoading}
        pepite={pepite}
        signupHref={signupHref}
        heroCeiling={heroCeiling}
        startingPrice={startingPrice}
        isTribunalSale={isTribunalSale}
        preparation={preparation}
        factReliabilities={factReliabilities}
        aiReviewProjections={resolvedAiReviewProjections}
        aiReviewStatus={aiReviewStatus}
      />
    ),
    prix: (
      <SaleDetailPriceSection
        saleId={sale.id}
        displaySale={displaySale}
        access={access}
        fullData={fullData}
        publicDemo={publicDemo}
        userId={user?.id}
        authLoading={authLoading}
        feeRegime={feeRegime}
        ceilingOpen={ceilingOpen}
        openFeeRegimes={openFeeRegimes}
        valuationConflict={valuationConflict}
        criticalAnalysisInputsBlocked={criticalAnalysisInputsBlocked}
        priceBlocked={priceBlocked}
        detailedMarketEstimate={detailedMarketEstimate}
        marketError={marketError}
        partialRights={partialRights}
        salePast={marketQuery.data?.salePast === true}
        marketRetrying={marketQuery.isFetching}
        onRetryMarket={() => void marketQuery.refetch()}
        marketLoading={marketLoading}
        marketPending={marketPending}
        marketRange={marketRange}
        valueReason={valueReason}
        startingPrice={startingPrice}
        startLabelText={startLabelText}
        priceSummaryValue={priceSummaryValue}
        priceSummaryCeiling={priceSummaryCeiling}
        overNotice={overNotice}
        leaseSources={leaseSources}
        comparedValue={comparedValue}
        occupancyGapWithheld={occupancyGapWithheld}
        ceilingWording={ceilingWording}
        ceilingSummaryLabel={ceilingSummaryLabel}
        aiReviewProjections={resolvedAiReviewProjections}
        aiReviewStatus={aiReviewStatus}
        analysisPanel={analysisPanel}
        heroCeiling={heroCeiling}
        ceilingHypotheses={ceilingHypotheses}
        ceilingPlan={ceilingPlan}
        ceilingChoices={ceilingChoices}
        onEditWorks={editWorks}
        surface={surface}
        surfaceEnteredByUser={surfaceEnteredByUser}
        surfaceEntryOpen={surfaceEntryOpen}
        saveAction={
          access === "analysis" && user && !publicDemo ? (
            <SaveCeilingButton
              saleId={sale.id}
              ceiling={criticalAnalysisInputsBlocked ? null : heroCeiling}
            />
          ) : null
        }
        statisticsAvailable={statisticsAvailable}
        hasVerifiedTribunal={hasVerifiedTribunal}
        force={forced("prix")}
        budgetOpen={Boolean(expandedDetails.budget)}
        onBudgetOpenChange={(open) => setDetailOpen("budget", open)}
        tribunalPerspectiveOpen={Boolean(expandedDetails["tribunal-perspective"])}
        onTribunalPerspectiveOpenChange={(open) => setDetailOpen("tribunal-perspective", open)}
      />
    ),
    pieces: (
      <SaleDetailPiecesSection
        saleId={sale.id}
        sale={displaySale}
        documentsOpen={Boolean(expandedDetails.documents)}
        onDocumentsOpenChange={(open) => setDetailOpen("documents", open)}
        locked={!fullData}
        force={forced("pieces")}
        readingEnabled={!publicDemo && !authLoading && Boolean(user)}
        access={access}
        userKey={user?.id}
      />
    ),
    marche: (
      <SaleDetailMarketSection
        sale={sale}
        displaySale={displaySale}
        access={access}
        fullData={fullData}
        publicDemo={publicDemo}
        force={forced("marche")}
        detailedMarketEstimate={detailedMarketEstimate}
        marketComputedAt={marketQuery.data?.computedAt ?? null}
        marketLoading={marketLoading}
        marketActionable={marketEstimate?.actionable === true}
        partialRights={partialRights || listingSaysPartialRights}
        yieldHidden={partialRightsUnknown}
        ceilingOpen={ceilingOpen}
        startingPrice={startingPrice}
        rentReference={rentReference}
        housingTension={housingTension}
        statisticsAvailable={statisticsAvailable}
        adjudicationStatisticsEnabled={adjudicationStatisticsEnabled}
        propertyTypeVerified={!valuationConflict && !propertyTypeBlocked}
      />
    ),
    "urbanisme-risques": (
      <SaleDetailLandSection
        sale={sale}
        displaySale={displaySale}
        access={access}
        fullData={fullData}
        publicDemo={publicDemo}
        signedIn={Boolean(user)}
        authLoading={authLoading}
        force={forced("urbanisme-risques")}
        cityBlocked={cityBlocked}
      />
    ),
    "travaux-financement": (
      <SaleDetailWorksFinancingSection
        saleId={sale.id}
        displaySale={displaySale}
        fullData={fullData}
        reading={{
          saleId: sale.id,
          enabled: !publicDemo && !authLoading && Boolean(user),
          access,
          userKey: user?.id ?? null,
        }}
        force={forced("travaux-financement")}
        inputsToConfirm={Boolean(valuationConflict || criticalAnalysisInputsBlocked)}
        retainedWorks={retainedWorks}
        worksBreakdown={ceilingChoices.choices.worksBreakdown}
        onWorksBreakdownChange={changeWorksBreakdown}
        replacedWorksKey={ceilingChoices.choices.replacedWorks?.key}
        surface={surface}
        onScenarioSelect={selectWorksScenario}
        heroCeiling={heroCeiling}
        ceilingHypotheses={ceilingHypotheses}
        aiReviewProjections={resolvedAiReviewProjections}
        aiReviewStatus={aiReviewStatus}
        financingLoading={authLoading || investor.loading}
        projectCost={projectCosts?.totalCost ?? null}
        financingDraft={financingDraft ?? profileFinancingDraft}
        onFinancingDraftChange={setFinancingDraft}
        onFinancingResultChange={setFinancingResult}
        acquisitionCost={activeFinancingResult?.totalProjectCost ?? projectCosts?.totalCost ?? null}
        monthlyDebtService={activeFinancingResult?.monthlyPayment ?? null}
        rentalDraft={rentalDraft}
        onRentalDraftChange={setRentalDraft}
      />
    ),
    demarches: (
      <SaleDetailStepsSection
        saleId={sale.id}
        displaySale={displaySale}
        access={access}
        unlockStatus={unlockStatus}
        fullData={fullData}
        publicDemo={publicDemo}
        userId={user?.id}
        isTribunalSale={isTribunalSale}
        dateBlocked={dateBlocked}
        aiReviewProjections={resolvedAiReviewProjections}
        aiReviewStatus={aiReviewStatus}
        ceiling={preparationCeiling}
        fileCard={fileCardShown ? fileCard : null}
        participationOpen={Boolean(expandedDetails.participation)}
        onParticipationToggle={() => setDetailOpen("participation", !expandedDetails.participation)}
        reportAvailable={fullData && !publicDemo && ceilingOpen && !valuationConflict}
        surfaceEnteredByUser={surfaceEnteredByUser}
        reportSimulation={reportSimulation}
        worksBreakdown={ceilingChoices.choices.worksBreakdown}
        // Poste vide ajouté par « Ma liste pour la visite » : le total, donc le budget, ne change pas.
        onWorksPostAdd={(items) =>
          ceilingChoices.update((choices) => ({ ...choices, worksBreakdown: items }))
        }
      />
    ),
  };

  return (
    <ClosedForSaleProvider value={freeLockedSale ? { linked: unlockOpening !== null } : null}>
      <main id="contenu" className={listingStyles.page} onClickCapture={handleSectionLink}>
        <div className={listingStyles.container}>
          {topNotice}
          <SaleDetailTopbar
            saleId={sale.id}
            displaySale={displaySale}
            title={saleTitle}
            returnTo={returnTo}
            backLabel={backLabel}
            cityBlocked={cityBlocked}
            publicDemo={publicDemo}
            showFavorite={dossierInPanel && isPersistedSale(sale)}
          />
          <SaleHearingSlot className="mb-4" />
          <SaleDetailHeading
            sale={displaySale}
            publicDemo={publicDemo}
            aiReviewProjections={resolvedAiReviewProjections}
            aiReviewStatus={aiReviewStatus}
            pepite={pepite != null}
            pepiteFloodExposed={pepite?.flood?.verdict === "exposed"}
            showAddress
          />
          {access === "discovery" ? unlockPanel : null}
          {overNotice ? (
            <SaleOverNotice notice={overNotice} />
          ) : fullData &&
            heroCeiling != null &&
            !valuationConflict &&
            !criticalAnalysisInputsBlocked ? (
            <SaleVerdict
              sale={displaySale}
              startingPrice={startingPrice}
              plan={ceilingPlan}
              hypotheses={ceilingHypotheses}
              labels={feeRegime?.labels}
              leaseCited={leaseSources.length > 0}
            />
          ) : null}
          <div className={layoutStyles.split}>
            <div className={layoutStyles.gallery}>
              <PropertyIdentity
                key={sale.id}
                sale={displaySale}
                title={saleTitle}
                aiReviewProjections={resolvedAiReviewProjections}
                aiReviewStatus={aiReviewStatus}
                publicDemo={publicDemo}
              />
            </div>
            <div className={layoutStyles.side}>
              <div className={listingStyles.heroSummary}>
                <ListingOverview
                  sale={displaySale}
                  preparation={heroAction}
                  ceilingWording={ceilingWording}
                  leaseSources={leaseSources}
                  factReliabilities={factReliabilities}
                  aiReviewProjections={resolvedAiReviewProjections}
                  aiReviewStatus={aiReviewStatus}
                  marketReference={
                    sectionReference ??
                    (valueGuarded ? null : (
                      <MarketReference
                        startingPrice={startingPrice}
                        preview={valuePreview}
                        band={marketGapBand}
                        loading={Boolean(user) && !publicDemo && valuePreviewLoading}
                        signupHref={signupHref}
                        sale={displaySale}
                        startLabel={
                          ceilingWording?.byOffers ? "La première offre possible" : "La mise à prix"
                        }
                      />
                    ))
                  }
                  showSecondaryAction={!summaryFooter}
                  lead={
                    analysisPanel ? (
                      <AnalysisLead
                        label={
                          <Terme
                            terme={ceilingWording?.byOffers ? "offre-plafond" : "enchere-plafond"}
                          >
                            {ceilingSummaryLabel}
                          </Terme>
                        }
                        ceiling={priceSummaryCeiling}
                        startLabel={startLabelText}
                        startingPrice={startingPrice}
                        value={comparedValue}
                        hypotheses={
                          shownCeiling != null ? hypothesesSummary(ceilingHypotheses) : null
                        }
                        modifyHref="#calculation"
                      />
                    ) : null
                  }
                  actions={
                    dossierInPanel ? (
                      <DossierActions
                        saleId={sale.id}
                        onOpenWorkspace={
                          workspaceAvailable ? () => setWorkspaceOpen(true) : undefined
                        }
                        reportHref={ceilingOpen && !valuationConflict ? "#rapport" : null}
                        // Même condition que « Ajouter à mon agenda » dans les rendez-vous de la vente.
                        calendarHref={
                          isTribunalSale &&
                          displaySale.sale_date &&
                          !dateBlocked &&
                          !listingSaleStatus(displaySale)
                            ? "#rendez-vous"
                            : null
                        }
                      />
                    ) : null
                  }
                  followAction={
                    !publicDemo && isPersistedSale(sale) ? (
                      <FavoriteButton saleId={sale.id} className="min-h-11 w-full px-4 text-sm" />
                    ) : null
                  }
                />
                {summaryFooter}
              </div>
              {dossierInPanel && user ? (
                <SaleFollowChanges
                  saleId={sale.id}
                  userId={user.id}
                  postponedDay={postponedSaleDay(displaySale)}
                  hiddenTopics={followHiddenTopics}
                />
              ) : null}
            </div>
            <div className={layoutStyles.main}>
              {access === "unlocked" ? unlockPanel : null}
              {workspaceAvailable && workspaceOpen ? (
                <ProfessionalPilotLauncher
                  sale={displaySale}
                  saleTitle={saleTitle}
                  definition={
                    venueType === "tribunal"
                      ? buildTribunalPilot(displaySale)
                      : venueType === "notary"
                        ? buildNotaryPilot(displaySale)
                        : buildStatePilot(displaySale)
                  }
                  publicDemo={publicDemo}
                  open
                  onOpenChange={setWorkspaceOpen}
                />
              ) : null}

              <SaleDetailToc active={activeStep} venueType={venueType} />

              {SALE_DETAIL_STEPS.map((step) => (
                <SaleDetailStep key={step.id} id={step.id} active={activeStep === step.id}>
                  {step.sections.map((section) => (
                    <Fragment key={section}>{detailSections[section]}</Fragment>
                  ))}
                </SaleDetailStep>
              ))}
            </div>
          </div>
        </div>
        <MobileActionBar
          priceLabel={startLabelText}
          price={startingPrice}
          ceiling={criticalAnalysisInputsBlocked ? null : shownCeiling}
          action={
            openSaleAction ??
            nextStepAction ??
            (activeSection === "prix" && heroAction.href === "#calculation" ? null : heroAction)
          }
          dossier={
            dossierInPanel && workspaceAvailable && shownCeiling != null
              ? {
                  caption: `votre plafond${!dateBlocked && barDate ? ` · ${barDate}` : ""}`,
                  onOpen: () => setWorkspaceOpen(true),
                }
              : null
          }
        />
      </main>
    </ClosedForSaleProvider>
  );
}

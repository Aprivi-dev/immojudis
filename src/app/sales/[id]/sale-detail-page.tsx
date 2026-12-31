"use client";

import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import dynamic from "next/dynamic";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AuthConnectionBanner } from "@/components/AuthConnectionBanner";
import { GateScreen } from "@/components/GateScreen";
import { SaleDetailSkeleton } from "@/components/SaleDetailFallbacks";
import { SaleNotFoundComponent } from "@/components/SaleNotFound";
import { SalePublicPreview } from "@/components/SalePublicPreview";
import { SaleHearingSlotProvider } from "@/components/sale-detail/SaleHearingSlot";
import type { SaleFurtherLink } from "@/lib/sale-further-links";
import { Button, buttonClasses, Notice } from "@/components/ui/primitives";
import { hasSupabaseAuthHint } from "@/integrations/supabase/lazy";
import { useAccessPlanQuery } from "@/hooks/use-access-plan";
import { useAuth } from "@/hooks/use-auth";
import { markSaleViewed } from "@/hooks/use-viewed-sales";
import { getSaleById, getSalePreviewById } from "@/lib/queries";
import { withLawyerFactSources } from "@/lib/lawyer-fact-sources";
import { getSaleLawyerFactSources } from "@/lib/sale-lawyer-fact-sources.client";
import { withDocumentFactSources } from "@/lib/document-fact-sources";
import { withLawyerPieces } from "@/lib/lawyer-pieces";
import { fetchSaleSheetContents, fetchSaleUnlockStatus, unlockSaleRequest } from "@/lib/client-api";
import { useSalePurchaseReturn } from "@/components/sale-detail/use-sale-unlock-purchase-return";
import {
  SALE_RETURN_PARAM,
  loginPathWithRedirect,
  safeSalesReturnTo,
  saleDetailPath,
} from "@/lib/navigation";
import { isFreeUnlockAvailable } from "@/lib/free-unlock-available";
import { saleAutoUnlockDue } from "@/lib/sale-auto-unlock";
import { trackProductEvent } from "@/lib/product-events";
import { rememberSaleForSignup } from "@/lib/signup-return-sale";
import type { SalePublicPreviewData } from "@/lib/sale-procedure";
import type { AuctionSale } from "@/lib/types";
import * as queryKeys from "@/lib/query-keys";
import type { SaleAccessMode } from "@/lib/query-keys";
import type { FeeRegimeKey } from "@/lib/fee-regime-open";
import type { HousingTension } from "@/lib/housing-tension";
import type { RentReference } from "@/lib/rent-reference";
import type { PublicRentalYield } from "@/lib/public-rental-yield";
import type { PublicStartingPriceFees } from "@/lib/public-starting-price-fees";
import type { SaleUnlockResult, SaleUnlocksOverview, SaleUnlockStatus } from "@/lib/sale-unlocks";

const loadSaleViews = () => import("@/components/SimplifiedSaleDetailView");

const DiscoverySaleDetailView = dynamic(
  () => loadSaleViews().then((module) => module.FreeSaleDetailView),
  { loading: () => <SaleDetailSkeleton /> },
);

const AnalysisSaleDetailView = dynamic(
  () => loadSaleViews().then((module) => module.AnalysisSaleDetailView),
  { loading: () => <SaleDetailSkeleton /> },
);

const UnlockedSaleDetailView = dynamic(
  () => loadSaleViews().then((module) => module.UnlockedSaleDetailView),
  { loading: () => <SaleDetailSkeleton /> },
);

// Affiché seulement juste après un déblocage automatique : hors du premier JavaScript de la fiche,
// dans le module des vues (un chunk à part recopierait les composants communs).
const SaleAutoUnlockNotice = dynamic(() =>
  loadSaleViews().then((module) => module.SaleAutoUnlockNotice),
);

/**
 * Downloads the code of the views (not data) while the rights and the listing are being read, so
 * that it is already there when the access mode is known. A failed download is ignored: the
 * `dynamic` loaders import the module again when the view is actually displayed.
 */
function preloadSaleViews() {
  void loadSaleViews().catch(() => undefined);
}

type SaleDetailRouteData = {
  sale: AuctionSale | null;
  preview: SalePublicPreviewData | null;
};

async function loadSaleDetailRouteData(
  id: string,
  options: { discovery?: boolean; unlocked?: boolean; authenticated: boolean },
): Promise<SaleDetailRouteData> {
  let sale = options.authenticated
    ? await getSaleById(id, { discovery: options.discovery, unlocked: options.unlocked })
    : null;
  // A sale that leaves the catalogue between the unlock check and this read is no longer served
  // by the full view: fall back to the free one rather than to a missing page.
  if (!sale && options.unlocked) sale = await getSaleById(id, { discovery: true });
  if (sale) return { sale, preview: null };
  return { sale: null, preview: await readSalePublicPreview(id) };
}

async function readSalePublicPreview(id: string): Promise<SalePublicPreviewData | null> {
  const sale = await getSalePreviewById(id);
  if (!sale) return null;
  // Aperçu lu par le navigateur (le serveur n'en avait pas, ou le compte n'ouvre pas la fiche complète) :
  // la procédure est validée ici, et son schéma n'est chargé qu'à ce moment.
  const { salePublicPreview } = await import("@/lib/sale-procedure");
  return salePublicPreview(sale);
}

type SaleDetailPageProps = {
  id: string;
  initialData?: SaleDetailRouteData;
  adjudicationStatisticsEnabled?: boolean;
  /** Fee regimes whose bid ceiling is open (see `parseOpenFeeRegimes`); absent: every regime whose rules are defined. */
  openFeeRegimes?: readonly FeeRegimeKey[];
  /** Les prix de la suite pour la fiche publique (`publicNextSalePricesText`) ; absents : achat à l'unité fermé. */
  nextSalePrices?: string | null;
  /**
   * Référence de loyer de la vente (carte ANIL à la commune), résolue par le serveur au rendu de la
   * page ; absente ou `null`, le simulateur retombe sur le loyer départemental.
   */
  rentReference?: RentReference | null;
  /** Zonage « zone tendue » de la commune, lu par le serveur ; `null` : inconnu (ligne absente de la fiche). */
  housingTension?: HousingTension | null;
  /** Rendement brut à la mise à prix de la fiche publique (ou loyer estimé s'il n'est pas significatif), calculé par le serveur (`publicRentalYield`). */
  rentalYield?: PublicRentalYield | null;
  /** L'annonce mentionne un droit partiel, lu par le serveur ; `null` : lecture en échec, on ne sait pas. */
  partialRights?: boolean | null;
  /** Frais de la vente à la mise à prix, pour le calcul de la fiche publique, calculés par le serveur (`publicStartingPriceFees`). */
  startingPriceFees?: PublicStartingPriceFees | null;
  /** Adresse de la page du tribunal de la vente, lue par le serveur ; absente : l'adresse par code. */
  tribunalPath?: string;
  /** Liens propres à la vente en bas de la fiche publique, choisis par le serveur. */
  furtherLinks?: readonly SaleFurtherLink[];
  /** Bandeau des ventes de la même audience (`SaleHearingNav`), rendu par le serveur ; absent : pas de bandeau. */
  hearingNav?: ReactNode;
};

export function SaleDetailPage(props: SaleDetailPageProps) {
  const { session, loading, authError } = useAuth();
  return (
    <>
      {/* Identité déjà vérifiée mais revérification impossible (réseau) : la fiche reste affichée.
          Sans session, la fiche elle-même explique pourquoi elle ne s'ouvre pas. */}
      {!loading && authError && session ? <AuthConnectionBanner className="mt-3" /> : null}
      <SaleHearingSlotProvider nav={props.hearingNav ?? null}>
        <SaleDetailContent {...props} />
      </SaleHearingSlotProvider>
    </>
  );
}

function SaleDetailContent({
  id,
  initialData,
  adjudicationStatisticsEnabled = false,
  openFeeRegimes,
  rentReference = null,
  housingTension = null,
  rentalYield = null,
  partialRights,
  startingPriceFees = null,
  tribunalPath,
  furtherLinks,
  nextSalePrices,
}: SaleDetailPageProps) {
  // The page is statically generated and cached (ISR): it must not read the URL
  // during rendering (useSearchParams would force client-side rendering and hide
  // the public content from crawlers). The return link and the hash are read from
  // the browser location once mounted.
  const [from, setFrom] = useState<string | null>(null);
  const [requestedHash, setRequestedHash] = useState("");
  useEffect(() => {
    setFrom(new URLSearchParams(window.location.search).get(SALE_RETURN_PARAM));
    // « S'inscrire » de l'en-tête ne porte pas la vente : `/login` la retrouve dans l'onglet (adresse
    // de la fiche seule, sans origine : elle part dans le lien de confirmation par e-mail).
    rememberSaleForSignup(saleDetailPath(id));
    const updateHash = () => setRequestedHash(window.location.hash);
    updateHash();
    window.addEventListener("hashchange", updateHash);
    return () => window.removeEventListener("hashchange", updateHash);
  }, [id]);
  const returnTo = safeSalesReturnTo(from) ?? "/sales";
  const loginReturnTo = `${saleDetailPath(id, safeSalesReturnTo(from))}${requestedHash}`;
  const { session, loading: authLoading, authError } = useAuth();
  // Une session stockée dans le navigateur (lue après l'hydratation, pour ne pas écarter le HTML du
  // serveur) : pendant que ses droits arrivent, l'aperçu public dit qu'il vérifie le compte au lieu
  // de proposer d'en créer un.
  const [sessionHinted, setSessionHinted] = useState(false);
  useLayoutEffect(() => {
    setSessionHinted(hasSupabaseAuthHint());
  }, []);
  const sessionKey = session?.user.id ?? "anonymous";
  const {
    data: entitlementsData,
    isLoading: entitlementsLoading,
    isFetching: entitlementsFetching,
    error: entitlementsError,
    refetch: retryEntitlements,
  } = useAccessPlanQuery(authLoading ? null : session?.user.id);
  const discovery = Boolean(session) && entitlementsData?.plan.hasAnalysisAccess !== true;
  // « déblocage du compte gratuit » : un compte Découverte peut avoir débloqué cette vente. Sans
  // réponse (base sans le déblocage, erreur), la fiche reste la fiche gratuite.
  const unlockEnabled = discovery && !authLoading && Boolean(entitlementsData);
  const queryClient = useQueryClient();
  // The unlock status is the account's own, and it only decides the view for a Discovery account:
  // it is never read before the rights are known, nor for an account that includes the analysis.
  const entitlementsKnown = Boolean(entitlementsData);
  const unlockQuery = useQuery({
    queryKey: queryKeys.saleUnlock(id, sessionKey),
    queryFn: () => fetchSaleUnlockStatus(id),
    enabled: unlockEnabled,
    staleTime: 60_000,
    // One more try before the free view is shown with a notice: a transient failure must not look
    // like a lost unlock.
    retry: 1,
    retryDelay: 800,
  });
  // La fiche sait que le déblocage a servi (autre onglet, réponse perdue, refus) et la liste de ventes
  // garde une réponse qui le promet encore : elle est oubliée, la liste la relira à son affichage.
  const unlockStatus = unlockQuery.data;
  useEffect(() => {
    if (!unlockStatus || isFreeUnlockAvailable(unlockStatus)) return;
    const queryKey = queryKeys.saleUnlocksOverview(sessionKey);
    const overview = queryClient.getQueryData<SaleUnlocksOverview>(queryKey);
    if (overview && isFreeUnlockAvailable(overview.status)) {
      void queryClient.resetQueries({ queryKey });
    }
  }, [unlockStatus, queryClient, sessionKey]);
  // Compte inscrit sous les conditions qui le prévoient, déblocage jamais utilisé : il s'applique de
  // lui-même à cette fiche (`sale-auto-unlock.ts`). Tant que la réponse n'est pas là, la fiche gratuite
  // et son bouton « Débloquer » ne sont pas affichés ; un échec y ramène, rien n'est perdu.
  const autoUnlockKey = `${sessionKey}:${id}`;
  const [autoUnlock, setAutoUnlock] = useState<{ key: string; consumed: boolean } | null>(null);
  const autoUnlockPending =
    unlockEnabled &&
    autoUnlock?.key !== autoUnlockKey &&
    saleAutoUnlockDue({
      status: unlockQuery.data,
      termsVersion: session?.user.user_metadata?.terms_version,
    });
  const autoUnlocked = autoUnlock?.key === autoUnlockKey && autoUnlock.consumed;
  const unlockReady =
    !unlockEnabled || ((unlockQuery.isSuccess || unlockQuery.isError) && !autoUnlockPending);
  const unlocked = unlockEnabled && unlockQuery.data?.unlocked === true;
  const accessMode: SaleAccessMode = !discovery ? "analysis" : unlocked ? "unlocked" : "discovery";
  // Ce que contient la fiche, pour la carte du déblocage : lu à part, la fiche ne l'attend jamais. Rien
  // n'est lu quand le déblocage gratuit va s'appliquer de lui-même, ni une fois la vente ouverte.
  const sheetQuery = useQuery({
    queryKey: queryKeys.saleSheetContents(id, sessionKey),
    queryFn: () => fetchSaleSheetContents(id),
    enabled:
      unlockEnabled &&
      unlockStatus?.unlockable === true &&
      !unlocked &&
      !unlockStatus.analysisAccess &&
      !autoUnlockPending,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const sheet = sheetQuery.isLoading ? "loading" : (sheetQuery.data ?? null);
  const accessReady = !session || (Boolean(entitlementsData) && unlockReady);
  const [justUnlocked, setJustUnlocked] = useState(false);
  const handleSaleUnlocked = (result: SaleUnlockResult) => {
    setJustUnlocked(true);
    queryClient.setQueryData(queryKeys.saleUnlock(id, sessionKey), result);
    // Oubliée ici aussi, sans attendre l'effet ci-dessus : la réponse peut arriver une fois la fiche
    // quittée, et la liste doit apprendre quelle vente est débloquée.
    void queryClient.resetQueries({ queryKey: queryKeys.saleUnlocksOverview(sessionKey) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.saleDetailForSale(id) });
  };
  // Déblocage confirmé par le serveur hors d'un clic de cette page (paiement d'une vente à l'unité,
  // vente déjà débloquée ailleurs) : même bascule que juste après « Confirmer le déblocage ».
  const handleUnlockConfirmedByServer = () => {
    setJustUnlocked(true);
    // Même quand la liste sait déjà que le déblocage gratuit a servi : cette vente y manque encore.
    void queryClient.resetQueries({ queryKey: queryKeys.saleUnlocksOverview(sessionKey) });
    void queryClient.invalidateQueries({ queryKey: queryKeys.saleDetailForSale(id) });
  };
  // Un refus (409) : la situation du compte a changé. Le refus du déblocage la donne (`known`) ; après
  // celui de l'achat à l'unité, on la relit, droits compris (un compte devenu abonné n'a plus rien à
  // acheter).
  const refreshUnlockStatus = async (known?: SaleUnlockStatus) => {
    if (known) {
      queryClient.setQueryData(queryKeys.saleUnlock(id, sessionKey), known);
      return;
    }
    void queryClient.invalidateQueries({
      queryKey: queryKeys.featureEntitlementsPlan(session?.user.id ?? "anonymous"),
    });
    const { data: next } = await unlockQuery.refetch();
    if (next?.unlocked) handleUnlockConfirmedByServer();
  };
  const autoUnlockStarted = useRef<string | null>(null);
  const runAutoUnlock = useEffectEvent(() => {
    if (autoUnlockStarted.current === autoUnlockKey) return;
    autoUnlockStarted.current = autoUnlockKey;
    void unlockSaleRequest(id).then(
      (result) => {
        handleSaleUnlocked(result);
        setAutoUnlock({ key: autoUnlockKey, consumed: result.consumed });
        if (result.consumed) trackProductEvent("sale_auto_unlocked");
      },
      () => {
        // Déblocage utilisé entre-temps, vente plus débloquable, panne : la fiche gratuite s'affiche
        // avec l'état du compte relu, et le déblocage manuel reste possible.
        setAutoUnlock({ key: autoUnlockKey, consumed: false });
        void unlockQuery.refetch();
      },
    );
  });
  useEffect(() => {
    if (autoUnlockPending) runAutoUnlock();
  }, [autoUnlockPending]);
  const autoUnlockNotice = autoUnlocked ? <SaleAutoUnlockNotice /> : null;
  const purchaseReturn = useSalePurchaseReturn({
    saleId: id,
    enabled: unlockEnabled,
    unlocked,
    credits: unlockQuery.data?.credits ?? 0,
    refetch: unlockQuery.refetch,
    onConfirmed: handleUnlockConfirmedByServer,
  });
  const signedIn = Boolean(session) && !authLoading;
  useEffect(() => {
    if (!signedIn) return;
    preloadSaleViews();
    if (entitlementsKnown) return;
    // Rights not known yet: the free listing (the one every signed-in account may read) is read
    // while the rights are being checked. It is only displayed if the rights say « Découverte »
    // (`accessReady` below); any other mode reads its own view afterwards.
    void queryClient.prefetchQuery({
      queryKey: queryKeys.saleDetail(id, sessionKey, "discovery"),
      queryFn: () =>
        loadSaleDetailRouteData(id, { discovery: true, unlocked: false, authenticated: true }),
      staleTime: 5 * 60_000,
    });
  }, [signedIn, entitlementsKnown, queryClient, id, sessionKey]);
  const canUseServerInitialData =
    initialData?.sale?.id === id || (!session && initialData?.preview?.sale.id === id);
  const { data, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: queryKeys.saleDetail(id, sessionKey, accessMode),
    queryFn: () =>
      loadSaleDetailRouteData(id, {
        discovery: accessMode === "discovery",
        unlocked: accessMode === "unlocked",
        authenticated: Boolean(session),
      }),
    enabled: !authLoading && accessReady,
    initialData: canUseServerInitialData ? initialData : undefined,
    staleTime: 5 * 60_000,
  });
  // Right after « Confirmer le déblocage » the key of the query changes (the unlocked view is a
  // different read): the free view that was on screen is kept, with a banner, instead of a blank
  // skeleton, and a failed re-read never ends on the error page (the unlock is already recorded).
  const freeViewBeforeUnlock =
    justUnlocked && accessMode === "unlocked" && !data?.sale
      ? (queryClient.getQueryData<SaleDetailRouteData>(
          queryKeys.saleDetail(id, sessionKey, "discovery"),
        )?.sale ?? null)
      : null;
  const loadedSale = data?.sale ?? null;
  const loadedPreview = data?.preview ?? null;
  // Valeurs transmises par l'avocat poursuivant : une lecture par vente, quel que soit le mode d'accès
  // (pas une de plus pendant que les droits sont vérifiés), seulement pour une vente trouvée. La fiche
  // publique rendue par le serveur les porte déjà. Une lecture en échec reste une erreur de la requête
  // (relue plus tard), jamais un « aucune mention » gardé en cache ; la fiche s'affiche sans mention.
  const loadedListing = loadedSale ?? loadedPreview?.sale ?? null;
  const readFactSources =
    loadedListing != null &&
    loadedListing !== initialData?.preview?.sale &&
    loadedListing !== initialData?.sale;
  const lawyerSourcesQuery = useQuery({
    queryKey: ["sale-lawyer-fact-sources", id],
    queryFn: () => getSaleLawyerFactSources(id),
    enabled: readFactSources,
    staleTime: 5 * 60_000,
    retry: 1,
  });
  // Valeurs relevées automatiquement dans les pièces (lot V3b-2) : même règle de lecture que ci-dessus. Le module
  // de lecture n'est chargé qu'au besoin, hors du JavaScript initial de la fiche (la fiche publique rendue par le
  // serveur porte déjà ces valeurs).
  const documentSourcesQuery = useQuery({
    queryKey: ["sale-document-fact-sources", id],
    queryFn: () =>
      import("@/lib/sale-document-fact-sources.client").then((module) =>
        module.getSaleDocumentFactSources(id),
      ),
    enabled: readFactSources,
    staleTime: 5 * 60_000,
    retry: 1,
  });
  // Pièces transmises par l'avocat poursuivant, mentionnées sans fichier, et pages des valeurs qu'il y a transmises :
  // pour un compte qui reçoit les pièces de la vente (offre Analyse, vente débloquée ; la base en est juge), relues
  // quand le compte ou son accès change. Module de lecture chargé au besoin, comme ci-dessus.
  const lawyerPiecesQuery = useQuery({
    queryKey: ["sale-lawyer-pieces", id, sessionKey, accessMode],
    queryFn: () =>
      import("@/lib/sale-lawyer-pieces.client").then((module) => module.getSaleLawyerPieces(id)),
    enabled: readFactSources && signedIn && accessMode !== "discovery",
    staleTime: 5 * 60_000,
    retry: 1,
  });
  // « Complété le… » : lue en même temps que la vente, jamais attendue. En retard, elle s'ajoute à la fiche affichée ;
  // en échec, la fiche s'en passe.
  const completionQuery = useQuery({
    queryKey: ["sale-completion", id, sessionKey, accessMode],
    queryFn: () =>
      import("@/lib/sale-completion.client").then((module) => module.getSaleCompletion(id)),
    enabled: signedIn && accessReady && accessMode !== "discovery",
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const lawyerSources = lawyerSourcesQuery.data;
  const documentSources = documentSourcesQuery.data;
  const lawyerPieces = lawyerPiecesQuery.data;
  const sale = useMemo(
    () =>
      loadedSale &&
      withLawyerPieces(
        withDocumentFactSources(withLawyerFactSources(loadedSale, lawyerSources), documentSources),
        lawyerPieces,
      ),
    [loadedSale, lawyerSources, documentSources, lawyerPieces],
  );
  // Les mentions ajoutées ne touchent aucun champ lu par la procédure : elle reste celle de l'aperçu.
  const preview = useMemo(
    () =>
      loadedPreview && {
        ...loadedPreview,
        sale: withDocumentFactSources(
          withLawyerFactSources(loadedPreview.sale, lawyerSources),
          documentSources,
        ),
      },
    [loadedPreview, lawyerSources, documentSources],
  );
  // The listing may already be in the cache (read while the rights were being checked): it only
  // counts as viewed once it can be displayed.
  const displayable = !authLoading && accessReady;
  useEffect(() => {
    if (displayable && sale?.id) markSaleViewed(sale.id);
  }, [displayable, sale?.id]);

  useEffect(() => {
    if (authLoading || !accessReady || !sale?.id) return;
    let frame = 0;
    const revealAnchor = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        let targetId: string;
        try {
          targetId = decodeURIComponent(window.location.hash.slice(1));
        } catch {
          return;
        }
        if (targetId)
          document
            .getElementById(targetId)
            ?.scrollIntoView({ behavior: "instant", block: "start" });
      });
    };
    revealAnchor();
    window.addEventListener("hashchange", revealAnchor);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("hashchange", revealAnchor);
    };
  }, [sale?.id, authLoading, accessReady]);

  if (!authLoading && authError && !session) {
    return (
      <GateScreen title="Connexion à vérifier">
        <AuthConnectionBanner
          loginHref={loginPathWithRedirect(loginReturnTo, { mode: "login", reason: "fiche" })}
        />
      </GateScreen>
    );
  }

  if (!authLoading && session && entitlementsError && !entitlementsData) {
    return (
      <GateScreen
        role="alert"
        title="Vos droits d’accès n’ont pas pu être vérifiés"
        description="Réessayez pour retrouver la version de l’annonce incluse dans votre offre."
      >
        <Button
          variant="primary"
          size="lg"
          disabled={entitlementsFetching}
          onClick={() => void retryEntitlements()}
        >
          {entitlementsFetching ? "Vérification…" : "Réessayer"}
        </Button>
      </GateScreen>
    );
  }
  // The server already rendered the public page of this sale. Keep it on screen
  // while the session is being restored: crawlers and signed-out visitors see
  // the real content immediately instead of a skeleton.
  const serverPreview = initialData?.preview?.sale.id === id ? initialData.preview : null;
  if (authLoading && serverPreview && !initialData?.sale) {
    return (
      <SalePublicPreview
        saleId={id}
        preview={serverPreview.sale}
        procedure={serverPreview.procedure}
        returnTo={returnTo}
        requestedHash={requestedHash}
        openFeeRegimes={openFeeRegimes}
        rentReference={rentReference}
        housingTension={housingTension}
        rentalYield={rentalYield}
        partialRights={partialRights}
        startingPriceFees={startingPriceFees}
        tribunalPath={tribunalPath}
        furtherLinks={furtherLinks}
        nextSalePrices={nextSalePrices}
        verifyingAccount={sessionHinted}
      />
    );
  }
  if (freeViewBeforeUnlock && !authLoading && accessReady && (isLoading || error)) {
    // Les bandeaux passent sous la barre de navigation fixe (6 rem, comme `scroll-padding-top`) :
    // en haut de page, elle masquait le bouton « Réessayer ».
    return (
      <>
        {error ? (
          <Notice
            tone="warning"
            role="alert"
            className="mx-auto mt-24 flex max-w-[1260px] flex-wrap items-center gap-3"
          >
            <p className="font-medium">
              Vente débloquée, mais le détail n’a pas pu être chargé. Votre déblocage est conservé.
            </p>
            <Button onClick={() => void refetch()} disabled={isFetching}>
              Réessayer
            </Button>
          </Notice>
        ) : (
          (autoUnlockNotice ?? (
            <Notice
              tone="success"
              role="status"
              className="mx-auto mt-24 max-w-[1260px] font-medium"
            >
              Vente débloquée. Chargement du détail…
            </Notice>
          ))
        )}
        <DiscoverySaleDetailView
          sale={freeViewBeforeUnlock}
          returnTo={returnTo}
          adjudicationStatisticsEnabled={adjudicationStatisticsEnabled}
          openFeeRegimes={openFeeRegimes}
          rentReference={rentReference}
          housingTension={housingTension}
          partialRights={partialRights}
          unlockStatus={unlockQuery.data ?? null}
          sheet={sheet}
          justUnlocked={justUnlocked}
          onSaleUnlocked={handleSaleUnlocked}
          onUnlockStatusStale={refreshUnlockStatus}
          purchaseReturn={purchaseReturn}
        />
      </>
    );
  }
  // Connecté : l'aperçu reste affiché tant que les droits et la fiche arrivent, au lieu d'un
  // squelette plein écran entre l'aperçu public et la fiche.
  if (
    serverPreview &&
    !initialData?.sale &&
    !authLoading &&
    session &&
    (!accessReady || isLoading)
  ) {
    return (
      <SalePublicPreview
        saleId={id}
        preview={serverPreview.sale}
        procedure={serverPreview.procedure}
        returnTo={returnTo}
        requestedHash={requestedHash}
        openFeeRegimes={openFeeRegimes}
        rentReference={rentReference}
        housingTension={housingTension}
        rentalYield={rentalYield}
        partialRights={partialRights}
        startingPriceFees={startingPriceFees}
        tribunalPath={tribunalPath}
        furtherLinks={furtherLinks}
        nextSalePrices={nextSalePrices}
        verifyingAccount
      />
    );
  }
  if (authLoading || entitlementsLoading || !accessReady || isLoading) {
    return <SaleDetailSkeleton />;
  }
  if (error) throw error;
  if (!sale && preview) {
    return (
      <SalePublicPreview
        saleId={id}
        preview={preview.sale}
        procedure={preview.procedure}
        returnTo={returnTo}
        requestedHash={requestedHash}
        openFeeRegimes={openFeeRegimes}
        rentReference={rentReference}
        housingTension={housingTension}
        rentalYield={rentalYield}
        partialRights={partialRights}
        startingPriceFees={startingPriceFees}
        tribunalPath={tribunalPath}
        furtherLinks={furtherLinks}
        nextSalePrices={nextSalePrices}
      />
    );
  }
  if (!sale && !session) {
    return (
      <GateScreen
        title="L’aperçu de cette annonce n’est pas disponible"
        description="Connectez-vous pour vérifier l’accès à la fiche complète."
      >
        <a
          href={loginPathWithRedirect(loginReturnTo, { reason: "fiche" })}
          className={buttonClasses({ variant: "primary", size: "lg" })}
        >
          Se connecter ou créer un compte
        </a>
        <a href={returnTo} className={buttonClasses({ size: "lg" })}>
          Retour aux résultats
        </a>
      </GateScreen>
    );
  }
  if (!sale) return <SaleNotFoundComponent />;

  if (accessMode === "unlocked") {
    return (
      <>
        {autoUnlockNotice}
        <UnlockedSaleDetailView
          sale={sale}
          returnTo={returnTo}
          adjudicationStatisticsEnabled={adjudicationStatisticsEnabled}
          openFeeRegimes={openFeeRegimes}
          rentReference={rentReference}
          housingTension={housingTension}
          partialRights={partialRights}
          unlockStatus={unlockQuery.data ?? null}
          justUnlocked={justUnlocked}
          pepiteKnown={serverPreview?.sale.pepite}
          completion={completionQuery.data}
        />
      </>
    );
  }
  return accessMode === "discovery" ? (
    <>
      {unlockEnabled && unlockQuery.isError ? (
        <Notice
          tone="warning"
          role="alert"
          className="mx-auto mt-4 flex max-w-[1260px] flex-wrap items-center gap-3"
        >
          <p className="font-medium">État de votre déblocage indisponible</p>
          <p>
            Si vous avez déjà débloqué cette vente, elle apparaîtra de nouveau dès que l’état sera
            relu.
          </p>
          <Button onClick={() => void unlockQuery.refetch()} disabled={unlockQuery.isFetching}>
            Réessayer
          </Button>
        </Notice>
      ) : null}
      <DiscoverySaleDetailView
        sale={sale}
        returnTo={returnTo}
        adjudicationStatisticsEnabled={adjudicationStatisticsEnabled}
        openFeeRegimes={openFeeRegimes}
        rentReference={rentReference}
        housingTension={housingTension}
        partialRights={partialRights}
        unlockStatus={unlockQuery.data ?? null}
        sheet={sheet}
        onSaleUnlocked={handleSaleUnlocked}
        onUnlockStatusStale={refreshUnlockStatus}
        purchaseReturn={purchaseReturn}
        pepiteKnown={serverPreview?.sale.pepite}
      />
    </>
  ) : (
    <AnalysisSaleDetailView
      sale={sale}
      returnTo={returnTo}
      adjudicationStatisticsEnabled={adjudicationStatisticsEnabled}
      openFeeRegimes={openFeeRegimes}
      rentReference={rentReference}
      housingTension={housingTension}
      partialRights={partialRights}
      pepiteKnown={serverPreview?.sale.pepite}
      completion={completionQuery.data}
    />
  );
}

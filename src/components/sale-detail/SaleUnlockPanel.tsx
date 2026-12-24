"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import LockKeyhole from "lucide-react/dist/esm/icons/lock-keyhole.js";
import LockKeyholeOpen from "lucide-react/dist/esm/icons/lock-keyhole-open.js";
import { Button, Card, Eyebrow, buttonClasses } from "@/components/ui/primitives";
import { OfferOpeningRequest } from "@/components/OfferOpeningRequestLazy";
import {
  UNLOCK_PANEL_ID,
  UNLOCK_PANEL_TITLE_ID,
} from "@/components/sale-detail/UnlockCallToAction";
import { SaleUnlockPurchaseChoices } from "@/components/sale-detail/SaleUnlockPurchaseChoices";
import type { SalePurchaseReturnPhase } from "@/components/sale-detail/use-sale-unlock-purchase-return";
import type { SaleUnlockPurchaseOfferState } from "@/hooks/use-sale-unlock-purchase-offer";
import { SaleUnlockQuotaReachedError, unlockSaleRequest } from "@/lib/client-api";
import { analysisSubscriptionTerms } from "@/lib/analysis-subscription-terms";
import { offersPathFromSale, UNLOCKED_SALES_PATH } from "@/lib/navigation";
import { nonBreakingUnits } from "@/lib/non-breaking-units";
import { trackProductEvent } from "@/lib/product-events";
import type { UnlockCeilingGap } from "@/lib/bid-ceiling-gaps";
import { ceilingTermText, ceilingTermWithArticleText } from "@/lib/fee-regime-labels";
import {
  SALE_NOT_UNLOCKABLE_TEXT,
  UNLOCK_CALL_TO_ACTION_LABEL,
  UNLOCK_QUOTA_REACHED_TITLE,
  saleUnlockOpening,
  unlockedItemsText,
  type SaleUnlockResult,
  type SaleUnlockStatus,
} from "@/lib/sale-unlocks";
import {
  UNLOCK_CHOICE_TEXT,
  UNLOCK_CONFIRMATION_TEXT,
  unlockQuotaReachedText,
} from "@/lib/sale-unlock-panel-texts";
import {
  SALE_PURCHASE_CREDITED_TEXT,
  SALE_PURCHASE_DELAYED_TEXT,
  SALE_PURCHASE_PENDING_TEXT,
  UNLOCK_CREDIT_CALL_TO_ACTION_LABEL,
  UNLOCK_CREDIT_CONFIRMATION_TEXT,
  UNLOCK_CREDIT_TEXT,
  UNLOCK_CREDIT_TITLE,
  unlockNextSaleText,
} from "@/lib/sale-unlock-purchase-texts";
import { userMessage } from "@/lib/user-messages";

/**
 * « Débloquer cette vente » : le déblocage d'une vente compris dans le compte Découverte.
 *
 * Un déblocage ouvre, pour cette vente seulement, de quoi préparer l'enchère. Il est consommé après
 * confirmation, une seule fois, et ne s'affiche jamais à un abonné Analyse. Pas de compte à rebours
 * ni de rareté artificielle : le compte gratuit en comprend un, et on le dit.
 */
/** Au-dessus du titre de la carte, dans chacun de ses états avant le déblocage. */
const UNLOCK_EYEBROW = "Déblocage du compte gratuit";
/** Retour du paiement de cette vente : titre et texte de la carte, selon ce que le serveur dit. */
const PURCHASE_RETURN = {
  pending: { title: "Ouverture de la vente", text: SALE_PURCHASE_PENDING_TEXT },
  delayed: { title: "Ouverture à confirmer", text: SALE_PURCHASE_DELAYED_TEXT },
  credited: { title: "Achat devenu un crédit", text: SALE_PURCHASE_CREDITED_TEXT },
} as const;
/** Au-dessus du titre quand il reste un crédit (vente achetée qui n'a pas eu lieu). */
const CREDIT_EYEBROW = "Crédit de déblocage";

export function SaleUnlockPanel({
  saleId,
  status,
  unlocked,
  opens = {
    ceiling: ceilingTermWithArticleText(),
    ceilingTerm: ceilingTermText(),
    statistics: true,
  },
  announce = false,
  purchaseReturn = null,
  offer,
  onStatusStale,
  onUnlocked,
}: {
  saleId: string;
  /** Situation du déblocage du compte ; absente tant qu'elle n'est pas connue (rien n'est affiché). */
  status: SaleUnlockStatus | null | undefined;
  /** La vente est déjà débloquée : le panneau rappelle ce qui est ouvert. */
  unlocked: boolean;
  /**
   * What this sale really offers once unlocked. `ceiling`: the name of the maximum amount with its
   * article (« l’enchère plafond », « l’offre plafond », from the fee regime of the sale; both while
   * the mode of a notarial sale is unknown), or `null` when the sale has no ceiling (no open fee
   * regime). `ceilingTerm`: the same name without article, for « Voir mon … » (never derived from
   * the first one).
   */
  opens?: {
    ceiling: string | null;
    ceilingTerm: string | null;
    statistics: boolean;
    /** La vente est une pépite : le détail du repère (montant, prix probable) fait partie de ce qui s'ouvre. */
    pepite?: boolean;
    /**
     * Ce qui empêchera (ou empêche) le plafond d'être chiffré (`unlockCeilingGap`) : dit avant la
     * confirmation, et le titre ne promet alors pas un plafond calculé. Information seulement : le
     * déblocage est décompté de la même façon.
     */
    ceilingGap?: UnlockCeilingGap | null;
  };
  /** The sale was unlocked a moment ago: move the focus to the result so it is announced. */
  announce?: boolean;
  /**
   * Back from the payment of this sale (`useSalePurchaseReturn`): `pending` while the server has not
   * confirmed the unlock, `delayed` once the re-reads are over. Nothing is offered meanwhile.
   */
  purchaseReturn?: SalePurchaseReturnPhase;
  /**
   * L'offre (achat de la vente, abonnement), lue une seule fois par la fiche : la carte en dit les
   * prix et, déblocage utilisé, les voies qu'elle ouvre (`saleUnlockOpening`).
   */
  offer: SaleUnlockPurchaseOfferState;
  /**
   * A refusal (409): the account state changed elsewhere. The refused unlock comes with the new state
   * (`status`), which the caller hands back as `status`; a refused purchase does not, and the state
   * is read again.
   */
  onStatusStale: (status?: SaleUnlockStatus) => void;
  onUnlocked: (result: SaleUnlockResult) => void;
}) {
  const items = unlockedItemsText(opens);
  const ceilingLabel = opens.ceiling;
  const gap = ceilingLabel ? (opens.ceilingGap ?? null) : null;
  // « L’enchère plafond », « L’offre plafond » ; « Le plafond » quand les deux termes restent possibles.
  const gapSubject =
    ceilingLabel && opens.ceilingTerm
      ? `${ceilingLabel.charAt(0).toUpperCase()}${ceilingLabel.slice(1)}`
      : "Le plafond";
  const [step, setStep] = useState<"idle" | "confirm" | "pending">("idle");
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState("");
  // Why a purchase was refused (409), kept while the card switches to the state read again.
  const [notice, setNotice] = useState<string | null>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // The button that opened the confirmation disappears: the focus moves to the confirmation.
  useEffect(() => {
    if (step === "confirm") confirmRef.current?.focus();
  }, [step]);
  useEffect(() => {
    if (announce && unlocked) headingRef.current?.focus();
  }, [announce, unlocked]);
  useEffect(() => {
    if (purchaseReturn) setLive(PURCHASE_RETURN[purchaseReturn].text);
  }, [purchaseReturn]);

  if (!status || status.analysisAccess) return null;
  // Kept mounted across the three states, so what happens (pending, spent quota) is announced.
  const liveRegion = (
    <p role="status" aria-live="polite" className="sr-only">
      {live}
    </p>
  );

  if (unlocked) {
    // What stays on Analyse, and the decision-aid reserve: always shown, under the result.
    const reserved =
      "Le partage d’un rapport par lien, l’export CSV et l’espace de travail restent réservés à l’offre Analyse.";
    const reserve = (
      <p className="mt-2 text-xs leading-relaxed text-ink-soft">
        Ces éléments sont une aide à la décision : ils ne constituent ni un conseil juridique ni un
        conseil financier
        {ceilingLabel
          ? `, et ${ceilingLabel} est une simulation fondée sur des hypothèses modifiables`
          : ""}
        .
      </p>
    );
    // The result first when the sale has a ceiling: what this unlock was for, then the way to it.
    // Both terms (« enchère plafond », « offre plafond ») are feminine; « plafond » alone is not.
    // Un plafond qui reste à compléter n'est pas annoncé comme débloqué : la vente l'est.
    const title =
      !ceilingLabel || gap
        ? "Cette vente est débloquée"
        : opens.ceilingTerm
          ? `Votre ${opens.ceilingTerm} est débloquée`
          : "Votre plafond est débloqué";
    return (
      <>
        {liveRegion}
        <Card
          as="section"
          id={UNLOCK_PANEL_ID}
          aria-labelledby={UNLOCK_PANEL_TITLE_ID}
          className="mt-4 scroll-mt-2 border-gold/40"
        >
          <Eyebrow className="flex items-center gap-2">
            <LockKeyholeOpen className="size-4" aria-hidden /> Vente débloquée
          </Eyebrow>
          <h2
            id={UNLOCK_PANEL_TITLE_ID}
            ref={headingRef}
            tabIndex={-1}
            className="mt-2 font-display text-2xl text-brand-navy focus:outline-none"
          >
            {title}
          </h2>
          {ceilingLabel ? (
            <>
              {gap ? (
                <p
                  data-testid="unlock-ceiling-gap"
                  className="mt-2 text-sm font-medium leading-relaxed text-brand-navy"
                >
                  {gap.refused
                    ? `Plafond non calculé : ${gap.reason}. Vous pouvez saisir votre prix au m² dans les hypothèses du plafond.`
                    : `${opens.ceilingTerm ? `Votre ${opens.ceilingTerm}` : "Votre plafond"} reste à compléter : ${gap.reason}.`}
                  {gap.surface
                    ? " Saisissez dans « Mon dossier » la surface lue dans les pièces pour la calculer."
                    : ""}
                </p>
              ) : null}
              {gap?.surface ? (
                <a
                  href="#mon-dossier"
                  className={buttonClasses({ variant: "primary", className: "mt-4" })}
                >
                  Saisir la surface lue dans les pièces
                </a>
              ) : gap ? null : (
                // L'ancre est dans le calcul de la fiche : le lien de section de la fiche ouvre l'onglet.
                <a
                  href="#calculation"
                  className={buttonClasses({ variant: "primary", className: "mt-4" })}
                >
                  {opens.ceilingTerm ? `Voir mon ${opens.ceilingTerm}` : "Voir mon plafond"}
                </a>
              )}
              <p className="mt-3 text-sm leading-relaxed text-ink-soft">
                Ouvert pour cette vente, tant qu’elle est en ligne (24 mois au plus).
              </p>
              <p className="mt-2 text-sm leading-relaxed text-ink-soft">
                Ce déblocage ouvre {items}. {reserved}
              </p>
              {reserve}
            </>
          ) : (
            <>
              <p className="mt-2 text-sm leading-relaxed text-ink-soft">
                Pour cette vente seulement : {items}. Elle reste accessible tant qu’elle est en
                ligne sur Immojudis, dans la limite de 24 mois. {reserved}
              </p>
              {reserve}
            </>
          )}
        </Card>
      </>
    );
  }

  // Back from the payment of this sale: only the server says when it is unlocked, and nothing else
  // is offered meanwhile (a second purchase of the same sale).
  if (purchaseReturn) {
    return (
      <>
        {liveRegion}
        <Card
          as="section"
          id={UNLOCK_PANEL_ID}
          aria-labelledby={UNLOCK_PANEL_TITLE_ID}
          className="mt-4 scroll-mt-2"
        >
          <Eyebrow className="flex items-center gap-2">
            <LockKeyhole className="size-4" aria-hidden /> Achat de cette vente
          </Eyebrow>
          <h2
            id={UNLOCK_PANEL_TITLE_ID}
            tabIndex={-1}
            className="mt-2 font-display text-2xl text-brand-navy focus:outline-none"
          >
            {PURCHASE_RETURN[purchaseReturn].title}
          </h2>
          <p
            data-testid="sale-purchase-return"
            className="mt-2 text-sm font-medium leading-relaxed text-brand-navy"
          >
            {PURCHASE_RETURN[purchaseReturn].text}
          </p>
          {purchaseReturn === "delayed" ? (
            <div className="mt-4 flex flex-wrap gap-3">
              <Button variant="primary" onClick={() => window.location.reload()}>
                Recharger la page
              </Button>
              <Link href="/contact" className={buttonClasses()}>
                Écrire au support
              </Link>
            </div>
          ) : purchaseReturn === "credited" ? (
            <Link
              href="/sales"
              className={buttonClasses({ variant: "primary", className: "mt-4" })}
            >
              Choisir une autre vente
            </Link>
          ) : null}
        </Card>
      </>
    );
  }

  const noticeBlock = notice ? (
    <p data-testid="sale-unlock-notice" className="mt-2 text-sm font-medium text-brand-navy">
      {notice}
    </p>
  ) : null;

  // The free sheet is online but the database would refuse the unlock (« Vente introuvable »):
  // say so instead of offering a button that ends on an error.
  if (!status.unlockable) {
    return (
      <>
        {liveRegion}
        <Card as="section" aria-labelledby={UNLOCK_PANEL_TITLE_ID} className="mt-4">
          <Eyebrow className="flex items-center gap-2">
            <LockKeyhole className="size-4" aria-hidden /> {UNLOCK_EYEBROW}
          </Eyebrow>
          <h2 id={UNLOCK_PANEL_TITLE_ID} className="mt-2 font-display text-2xl text-brand-navy">
            Débloquer cette vente
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-ink-soft">{SALE_NOT_UNLOCKABLE_TEXT}</p>
        </Card>
      </>
    );
  }

  // What the card offers to open the sale: the free unlock, a credit (a purchased sale that did not
  // take place, through the same route and the same two-step confirmation), or what the offer opens.
  const opening = saleUnlockOpening({
    status,
    paymentReturn: Boolean(purchaseReturn),
    offer,
  });
  const withCredit = opening === "credit";

  function refusePurchase(text: string) {
    setNotice(text);
    setLive(text);
    onStatusStale();
  }

  async function confirmUnlock() {
    trackProductEvent("sale_unlock_confirmed");
    setStep("pending");
    setError(null);
    setNotice(null);
    setLive("Déblocage en cours…");
    try {
      const result = await unlockSaleRequest(saleId);
      setStep("idle");
      setLive("Vente débloquée.");
      onUnlocked(result);
    } catch (failure) {
      setStep("idle");
      if (failure instanceof SaleUnlockQuotaReachedError) {
        onStatusStale(failure.status);
        // The subscription is not read here: the sentence without it is true in every case.
        setLive(`${UNLOCK_QUOTA_REACHED_TITLE}. ${unlockQuotaReachedText()}`);
        return;
      }
      setLive("");
      setError(userMessage(failure, "Le déblocage n’a pas pu être effectué. Réessayez."));
    }
  }

  if (opening !== "free" && opening !== "credit") {
    // Ce qui est fermé : le plafond de la vente quand il serait chiffré une fois la vente ouverte
    // (« Enchère plafond », « Offre plafond », ou les deux tant que le mode est inconnu), sinon
    // l'analyse complète (vente sans plafond, plafond qui resterait à compléter).
    const closedSubject =
      ceilingLabel && opens.ceilingTerm && !gap
        ? `${opens.ceilingTerm.charAt(0).toUpperCase()}${opens.ceilingTerm.slice(1)}`
        : "Analyse complète";
    return (
      <>
        {liveRegion}
        <Card
          as="section"
          id={UNLOCK_PANEL_ID}
          aria-labelledby={UNLOCK_PANEL_TITLE_ID}
          className="mt-4 scroll-mt-2"
        >
          <Eyebrow className="flex items-center gap-2">
            <LockKeyhole className="size-4" aria-hidden /> {UNLOCK_EYEBROW}
          </Eyebrow>
          <h2
            id={UNLOCK_PANEL_TITLE_ID}
            tabIndex={-1}
            className="mt-2 font-display text-2xl text-brand-navy focus:outline-none"
          >
            {closedSubject} : fermée pour cette vente
          </h2>
          {noticeBlock}
          <ExhaustedNotice
            saleId={saleId}
            opening={opening}
            offer={offer}
            credits={status.credits ?? 0}
            items={items}
            gapWarning={gap ? <CeilingGapWarning subject={gapSubject} gap={gap} /> : null}
            onConflict={refusePurchase}
            onAnnounce={setLive}
          />
        </Card>
      </>
    );
  }

  return (
    <>
      {liveRegion}
      <Card
        as="section"
        id={UNLOCK_PANEL_ID}
        aria-labelledby={UNLOCK_PANEL_TITLE_ID}
        className="mt-4 scroll-mt-2"
      >
        <Eyebrow className="flex items-center gap-2">
          <LockKeyhole className="size-4" aria-hidden />{" "}
          {withCredit ? CREDIT_EYEBROW : UNLOCK_EYEBROW}
        </Eyebrow>
        <h2
          id={UNLOCK_PANEL_TITLE_ID}
          tabIndex={-1}
          className="mt-2 font-display text-2xl text-brand-navy focus:outline-none"
        >
          {withCredit ? UNLOCK_CREDIT_TITLE : "Débloquer cette vente"}
        </h2>
        {noticeBlock}
        {withCredit ? (
          <>
            <p className="mt-2 text-sm font-medium text-brand-navy">{UNLOCK_CREDIT_TEXT}</p>
            <p className="mt-2 text-sm leading-relaxed text-ink-soft">
              Ouvre, pour cette vente seulement : {items}. Elle reste accessible tant qu’elle est en
              ligne, dans la limite de 24 mois.
            </p>
          </>
        ) : (
          <>
            <p className="mt-2 text-sm leading-relaxed text-ink-soft">
              Ouvre, pour cette vente seulement : {items}. Elle reste accessible tant qu’elle est en
              ligne, dans la limite de 24 mois. Compris dans le compte Découverte, sans carte
              bancaire.
            </p>
            <p className="mt-2 text-sm font-medium text-brand-navy">{UNLOCK_CHOICE_TEXT}</p>
            <NextSaleHint saleId={saleId} offer={offer} />
          </>
        )}
        {step === "idle" ? (
          <Button
            variant="primary"
            className="mt-4"
            onClick={() => {
              setError(null);
              setStep("confirm");
            }}
          >
            {withCredit ? UNLOCK_CREDIT_CALL_TO_ACTION_LABEL : UNLOCK_CALL_TO_ACTION_LABEL}
          </Button>
        ) : (
          <div
            role="group"
            aria-label="Confirmer le déblocage"
            className="mt-4 rounded-lg border border-gold/40 bg-surface-tint p-4"
          >
            <p className="text-sm leading-relaxed text-brand-navy">
              {withCredit ? UNLOCK_CREDIT_CONFIRMATION_TEXT : UNLOCK_CONFIRMATION_TEXT}
            </p>
            {gap ? <CeilingGapWarning subject={gapSubject} gap={gap} /> : null}
            {ceilingLabel ? (
              <p className="mt-2 text-sm leading-relaxed text-brand-navy">
                Si l’annonce ne les donne pas, les frais sont estimés : vous pourrez les corriger
                ensuite.
              </p>
            ) : null}
            <p className="mt-2 text-xs leading-relaxed text-ink-soft">
              Le déblocage est enregistré sur votre compte (vente et date).{" "}
              <Link href="/privacy" className="font-semibold underline underline-offset-4">
                Politique de confidentialité
              </Link>
            </p>
            <div className="mt-3 flex flex-wrap gap-3">
              <Button
                ref={confirmRef}
                variant="primary"
                onClick={() => void confirmUnlock()}
                disabled={step === "pending"}
              >
                {step === "pending" ? "Déblocage en cours…" : "Confirmer le déblocage"}
              </Button>
              <Button
                variant="secondary"
                onClick={() => setStep("idle")}
                disabled={step === "pending"}
              >
                Annuler
              </Button>
            </div>
          </div>
        )}
        {error ? (
          <p role="alert" className="mt-3 text-sm text-red-700">
            {error}
          </p>
        ) : null}
      </Card>
    </>
  );
}

/**
 * On the card of the free unlock, before and during the confirmation: the prices of what comes
 * next, with the way to the offers. It is not the last sale the account can open, and no account
 * should have to spend its unlock to learn what the next sale costs. Shown only once the purchase
 * of a single sale is really open (price read from the offer); the subscription price is added
 * only when the subscription can really be bought.
 */
function NextSaleHint({ saleId, offer }: { saleId: string; offer: SaleUnlockPurchaseOfferState }) {
  const purchase = offer.status === "ready" ? offer.purchase : null;
  const shown = purchase !== null;
  useEffect(() => {
    if (shown) trackProductEvent("prices_viewed", { spent: false });
  }, [shown]);
  if (offer.status !== "ready" || !purchase) return null;
  return (
    <p data-testid="unlock-next-sale" className="mt-2 text-sm leading-relaxed text-ink-soft">
      {nonBreakingUnits(
        unlockNextSaleText(purchase.label, offer.analysisOpen ? offer.analysisLabel : null),
      )}{" "}
      <Link
        href={offersPathFromSale(saleId, "#tarifs")}
        className="font-semibold text-gold-text underline underline-offset-4"
      >
        Voir les tarifs
      </Link>
    </p>
  );
}

/**
 * Ce que l'ouverture de la vente lui ferait, dit avant tout bouton : le plafond restera à compléter ou
 * non calculé (`unlockCeilingGap`), avec le motif. Information seulement : ni le décompte ni le prix n'en dépendent.
 */
function CeilingGapWarning({ subject, gap }: { subject: string; gap: UnlockCeilingGap }) {
  return (
    <p
      data-testid="unlock-ceiling-gap"
      className="mt-2 text-sm font-semibold leading-relaxed text-brand-navy"
    >
      {gap.refused
        ? `Plafond non calculé : ${gap.reason}. Après le déblocage, vous pourrez saisir votre prix au m².`
        : `${subject} restera à compléter : ${gap.reason}.`}
      {gap.surface
        ? " Vous pourrez saisir dans « Mon dossier » la surface lue dans les pièces."
        : ""}
    </p>
  );
}

/**
 * Unlock spent on another sale: the way to that sale, what opening this one gives, the ceiling gap
 * if any, then how to open it (`opening`, from the offer read; never a price written here):
 *  - purchase of a single sale open: its price, with the subscription's when it can be bought, and
 *    « Ouvrir cette vente pour … », which only opens the summary before payment;
 *  - subscription alone: the way to the offer;
 *  - nothing open: the sentence and the opening request;
 *  - offer being read: nothing yet (no link to a page that may not sell it); offer unreadable: the
 *    sentence true in every case and the way to the offers page, never « pas encore ouverte ».
 */
function ExhaustedNotice({
  saleId,
  opening,
  offer,
  credits,
  items,
  gapWarning,
  onConflict,
  onAnnounce,
}: {
  saleId: string;
  /** La voie que l'offre ouvre (`saleUnlockOpening`) ; `null` : aucune, ou offre pas encore lue. */
  opening: "purchase" | "subscription" | null;
  offer: SaleUnlockPurchaseOfferState;
  credits: number;
  /** Ce que l'ouverture donne sur cette vente (`unlockedItemsText`). */
  items: string;
  /** La mention « … restera à compléter », placée avant tout bouton ; `null` sans écart. */
  gapWarning: ReactNode;
  onConflict: (text: string) => void;
  onAnnounce: (text: string) => void;
}) {
  const purchaseOffer =
    opening === "purchase" && offer.status === "ready" && offer.purchase
      ? { ...offer, purchase: offer.purchase }
      : null;
  return (
    <>
      <p className="mt-2 text-sm leading-relaxed text-brand-navy">
        {UNLOCK_QUOTA_REACHED_TITLE}.{" "}
        <Link
          href={UNLOCKED_SALES_PATH}
          className="inline-flex min-h-11 items-center font-semibold text-gold-text underline underline-offset-4"
        >
          Voir la vente débloquée
        </Link>
      </p>
      <p className="mt-2 text-sm leading-relaxed text-ink-soft">
        {purchaseOffer
          ? `L’achat de cette vente ouvre, pour elle seulement : ${items}. Elle reste accessible tant qu’elle est en ligne, dans la limite de 24 mois.`
          : `Sur cette vente : ${items}.`}
      </p>
      {gapWarning}
      {purchaseOffer ? (
        <SaleUnlockPurchaseChoices
          saleId={saleId}
          credits={credits}
          offer={purchaseOffer}
          onConflict={onConflict}
          onAnnounce={onAnnounce}
        />
      ) : opening === "subscription" && offer.status === "ready" ? (
        <>
          <p className="mt-3 text-sm leading-relaxed text-ink-soft">
            {unlockQuotaReachedText({ analysisOpen: true })} L’offre Analyse est un{" "}
            {nonBreakingUnits(analysisSubscriptionTerms(offer.analysisLabel))}.
          </p>
          <Link
            href={offersPathFromSale(saleId)}
            className={buttonClasses({ variant: "primary", className: "mt-4" })}
          >
            Voir l’offre Analyse
          </Link>
        </>
      ) : offer.status === "ready" ? (
        <>
          <p className="mt-3 text-sm leading-relaxed text-ink-soft">
            {unlockQuotaReachedText()} L’offre Analyse n’est pas encore ouverte à la souscription.
          </p>
          <div className="mt-4 max-w-sm">
            <OfferOpeningRequest source="sale_page" className="mt-0" />
          </div>
        </>
      ) : offer.status === "error" ? (
        <>
          <p className="mt-3 text-sm leading-relaxed text-ink-soft">{unlockQuotaReachedText()}</p>
          <Link href={offersPathFromSale(saleId)} className={buttonClasses({ className: "mt-4" })}>
            Voir l’offre Analyse
          </Link>
        </>
      ) : null}
    </>
  );
}

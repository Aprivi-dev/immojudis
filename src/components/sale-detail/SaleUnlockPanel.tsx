"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import LockKeyhole from "lucide-react/dist/esm/icons/lock-keyhole.js";
import LockKeyholeOpen from "lucide-react/dist/esm/icons/lock-keyhole-open.js";
import { Button, buttonClasses } from "@/components/ui/primitives";
import { OfferOpeningRequest } from "@/components/OfferOpeningRequestLazy";
import {
  UNLOCK_PANEL_ID,
  UNLOCK_PANEL_TITLE_ID,
} from "@/components/sale-detail/UnlockCallToAction";
import { SaleUnlockPurchaseChoices } from "@/components/sale-detail/SaleUnlockPurchaseChoices";
import { SaleSheetSummary } from "@/components/sale-detail/SaleSheetSummary";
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
  saleUnlockOpening,
  unlockedItemsText,
  type SaleUnlockResult,
  type SaleUnlockStatus,
} from "@/lib/sale-unlocks";
import { isSparseSheet, sheetOpenedItems, type SaleSheetContents } from "@/lib/sale-sheet-contents";
import { SALE_UNLOCK_QUOTA_MESSAGE } from "@/lib/sale-unlock-quota-message";
import {
  UNLOCK_CHOICE_PARTIAL_TEXT,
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
const LAND_CEILING_TEXT = "Plafond non calculé pour un terrain.";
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
  contents = null,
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
  /** Ce que contient la fiche : rien n'est promis au-delà. `null` : inconnu. */
  contents?: SaleSheetContents | null;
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
  const ceilingLabel = opens.ceiling;
  const gap = ceilingLabel ? (opens.ceilingGap ?? null) : null;
  const opened = sheetOpenedItems(contents);
  // Un plafond qui resterait à compléter a sa propre phrase : il n'est pas dans ce qui s'ouvre.
  const items = unlockedItemsText({ ...opens, ...opened, ceiling: gap ? null : ceilingLabel });
  const complete = opened.pieces && opened.estimate;
  // Sans pièce publiée, il n'y a pas de surface à y lire.
  const surfaceToEnter = opened.pieces
    ? "la surface lue dans les pièces"
    : "la surface du bien, si vous la connaissez";
  // L'avertissement d'une fiche presque vide énumère déjà ce qui s'ouvre.
  const opensText = isSparseSheet(contents)
    ? "L’ouverture vaut pour cette vente seulement."
    : `Ouvre, pour cette vente seulement : ${items}.`;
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
    // The amount itself is in the decision panel, next to this block: only the title names it.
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
        <section
          id={UNLOCK_PANEL_ID}
          aria-labelledby={UNLOCK_PANEL_TITLE_ID}
          className="mt-8 max-w-[78ch] text-note leading-relaxed text-ink-soft"
        >
          <h2
            id={UNLOCK_PANEL_TITLE_ID}
            ref={headingRef}
            tabIndex={-1}
            className="flex items-center gap-2 text-base font-semibold tracking-normal text-foreground [font-family:inherit] [font-size-adjust:none] focus:outline-none"
          >
            <LockKeyholeOpen className="size-4 shrink-0" aria-hidden />
            {title}
          </h2>
          {gap ? (
            <p
              data-testid="unlock-ceiling-gap"
              className="mt-2 text-base font-medium leading-relaxed text-foreground"
            >
              {gap.land
                ? LAND_CEILING_TEXT
                : gap.refused
                  ? `Plafond non calculé : ${gap.reason}. Vous pouvez saisir votre prix au m² dans les hypothèses du plafond.`
                  : `${opens.ceilingTerm ? `Votre ${opens.ceilingTerm}` : "Votre plafond"} reste à compléter : ${gap.reason}.`}
              {gap.surface
                ? ` Saisissez dans « Mon dossier » ${surfaceToEnter} pour la calculer.`
                : ""}
            </p>
          ) : null}
          {gap?.surface ? (
            <a href="#mon-dossier" className={buttonClasses({ className: "my-2" })}>
              Saisir la surface lue dans les pièces
            </a>
          ) : null}
          <p className="mt-1">
            Ouvert pour cette vente, tant qu’elle est en ligne (24 mois au plus) : {items}. Le
            partage d’un rapport par lien, l’export CSV et l’espace de travail restent réservés à
            l’offre Analyse.
          </p>
          <p className="mt-1">
            Ces éléments sont une aide à la décision : ils ne constituent ni un conseil juridique ni
            un conseil financier
            {ceilingLabel
              ? `, et ${ceilingLabel} est une simulation fondée sur des hypothèses modifiables`
              : ""}
            .
          </p>
        </section>
      </>
    );
  }

  // Back from the payment of this sale: only the server says when it is unlocked, and nothing else
  // is offered meanwhile (a second purchase of the same sale).
  if (purchaseReturn) {
    return (
      <>
        {liveRegion}
        <UnlockField
          id={UNLOCK_PANEL_ID}
          eyebrow="Achat de cette vente"
          title={PURCHASE_RETURN[purchaseReturn].title}
        >
          <p data-testid="sale-purchase-return" className="mt-2 font-medium leading-relaxed">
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
        </UnlockField>
      </>
    );
  }

  const noticeBlock = notice ? (
    <p data-testid="sale-unlock-notice" className="mt-2 font-medium">
      {notice}
    </p>
  ) : null;

  // The free sheet is online but the database would refuse the unlock (« Vente introuvable »):
  // say so instead of offering a button that ends on an error.
  if (!status.unlockable) {
    return (
      <>
        {liveRegion}
        <UnlockField eyebrow={UNLOCK_EYEBROW} title="Débloquer cette vente">
          <p className="mt-2 leading-relaxed text-ink-soft">{SALE_NOT_UNLOCKABLE_TEXT}</p>
        </UnlockField>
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
        setLive(`${SALE_UNLOCK_QUOTA_MESSAGE} ${unlockQuotaReachedText()}`);
        return;
      }
      setLive("");
      setError(userMessage(failure, "Le déblocage n’a pas pu être effectué. Réessayez."));
    }
  }

  if (opening !== "free" && opening !== "credit") {
    // « Chiffrer » seulement quand le plafond serait calculé une fois la vente ouverte : une vente
    // sans plafond, ou dont il resterait à compléter, ne promet pas un chiffre.
    const title =
      ceilingLabel && !gap
        ? "Chiffrer aussi cette vente"
        : complete
          ? "Analyse complète : fermée pour cette vente"
          : "Analyse : fermée pour cette vente";
    return (
      <>
        {liveRegion}
        <UnlockField id={UNLOCK_PANEL_ID} eyebrow={UNLOCK_EYEBROW} title={title}>
          {noticeBlock}
          <ExhaustedNotice
            saleId={saleId}
            opening={opening}
            offer={offer}
            credits={status.credits ?? 0}
            items={items}
            contents={contents}
            gapWarning={
              gap ? (
                <CeilingGapWarning subject={gapSubject} gap={gap} surfaceToEnter={surfaceToEnter} />
              ) : null
            }
            onConflict={refusePurchase}
            onAnnounce={setLive}
          />
        </UnlockField>
      </>
    );
  }

  return (
    <>
      {liveRegion}
      <UnlockField
        id={UNLOCK_PANEL_ID}
        eyebrow={withCredit ? CREDIT_EYEBROW : UNLOCK_EYEBROW}
        title={withCredit ? UNLOCK_CREDIT_TITLE : "Débloquer cette vente"}
      >
        {noticeBlock}
        {withCredit ? (
          <>
            <p className="mt-2 font-medium">{UNLOCK_CREDIT_TEXT}</p>
            <p className="mt-2 leading-relaxed text-ink-soft">
              {opensText} Elle reste accessible tant qu’elle est en ligne, dans la limite de 24
              mois.
            </p>
          </>
        ) : (
          <>
            <p className="mt-2 leading-relaxed text-ink-soft">
              {opensText} Elle reste accessible tant qu’elle est en ligne, dans la limite de 24
              mois. Compris dans le compte Découverte, sans carte bancaire.
            </p>
            <p className="mt-2 font-medium">
              {complete ? UNLOCK_CHOICE_TEXT : UNLOCK_CHOICE_PARTIAL_TEXT}
            </p>
            <NextSaleHint saleId={saleId} offer={offer} />
          </>
        )}
        {contents ? <SaleSheetSummary contents={contents} items={items} /> : null}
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
            className="mt-6 border-t border-rule pt-5"
          >
            <p className="leading-relaxed">
              {withCredit ? UNLOCK_CREDIT_CONFIRMATION_TEXT : UNLOCK_CONFIRMATION_TEXT}
            </p>
            {gap ? (
              <CeilingGapWarning subject={gapSubject} gap={gap} surfaceToEnter={surfaceToEnter} />
            ) : null}
            {ceilingLabel ? (
              <p className="mt-2 leading-relaxed">
                Si l’annonce ne les donne pas, les frais sont estimés : vous pourrez les corriger
                ensuite.
              </p>
            ) : null}
            <p className="mt-2 text-note leading-relaxed text-ink-soft">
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
          <p role="alert" className="mt-3 text-danger">
            {error}
          </p>
        ) : null}
      </UnlockField>
    </>
  );
}

/** La carte du déblocage : son titre, ce qu'il ouvre et comment. */
function UnlockField({
  id,
  eyebrow,
  title,
  children,
}: {
  /** L'ancre des liens « Voir comment l'ouvrir », quand il y a de quoi ouvrir la vente. */
  id?: string;
  eyebrow: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={UNLOCK_PANEL_TITLE_ID}
      className="mt-10 grid scroll-mt-2 gap-5 bg-surface p-6 sm:p-8"
    >
      <div>
        <p className="flex items-center gap-2 font-semibold text-gold-text">
          <LockKeyhole className="size-4" aria-hidden /> {eyebrow}
        </p>
        <h2 id={UNLOCK_PANEL_TITLE_ID} tabIndex={-1} className="title-row mt-2 focus:outline-none">
          {title}
        </h2>
      </div>
      <div className="max-w-[78ch] [&>:first-child]:mt-0">{children}</div>
    </section>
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
    <p data-testid="unlock-next-sale" className="mt-2 leading-relaxed text-ink-soft">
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
function CeilingGapWarning({
  subject,
  gap,
  surfaceToEnter,
}: {
  subject: string;
  gap: UnlockCeilingGap;
  surfaceToEnter: string;
}) {
  return (
    <p data-testid="unlock-ceiling-gap" className="mt-2 font-semibold leading-relaxed">
      {gap.land
        ? LAND_CEILING_TEXT
        : gap.refused
          ? `Plafond non calculé : ${gap.reason}. Après le déblocage, vous pourrez saisir votre prix au m².`
          : `${subject} restera à compléter : ${gap.reason}.`}
      {gap.surface ? ` Vous pourrez saisir dans « Mon dossier » ${surfaceToEnter}.` : ""}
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
  contents,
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
  contents: SaleSheetContents | null;
  /** La mention « … restera à compléter », placée avant tout bouton ; `null` sans écart. */
  gapWarning: ReactNode;
  onConflict: (text: string) => void;
  onAnnounce: (text: string) => void;
}) {
  const purchaseOffer =
    opening === "purchase" && offer.status === "ready" && offer.purchase
      ? { ...offer, purchase: offer.purchase }
      : null;
  const sparse = isSparseSheet(contents);
  const opensText = sparse
    ? "L’achat vaut pour cette vente seulement."
    : `L’achat de cette vente ouvre, pour elle seulement : ${items}.`;
  return (
    <>
      <p className="mt-2 leading-relaxed">
        {SALE_UNLOCK_QUOTA_MESSAGE}{" "}
        <Link
          href={UNLOCKED_SALES_PATH}
          className="inline-flex min-h-11 items-center font-semibold text-gold-text underline underline-offset-4"
        >
          Voir la vente débloquée
        </Link>
      </p>
      {purchaseOffer || !sparse ? (
        <p className="mt-2 leading-relaxed text-ink-soft">
          {purchaseOffer
            ? `${opensText} Elle reste accessible tant qu’elle est en ligne, dans la limite de 24 mois.`
            : `Sur cette vente : ${items}.`}
        </p>
      ) : null}
      {gapWarning}
      {contents && !purchaseOffer ? <SaleSheetSummary contents={contents} items={items} /> : null}
      {purchaseOffer ? (
        <SaleUnlockPurchaseChoices
          saleId={saleId}
          credits={credits}
          offer={purchaseOffer}
          items={items}
          contents={contents}
          onConflict={onConflict}
          onAnnounce={onAnnounce}
        />
      ) : opening === "subscription" && offer.status === "ready" ? (
        <>
          <p className="mt-3 leading-relaxed text-ink-soft">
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
          <p className="mt-3 leading-relaxed text-ink-soft">
            {unlockQuotaReachedText()} L’offre Analyse n’est pas encore ouverte à la souscription.
          </p>
          <div className="mt-4 max-w-sm">
            <OfferOpeningRequest source="sale_page" className="mt-0" />
          </div>
        </>
      ) : offer.status === "error" ? (
        <>
          <p className="mt-3 leading-relaxed text-ink-soft">{unlockQuotaReachedText()}</p>
          <Link href={offersPathFromSale(saleId)} className={buttonClasses({ className: "mt-4" })}>
            Voir l’offre Analyse
          </Link>
        </>
      ) : null}
    </>
  );
}

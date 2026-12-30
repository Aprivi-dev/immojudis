"use client";

import Link from "next/link";
import { formatPrice } from "@/lib/format";
import { describeMarketGap } from "@/lib/market-gap";
import {
  isMarketGapPosition,
  MARKET_GAP_BAND_LABELS,
  MARKET_GAP_BAND_METHOD_LABEL,
  MARKET_GAP_BAND_METHOD_PATH,
  MARKET_GAP_BAND_STARTING_PRICE_NOTE,
  type PublicMarketGapBand,
} from "@/lib/market-gap-band";
import type { SalePlausibilityInput } from "@/lib/sale-plausibility";
import type { ValuePreview } from "@/lib/value-preview";
import { MarketGapPlausibilityNotice } from "./MarketGapPlausibilityNotice";
import styles from "./SaleOverview.module.css";
import { VisitorSignupInvite } from "./VisitorSignupInvite";

/**
 * « Repère marché » : la fourchette de valeur estimée du bien (ventes comparables DVF) et ce qu'elle
 * dit de la mise à prix, lues sur le même aperçu de valeur que le panneau de décision
 * (`/api/value-preview`). Bien occupé ou d'occupation inconnue : la phrase de `describeMarketGap` ;
 * écart aberrant : ce qui est à vérifier dans l'annonce (`MarketGapPlausibilityNotice`). Un compte
 * gratuit, sur une vente qu'il n'a pas débloquée, ne lit que le niveau d'écart (`band`), sans montant.
 * Vente sans estimation : `missing` le dit. Un visiteur voit l'invitation à créer un compte.
 */
export function MarketReference({
  startingPrice,
  preview,
  band = null,
  missing = null,
  loading = false,
  signupHref = null,
  startLabel = "La mise à prix",
  sale = null,
}: {
  startingPrice: number | null;
  /** Champs de la vente affichés sur la fiche, lus pour un écart aberrant seulement. */
  sale?: SalePlausibilityInput | null;
  /** Le nom du prix de départ en début de phrase (« La première offre possible »…). */
  startLabel?: string;
  preview: ValuePreview | null;
  /** Compte gratuit, vente non débloquée : le niveau d'écart seul, à la place de la fourchette. */
  band?: PublicMarketGapBand | null;
  /** Compte gratuit, vente non débloquée et sans estimation : ce qui se lit à la place ; `null` : rien. */
  missing?: string | null;
  loading?: boolean;
  /** Visiteur : lien d'inscription à la place de la fourchette. */
  signupHref?: string | null;
}) {
  if (signupHref) {
    return (
      <div className={styles.marketReference}>
        <p className="font-semibold">Repère marché</p>
        <p className={styles.marketRange}>
          La fourchette de valeur estimée du bien est réservée à l’offre Analyse et aux ventes
          débloquées. <VisitorSignupInvite href={signupHref} />.
        </p>
      </div>
    );
  }
  if (loading) {
    return (
      <div className={styles.marketReference}>
        <p className="font-semibold">Repère marché</p>
        <p className={styles.muted}>Calcul de la fourchette de valeur…</p>
      </div>
    );
  }
  if (!preview?.available || preview.lowEur == null || preview.highEur == null) {
    if (!band) {
      return missing ? (
        <div className={styles.marketReference}>
          <p className="font-semibold">Repère marché</p>
          <p className={styles.muted}>{missing}</p>
        </div>
      ) : null;
    }
    return (
      <div className={styles.marketReference} data-testid="market-reference" data-band={band}>
        <p className="font-semibold">Repère marché</p>
        <p className={styles.marketRange}>{MARKET_GAP_BAND_LABELS[band]}</p>
        <p className={styles.muted}>
          {isMarketGapPosition(band) ? `${MARKET_GAP_BAND_STARTING_PRICE_NOTE} ` : null}
          <Link
            href={MARKET_GAP_BAND_METHOD_PATH}
            className="font-semibold text-gold-text underline underline-offset-4"
          >
            {MARKET_GAP_BAND_METHOD_LABEL}
          </Link>
        </p>
      </div>
    );
  }

  const low = preview.lowEur;
  const high = preview.highEur;
  const gapSentence = describeMarketGap(preview);
  const comparable =
    startingPrice != null &&
    startingPrice > 0 &&
    preview.gapWithheld == null &&
    preview.discountPct != null;
  const range = `${formatPrice(low)} – ${formatPrice(high)}`;

  return (
    <div className={styles.marketReference} data-testid="market-reference">
      <p className="font-semibold">Repère marché</p>
      <p className={styles.marketRange}>
        {preview.discountNotSignificant ? (
          <>Fourchette indicative, sous réserve des points ci-dessous : {range}</>
        ) : (
          <>
            Fourchette indicative de la valeur du bien : <strong>{range}</strong>
          </>
        )}
      </p>
      {preview.discountNotSignificant ? (
        <MarketGapPlausibilityNotice
          sale={sale}
          startLabel={startLabel}
          startingPricePerM2={preview.startingPricePerM2}
        />
      ) : (
        <p className={styles.muted}>
          {comparable
            ? `${startLabel} n’est pas le prix d’achat probable : c’est un point de départ.`
            : gapSentence}
        </p>
      )}
    </div>
  );
}

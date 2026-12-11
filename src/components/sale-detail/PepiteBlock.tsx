"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import Check from "lucide-react/dist/esm/icons/check.js";
import CircleHelp from "lucide-react/dist/esm/icons/circle-help.js";
import Info from "lucide-react/dist/esm/icons/info.js";
import Lock from "lucide-react/dist/esm/icons/lock.js";
import { PepiteIcon } from "@/components/PepiteBadge";
import { SaleSignalFeedback } from "@/components/SaleSignalFeedback";
import { formatDate, formatPrice } from "@/lib/format";
import {
  PEPITE_ANCHOR,
  PEPITE_EXPLANATION,
  PEPITE_METHOD_LINK_LABEL,
  PEPITE_METHOD_PATH,
} from "@/lib/pepite-copy";
import type { PepiteCriterionView, PepiteFloodView, PepitePayload } from "@/lib/sale-pepite-view";

const METHOD_LINK =
  "font-semibold text-gold-text underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft";

function CriteriaList({
  label,
  items,
  className = "text-sm",
}: {
  label: string;
  items: PepiteCriterionView[];
  className?: string;
}) {
  return (
    <ul aria-label={label} className={`grid gap-x-6 gap-y-1.5 lg:grid-cols-2 ${className}`}>
      {items.map((criterion) => (
        <li key={criterion.id} className="flex items-start gap-2 text-foreground">
          {criterion.state === "pass" ? (
            <>
              <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
              <span className="sr-only">Rempli : </span>
            </>
          ) : (
            <>
              <CircleHelp className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
              <span className="font-semibold text-warning">À confirmer : </span>
            </>
          )}
          <span>{criterion.label}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * La ligne du contrôle d'inondation : jamais de coche (une coche se lit « c'est bon »), pictogramme
 * d'information (de couleur d'alerte, le texte dit « Attention ») pour un bien dans le périmètre d'un PPRi,
 * pictogramme d'information neutre sinon. Le texte dit son état : jamais la couleur ni l'icône seules. Textes écrits côté serveur (`pepite-flood-copy.ts`).
 */
function FloodRow({ flood }: { flood: PepiteFloodView }) {
  return (
    <div
      aria-label="Risque d’inondation"
      role="group"
      className="mt-3 space-y-1 border-t border-line-soft pt-3 text-sm text-foreground"
    >
      <p className="flex items-start gap-2">
        {flood.tone === "alert" ? (
          <>
            <Info className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
            <span className="sr-only">Attention : </span>
          </>
        ) : (
          <>
            <Info className="mt-0.5 size-4 shrink-0 text-ink-soft" aria-hidden />
            <span className="sr-only">Information : </span>
          </>
        )}
        <span>{flood.line}</span>
      </p>
      {flood.details ? (
        flood.tone === "alert" ? (
          <p className="pl-6 text-ink-soft">{flood.details}</p>
        ) : (
          <details className="pl-6 text-ink-soft">
            <summary className="min-h-11 cursor-pointer py-2 font-semibold text-brand-navy">
              Cartes consultées
            </summary>
            <p>{flood.details}</p>
          </details>
        )
      ) : null}
      {flood.sourceLine ? (
        <p className="pl-6 text-xs text-ink-soft">
          {flood.sourceUrl ? (
            <a
              href={flood.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={METHOD_LINK}
            >
              {flood.sourceLine}
            </a>
          ) : (
            flood.sourceLine
          )}
        </p>
      ) : null}
    </div>
  );
}

/**
 * Titre du bloc : le nombre de critères remplis sur ceux qui s'appliquent à ce type de vente (deux au tribunal, un
 * seul en vente notariale), et ceux qui restent à confirmer.
 */
export function pepiteTitle(filled: number, total: number): string {
  if (total <= 1) return filled > 0 ? "Pépite : critère rempli" : "Pépite : critère à confirmer";
  if (filled === 0) return "Pépite : critères à confirmer";
  if (filled === total) return `Pépite : ${filled} critères remplis sur ${total}`;
  const toConfirm = total - filled;
  return `Pépite : ${filled} critère${filled > 1 ? "s" : ""} rempli${filled > 1 ? "s" : ""} sur ${total}, ${toConfirm} à confirmer`;
}

/**
 * Bloc « Pourquoi cette pépite » de la fiche (cible de `#pepite`). Deux versions, jamais de flou CSS :
 *
 *  - ouverte (`payload.access === "detail"` : offre Analyse, vente débloquée) : titre, critères, la condition en
 *    toutes lettres, le plafond de référence, le prix de référence avec sa réserve, la date du calcul, et le retour
 *    « Utile / Pas pertinent » ;
 *  - verrouillée (visiteur, compte Découverte qui n'a pas débloqué la vente) : titre, nombre et noms des critères
 *    réunis, puis une ligne avec cadenas qui renvoie au déblocage (`lockedAction`). Aucun montant, aucune valeur
 *    ne figure dans les données reçues : la route ne les envoie pas à ce niveau.
 *
 * Chaque critère dit son état en texte et en icône (rempli, à confirmer) : jamais la couleur seule.
 * Chargé à la demande (`next/dynamic`) : seule une pépite l'affiche.
 */
export function PepiteBlock({
  payload,
  saleId,
  userCeilingEur = null,
  lockedAction,
  visitor = false,
  className = "mx-auto w-full max-w-[1380px] px-4 sm:px-6 lg:px-8",
}: {
  /** Mise en page du conteneur (les pages qui ont déjà leur colonne passent `""`). */
  className?: string;
  payload: PepitePayload | null;
  saleId: string;
  /** Plafond de l'utilisateur sur cette vente (ses hypothèses), pour le comparer au plafond de référence. */
  userCeilingEur?: number | null;
  /** Après le cadenas : « Fermé pour cette vente. Voir comment l’ouvrir. » (compte), l'inscription (visiteur). */
  lockedAction?: ReactNode;
  /** Le lecteur n'a pas de compte : il n'a aucune vente à débloquer, la ligne verrouillée le dit. */
  visitor?: boolean;
}) {
  if (!payload) return null;
  const detail = payload.access === "detail" ? payload.detail : null;
  const reference = detail?.referenceCeilingEur ?? null;
  const differs =
    userCeilingEur != null &&
    reference != null &&
    Math.round(userCeilingEur) !== Math.round(reference);

  const total = payload.tests.length;
  const title = pepiteTitle(payload.count, total);

  return (
    <section
      id={PEPITE_ANCHOR}
      aria-labelledby="pepite-title"
      className={`scroll-mt-2 ${className}`}
    >
      <div className="rounded-lg border border-gold bg-white p-4 sm:p-5">
        <h2
          id="pepite-title"
          className="flex items-center gap-2 text-lg font-semibold text-brand-navy"
        >
          <PepiteIcon className="size-4" />
          {title}
        </h2>
        <CriteriaList
          label="Critères de la pépite"
          items={payload.tests}
          className="mt-3 text-base"
        />
        {payload.checks.length > 0 ? (
          <details className="mt-3 text-sm">
            <summary className="min-h-11 cursor-pointer py-2 font-semibold text-brand-navy">
              Vérifications de fiabilité remplies ({payload.checksPassed} sur{" "}
              {payload.checks.length})
            </summary>
            <CriteriaList label="Vérifications de fiabilité" items={payload.checks} />
          </details>
        ) : null}

        {payload.flood ? <FloodRow flood={payload.flood} /> : null}

        {detail ? (
          <div className="mt-4 space-y-2 border-t border-line-soft pt-4 text-sm text-foreground">
            <p>{detail.condition}</p>
            {detail.ceilingLine ? (
              <p>
                {detail.ceilingLine}{" "}
                <a href="#calculation" className={METHOD_LINK}>
                  Voir avec mes hypothèses
                </a>
              </p>
            ) : null}
            {differs ? (
              <p>
                Votre plafond : {formatPrice(userCeilingEur)} · Plafond de référence de la pépite :{" "}
                {formatPrice(reference)}
              </p>
            ) : null}
            {detail.priceLine ? <p className="font-semibold">{detail.priceLine}</p> : null}
            {detail.priceLowNote ? <p>{detail.priceLowNote}</p> : null}
            {detail.priceNote ? <p className="text-ink-soft">{detail.priceNote}</p> : null}
            <p className="text-ink-soft">
              {detail.calculatedAt
                ? `Calcul automatique du ${formatDate(detail.calculatedAt)}. `
                : null}
              Ni conseil, ni recommandation d&apos;acheter, ni garantie.{" "}
              <Link href={PEPITE_METHOD_PATH} prefetch={false} className={METHOD_LINK}>
                {PEPITE_METHOD_LINK_LABEL}
              </Link>
            </p>
            <SaleSignalFeedback saleId={saleId} signal="pepite" className="pt-1" />
          </div>
        ) : (
          <div className="mt-4 space-y-2 border-t border-line-soft pt-4 text-sm text-foreground">
            <p className="flex flex-wrap items-center gap-x-3 gap-y-1 font-semibold text-brand-navy">
              <span className="inline-flex items-center gap-2">
                <Lock className="size-4 shrink-0" aria-hidden />
                {/* Pour un compte, la ligne de la fiche (`lockedAction`) dit seule que le bloc est fermé. */}
                {visitor
                  ? "Montant et détail réservés à l’offre Analyse ou à une vente débloquée"
                  : null}
              </span>
              {lockedAction}
            </p>
            <p className="text-ink-soft">
              {PEPITE_EXPLANATION}{" "}
              <Link href={PEPITE_METHOD_PATH} prefetch={false} className={METHOD_LINK}>
                {PEPITE_METHOD_LINK_LABEL}
              </Link>
            </p>
          </div>
        )}
      </div>
      {payload.flood ? <p className="mt-2 text-xs text-ink-soft">{payload.flood.warning}</p> : null}
    </section>
  );
}

"use client";

import { useId } from "react";
import {
  getAiReviewFieldResult,
  type AiReviewProjectionReadModel,
  type AiReviewRequestStatus,
} from "@/lib/ai-review-guard";
import {
  contraryPointsNote,
  excludedPointsHides,
  excludedPointsRead,
  excludedPointsSaleOf,
  judgeExcludedPoints,
} from "@/lib/excluded-points";
import type { ExcludedPoint } from "@/lib/excluded-points-list";
import type { FilterState } from "@/lib/search/excluded-points-filter-state";
import type { SearchRowFilter } from "@/lib/search/search-service";
import type { AuctionSale } from "@/lib/types";

/**
 * « Mes points à écarter » dans la recherche /sales, chargé à la demande par
 * `ExcludedPointsSearchLazy` pour un compte Analyse qui a coché au moins un point : la ligne
 * « Contraire à vos choix : … » des cartes, le filtre de la liste et ses textes. Tout est calculé dans
 * le navigateur, sur les ventes déjà lues : les points ne sont ni enregistrés ni envoyés.
 */

const SWITCH_LABEL = "Masquer les ventes contraires à mes points à écarter";
const UNKNOWN_OCCUPANCY_LABEL = "Masquer aussi les ventes dont l’occupation n’est pas précisée";
const REMINDER =
  "Filtre établi d’après ce que nous relevons automatiquement dans l’annonce et les pièces : il peut laisser passer ou masquer une vente à tort. Une vente dont l’annonce ne dit rien sur un point reste affichée.";

/** Près de l'export CSV et des « Repères », filtre actif : ni l'un ni l'autre ne l'appliquent. */
export const EXPORT_NOTE =
  "L’export et les « Repères » portent sur toute la recherche : ils ne tiennent pas compte de vos points à écarter.";

/** Le compteur du filtre ; `null` : la recherche dépasse le garde-fou, le filtre n'a pas été appliqué. */
export function hiddenSalesText(hidden: number | null): string {
  if (hidden === null) {
    return "Filtre incomplet : la recherche compte trop de ventes. Précisez vos critères pour appliquer vos points à écarter.";
  }
  if (hidden === 0) return "Aucune vente masquée";
  return `${hidden.toLocaleString("fr-FR")} ${hidden === 1 ? "vente masquée" : "ventes masquées"} selon vos points à écarter`;
}

/**
 * Le filtre de la liste, `undefined` tant qu'il n'est pas activé. Les lignes de la lecture complète
 * ne portent ni les visites (« Aucune visite annoncée » n'y masque donc rien) ni les risques, que le
 * service relit seulement quand un point coché les lit. La relecture IA n'est pas connue pour toutes les
 * ventes de la recherche : l'occupation y est lue telle que la base la sert, comme par les autres
 * filtres de la liste.
 */
export function rowFilterFor(
  points: readonly ExcludedPoint[],
  state: FilterState,
): SearchRowFilter | undefined {
  if (!state.hide) return undefined;
  const mode =
    state.hideUnknownOccupancy && excludedPointsRead(points, "occupancy")
      ? "contrary-or-unknown-occupancy"
      : "contrary";
  return {
    key: [mode, ...points].join(","),
    readsRisks: excludedPointsRead(points, "risks"),
    keep: (rows) =>
      rows.filter(
        (sale) =>
          !excludedPointsHides(
            judgeExcludedPoints(
              excludedPointsSaleOf(sale, { occupancyBlocked: false, visit: undefined }),
              points,
            ),
            mode,
          ),
      ),
  };
}

/**
 * La ligne « Contraire à vos choix : … » d'une carte de résultat, ou `null`. Même lecture que le bilan
 * de la fiche (`excludedPointsSaleOf`) ; la carte ne porte pas les visites.
 */
export function excludedNoteFor(points: readonly ExcludedPoint[]) {
  return (
    sale: AuctionSale,
    projections: readonly AiReviewProjectionReadModel[] | undefined,
    reviewStatus: AiReviewRequestStatus,
  ): string | null =>
    contraryPointsNote(
      judgeExcludedPoints(
        excludedPointsSaleOf(sale, {
          occupancyBlocked: getAiReviewFieldResult(
            projections,
            "property.occupancy_status",
            reviewStatus,
          ).blocked,
          visit: undefined,
        }),
        points,
      ),
    );
}

/**
 * L'interrupteur de la barre de la liste et, une fois activé, le nombre de ventes masquées
 * (`hidden`, `undefined` pendant le calcul), la case des occupations non précisées (seulement si un
 * point lit l'occupation) et le rappel de ce que le filtre peut manquer.
 */
export function ExcludedPointsControls({
  points,
  state,
  hidden,
  onChange,
}: {
  points: readonly ExcludedPoint[];
  state: FilterState;
  hidden: number | null | undefined;
  onChange: (state: FilterState) => void;
}) {
  const reminderId = useId();
  return (
    <div className="grid gap-2 border-t border-line-soft py-3 text-sm">
      <label className="flex cursor-pointer items-start gap-2.5 font-semibold text-brand-navy">
        <input
          type="checkbox"
          role="switch"
          checked={state.hide}
          aria-describedby={state.hide ? reminderId : undefined}
          onChange={(event) => onChange({ ...state, hide: event.target.checked })}
          className="mt-0.5 size-4 shrink-0 accent-brand-navy"
        />
        {SWITCH_LABEL}
      </label>
      {state.hide ? (
        <div className="grid gap-2 pl-6.5">
          <p role="status" className="min-h-5 text-ink-strong">
            {hidden === undefined ? null : hiddenSalesText(hidden)}
          </p>
          {excludedPointsRead(points, "occupancy") ? (
            <label className="flex cursor-pointer items-start gap-2.5 text-ink-strong">
              <input
                type="checkbox"
                checked={state.hideUnknownOccupancy}
                onChange={(event) =>
                  onChange({ ...state, hideUnknownOccupancy: event.target.checked })
                }
                className="mt-0.5 size-4 shrink-0 accent-brand-navy"
              />
              {UNKNOWN_OCCUPANCY_LABEL}
            </label>
          ) : null}
          <p id={reminderId} className="text-[13px] leading-normal text-ink-soft">
            {REMINDER}
          </p>
        </div>
      ) : null}
    </div>
  );
}

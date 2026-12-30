"use client";

import { useId } from "react";
import { getAiReviewFieldResult } from "@/lib/ai-review-guard";
import {
  contraryPointsNote,
  excludedPointsHides,
  excludedPointsRead,
  excludedPointsSaleOf,
  judgeExcludedPoints,
} from "@/lib/excluded-points";
import { EXCLUDED_POINTS, type ExcludedPoint } from "@/lib/excluded-points-list";
import type { FilterState } from "@/lib/search/excluded-points-filter-state";
import type { SearchRowFilter } from "@/lib/search/search-service";
import type { ExcludedNoteFor } from "./SearchResultsList";

/**
 * « Mes points à écarter » dans la recherche /sales, chargé à la demande par
 * `ExcludedPointsSearchLazy` pour un compte Analyse qui a coché au moins un point : la ligne
 * « Contraire à vos choix : … » des cartes, le filtre de la liste et ses textes. Tout est calculé dans
 * le navigateur, sur les ventes déjà lues : les points ne sont ni enregistrés ni envoyés.
 */

const SWITCH_LABEL = "Masquer les ventes qui ont un de mes points à écarter";
const UNKNOWN_OCCUPANCY_LABEL = "Masquer aussi les ventes dont l’occupation n’est pas précisée";
const REMINDER =
  "Filtre établi d’après ce que nous relevons automatiquement dans l’annonce et les pièces : il peut laisser passer ou masquer une vente à tort. Une vente dont l’annonce ne dit rien sur un point reste affichée.";

/** Près de l'export CSV et des « Repères », filtre actif : ni l'un ni l'autre ne l'appliquent. */
export const EXPORT_NOTE =
  "L’export et les « Repères » portent sur toute la recherche : ils ne tiennent pas compte de vos points à écarter.";

/**
 * Le compteur du filtre : `null`, la recherche dépasse le garde-fou et le filtre n'a pas été appliqué ;
 * `"unavailable"`, son calcul a échoué.
 */
export type HiddenSales = number | null | "unavailable";

export function hiddenSalesText(hidden: HiddenSales): string {
  if (hidden === "unavailable") return "Nombre de ventes masquées indisponible pour le moment.";
  if (hidden === null) {
    return "Filtre incomplet : la recherche compte trop de ventes. Précisez vos critères pour appliquer vos points à écarter.";
  }
  if (hidden === 0) return "Aucune vente masquée";
  return `${hidden.toLocaleString("fr-FR")} ${hidden === 1 ? "vente masquée" : "ventes masquées"} selon vos points à écarter`;
}

/**
 * Le filtre de la liste, `undefined` tant qu'il n'est pas activé. Les lignes de la lecture complète
 * ne portent pas les visites : « Aucune visite annoncée » n'y masque donc rien. Sa clé ne nomme aucun
 * point : un nombre dont chaque chiffre binaire dit si un point de la liste est coché, et le mode.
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
  const checked = EXCLUDED_POINTS.reduce(
    (mask, point, index) => (points.includes(point) ? mask | (1 << index) : mask),
    0,
  );
  return {
    key: `${mode === "contrary" ? "c" : "u"}${checked}`,
    keep: (rows) =>
      rows.filter(
        (sale) =>
          !excludedPointsHides(
            judgeExcludedPoints(
              // Occupation lue telle que la base la sert, même en cours de vérification : la liste ne
              // connaît pas l'état de relecture de toutes les ventes de la recherche (la carte et la
              // fiche, elles, le connaissent et disent alors « inconnu »).
              excludedPointsSaleOf(sale, { occupancyBlocked: false, visit: undefined }),
              points,
            ),
            mode,
          ),
      ),
  };
}

/**
 * La ligne « Contraire à vos choix : … » d'une vente de la liste (carte ou tableau), ou `null`. Même
 * lecture que le bilan de la fiche (`excludedPointsSaleOf`) ; la liste ne porte pas les visites.
 */
export function excludedNoteFor(points: readonly ExcludedPoint[]): ExcludedNoteFor {
  return (sale, projections, reviewStatus) =>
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
  hidden: HiddenSales | undefined;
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
      {/* Zone annoncée montée en permanence : le premier compte, à l'activation, est bien lu. */}
      <p role="status" className={state.hide ? "min-h-5 pl-6.5 text-ink-strong" : "sr-only"}>
        {state.hide && hidden !== undefined ? hiddenSalesText(hidden) : null}
      </p>
      {state.hide ? (
        <div className="grid gap-2 pl-6.5">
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

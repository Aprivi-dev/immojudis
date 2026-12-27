"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import CalendarPlus from "lucide-react/dist/esm/icons/calendar-plus.js";
import ChevronDown from "lucide-react/dist/esm/icons/chevron-down.js";
import { Badge, Button, Card } from "@/components/ui/primitives";
import { FavoriteButton } from "@/components/FavoriteButton";
import { FavoriteDossierLine } from "@/components/FavoriteDossierLine";
import { SaleCalendarButton } from "@/components/SaleCalendarButton";
import { KeptSaleCard } from "@/components/KeptSaleCard";
import { SaleDetailLink } from "@/components/SaleDetailLink";
import { saleBlockedFields, type SaleReview } from "@/lib/ai-review-guard";
import { downloadFollowedCalendar } from "@/lib/client-api";
import {
  planningCalendarSaleIds,
  planningDaysLabel,
  PLANNING_CALENDAR_MAX_SALES,
  type PlannedSale,
  type Planning,
  type PlanningEntry,
} from "@/lib/favorite-planning";
import { formatDueDate, formatStartingPrice, propertyTypeLabel } from "@/lib/format";
import type { KeptFavoriteSale } from "@/lib/kept-favorite-sales";
import { POSTPONED_SALE_LABEL } from "@/lib/postponed-sale";
import { listingVisits } from "@/lib/sale-listing";
import { downloadBlob } from "@/lib/download-blob";
import { saleHeading } from "@/lib/sale-heading";
import { userMessage } from "@/lib/user-messages";

/**
 * « Mon planning » (`/favoris`) : les ventes suivies ou débloquées par prochaine échéance, avec
 * « J-x », le statut et le plafond de « Mon dossier » pour un favori, et le bouton agenda. Un seul
 * fichier `.ics` réunit les audiences des favoris ; ceux marqués « Archivé » sont à part, en bas.
 */
export function FavoritePlanning({
  planning,
  postponed,
  reviewOf,
}: {
  planning: Planning;
  /** Favoris reportés que le catalogue ne publie plus : rangés avec les ventes sans date. */
  postponed: readonly KeptFavoriteSale[];
  reviewOf: (saleId: string) => SaleReview;
}) {
  const calendar = useMemo(() => planningCalendarSaleIds(planning.dated), [planning.dated]);
  const unlockedOutsideFavorites = [...planning.dated, ...planning.undated].some(
    ({ favorite }) => !favorite,
  );

  return (
    <div id="planning-panel" role="tabpanel" aria-labelledby="planning-tab">
      <h2 className="sr-only">Mon planning</h2>
      <p className="text-sm text-ink-soft">
        Les dates viennent des annonces : à vérifier auprès de l’avocat poursuivant.
      </p>

      {planning.dated.length > 0 ? (
        <PlanningRows entries={planning.dated} reviewOf={reviewOf} />
      ) : planning.archived.length === 0 ? (
        <Card className="mt-3">
          <p className="font-semibold">Aucune vente à venir</p>
          <p className="mt-1 text-sm text-ink-soft">
            Vos ventes datées apparaissent ici, par ordre de date.
          </p>
        </Card>
      ) : null}

      {planning.undated.length + postponed.length > 0 ? (
        <div className="mt-6">
          <h3 className="font-display text-xl font-semibold">Sans date</h3>
          <p className="mt-1 text-sm text-ink-soft">
            Ces ventes n’ont pas de date annoncée, sont reportées sans nouvelle date connue, ou leur
            date est écartée : elles ne figurent ni dans le planning ni dans le fichier d’agenda.
          </p>
          <ul className="mt-3 grid gap-3">
            {planning.undated.map((planned) => (
              <li key={planned.saleId}>
                <Card className="!py-3">
                  <SaleDetailLink
                    saleId={planned.saleId}
                    returnTo="/favoris"
                    className="font-semibold text-brand-navy underline-offset-4 hover:underline"
                  >
                    {saleHeading(planned.sale, saleBlockedFields(reviewOf(planned.saleId))).text}
                  </SaleDetailLink>
                  {planned.sale.status === "postponed" ? (
                    <p className="text-sm text-ink-soft">{POSTPONED_SALE_LABEL}</p>
                  ) : null}
                  <PlannedSaleNote planned={planned} />
                </Card>
              </li>
            ))}
            {postponed.map((sale) => (
              <li key={sale.saleId}>
                <KeptSaleCard sale={sale} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {calendar.saleIds.length > 0 ? (
        <FollowedCalendarExport
          saleIds={calendar.saleIds}
          truncated={calendar.truncated}
          unlockedOutsideFavorites={unlockedOutsideFavorites}
        />
      ) : null}

      {planning.archived.length > 0 ? (
        <details className="group mt-6 border-y border-line">
          <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft [&::-webkit-details-marker]:hidden">
            <h2 className="font-display text-xl font-semibold">
              Archivées ({planning.archived.length})
            </h2>
            <ChevronDown
              aria-hidden
              className="size-5 shrink-0 text-ink-soft transition-transform group-open:rotate-180"
            />
          </summary>
          <div className="pb-4">
            <PlanningRows entries={planning.archived} reviewOf={reviewOf} />
          </div>
        </details>
      ) : null}
    </div>
  );
}

function PlanningRows({
  entries,
  reviewOf,
}: {
  entries: readonly PlanningEntry[];
  reviewOf: (saleId: string) => SaleReview;
}) {
  return (
    <ol className="mt-3 grid gap-3">
      {entries.map((entry) => (
        <li key={entry.saleId}>
          <PlanningRow entry={entry} review={reviewOf(entry.saleId)} />
        </li>
      ))}
    </ol>
  );
}

/** Sous la vente : « Mon dossier » d'un favori, ou de quoi mettre en favori une vente débloquée. */
function PlannedSaleNote({ planned: { saleId, favorite } }: { planned: PlannedSale }) {
  const note = useRef<HTMLDivElement>(null);
  const wasFavorite = useRef(favorite !== null);
  // Le cœur touché disparaît quand la vente devient un favori : le focus reste sur sa ligne.
  useEffect(() => {
    const added = favorite !== null && !wasFavorite.current;
    wasFavorite.current = favorite !== null;
    if (added && document.activeElement === document.body) {
      note.current?.focus({ preventScroll: true });
    }
  }, [favorite]);
  return (
    <div ref={note} tabIndex={-1}>
      {favorite ? (
        <FavoriteDossierLine favorite={favorite} />
      ) : (
        <div className="mt-2 text-xs text-ink-soft">
          <p className="font-semibold text-brand-navy">Débloquée, pas dans vos favoris</p>
          <p className="mt-1">
            Ajoutez-la à vos favoris pour noter votre statut et, si la vente s’y prête, votre
            enchère plafond.
          </p>
          <FavoriteButton saleId={saleId} listed={false} className="mt-2" />
        </div>
      )}
    </div>
  );
}

function PlanningRow({ entry, review }: { entry: PlanningEntry; review: SaleReview }) {
  const { saleId, sale, due, favorite } = entry;
  // Un champ retenu par la relecture n'entre ni dans le titre ni dans la ligne ; une commune retenue
  // n'y laisse pas non plus son département (comme sur les cartes).
  const blocked = saleBlockedFields(review);
  const heading = saleHeading(sale, blocked);
  const place = blocked.city
    ? null
    : [heading.city, sale.department ? `(${sale.department})` : null].filter(Boolean).join(" ");
  const date = formatDueDate(due, null);
  const visits = favorite ? listingVisits(favorite.sale) : [];
  return (
    <Card as="article" className="!py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2">
            <Badge tone={entry.daysUntil <= 7 ? "warning" : "gold"}>
              {planningDaysLabel(entry.daysUntil)}
            </Badge>
            <span className="text-sm font-semibold text-brand-navy">
              {date}
              {entry.time ? ` à ${entry.time}` : ""}
            </span>
          </p>
          <h3 className="mt-1 font-semibold">
            <SaleDetailLink
              saleId={saleId}
              returnTo="/favoris"
              className="text-brand-navy underline-offset-4 hover:underline"
            >
              {heading.text}
            </SaleDetailLink>
          </h3>
          <p className="text-sm text-ink-soft">
            {[
              place,
              blocked.type ? null : propertyTypeLabel(sale.property_type),
              blocked.price ? null : formatStartingPrice(sale.starting_price_eur),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {visits.length > 0 ? (
            <p className="mt-1 text-sm text-ink-soft" data-testid="planning-visits">
              <span className="font-semibold text-brand-navy">
                {visits.length > 1 ? "Visites annoncées" : "Visite annoncée"} :
              </span>{" "}
              {visits.join(" ; ")}
            </p>
          ) : null}
          <PlannedSaleNote planned={entry} />
        </div>
        {entry.exportable && !due.closing ? <SaleCalendarButton saleId={saleId} /> : null}
      </div>
    </Card>
  );
}

function FollowedCalendarExport({
  saleIds,
  truncated,
  unlockedOutsideFavorites,
}: {
  saleIds: readonly string[];
  truncated: boolean;
  unlockedOutsideFavorites: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<{ tone: "info" | "error"; text: string } | null>(null);

  async function download() {
    setPending(true);
    setMessage(null);
    try {
      const file = await downloadFollowedCalendar({ saleIds });
      downloadBlob(file.blob, file.filename);
      setMessage({
        tone: "info",
        text:
          `${file.exported} audience${file.exported > 1 ? "s" : ""} dans le fichier` +
          (file.skipped > 0
            ? `, ${file.skipped} laissée${file.skipped > 1 ? "s" : ""} de côté (date passée, reportée ou non confirmée).`
            : "."),
      });
    } catch (error) {
      setMessage({
        tone: "error",
        text: userMessage(error, "L’export vers l’agenda est indisponible pour le moment."),
      });
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mt-6 max-w-sm">
      <Button
        variant="secondary"
        onClick={() => void download()}
        disabled={pending}
        aria-busy={pending}
      >
        <CalendarPlus className="size-4" aria-hidden />
        {pending ? "Préparation…" : "Exporter mes audiences (.ics)"}
      </Button>
      <p className="mt-1 text-xs text-ink-soft">
        Un seul fichier pour votre agenda, avec les créneaux de visite datés de l’annonce. Dates
        issues de l’annonce, à vérifier ; le fichier ne se met pas à jour si une date change.
        {truncated
          ? ` Seules les ${PLANNING_CALENDAR_MAX_SALES} prochaines audiences sont exportées.`
          : ""}
        {unlockedOutsideFavorites
          ? " Les ventes débloquées qui ne sont pas dans vos favoris n’y figurent pas."
          : ""}
      </p>
      {message ? (
        <p
          role={message.tone === "error" ? "alert" : "status"}
          className={`mt-1 text-xs ${message.tone === "error" ? "text-danger" : "text-ink-soft"}`}
        >
          {message.text}
        </p>
      ) : null}
    </div>
  );
}

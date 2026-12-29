"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import CalendarPlus from "lucide-react/dist/esm/icons/calendar-plus.js";
import { Button } from "@/components/ui/primitives";
import { FavoriteButton } from "@/components/FavoriteButton";
import {
  BidCeilingText,
  FavoriteDossierLine,
  savedBidCeiling,
} from "@/components/FavoriteDossierLine";
import { KeptSaleCard } from "@/components/KeptSaleCard";
import { PointStrip } from "@/components/PointStrip";
import { SaleCalendarButton } from "@/components/SaleCalendarButton";
import { SaleDetailLink } from "@/components/SaleDetailLink";
import { SaleIllustration, SaleVisual } from "@/components/SaleVisual";
import { SplitSection } from "@/components/SplitSection";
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
import { pointLegend, pointValueFor, type PointGrid } from "@/lib/point-grid";
import { POSTPONED_SALE_LABEL } from "@/lib/postponed-sale";
import { listingVisits } from "@/lib/sale-listing";
import { downloadBlob } from "@/lib/download-blob";
import { saleHeading } from "@/lib/sale-heading";
import { cn } from "@/lib/utils";
import { userMessage } from "@/lib/user-messages";

const ROW_GRID: PointGrid = { rows: 5, size: 6, gap: 3 };
const NEXT_GRID: PointGrid = { rows: 5, size: 15, gap: 7 };
/** Points du plus haut montant du planning : la largeur de la colonne des montants. */
const GAUGE_POINTS = 180;

/** Ce que la ligne d'une vente dit, une fois retirés les champs écartés par la relecture. */
function describeEntry(entry: PlanningEntry, review: SaleReview) {
  const { sale, due, favorite } = entry;
  // Un champ retenu par la relecture n'entre ni dans le titre ni dans la ligne ; une commune retenue
  // n'y laisse pas non plus son département (comme sur les cartes).
  const blocked = saleBlockedFields(review);
  const heading = saleHeading(sale, blocked);
  const place = blocked.city
    ? null
    : [heading.city, sale.department ? `(${sale.department})` : null].filter(Boolean).join(" ");
  return {
    title: heading.text,
    when: `${formatDueDate(due, null)}${entry.time ? ` à ${entry.time}` : ""}`,
    details: [place, blocked.type ? null : propertyTypeLabel(sale.property_type)]
      .filter(Boolean)
      .join(" · "),
    visits: favorite ? listingVisits(favorite.sale) : [],
    priceShown: !blocked.price,
    priceEur: blocked.price ? null : sale.starting_price_eur,
    ceilingEur: favorite ? savedBidCeiling(favorite) : null,
  };
}

type EntryDescription = ReturnType<typeof describeEntry>;

/**
 * « Mon planning » (`/favoris`) : les ventes suivies ou débloquées par prochaine échéance, la plus
 * proche en tête sur le champ bordeaux, avec « J-x », le statut et le plafond de « Mon dossier » pour
 * un favori, et le bouton agenda. Un seul fichier `.ics` réunit les audiences des favoris ; ceux
 * marqués « Archivé » sont à part, en bas.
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
  const describe = (entry: PlanningEntry) => ({
    entry,
    description: describeEntry(entry, reviewOf(entry.saleId)),
  });
  const [next, ...following] = planning.dated.map(describe);
  const archived = planning.archived.map(describe);
  const highest = Math.max(
    0,
    ...[...(next ? [next] : []), ...following, ...archived].flatMap(({ description }) => [
      description.priceEur ?? 0,
      description.priceEur ? (description.ceilingEur ?? 0) : 0,
    ]),
  );
  // Une seule valeur de point pour toutes les ventes du planning : elles se comparent d'un regard.
  const pointValue = pointValueFor(highest, GAUGE_POINTS);

  return (
    <div id="planning-panel" role="tabpanel" aria-labelledby="planning-tab">
      {next ? <NextSale {...next} pointValue={pointValue} /> : null}
      <div className="px-(--page-gutter)">
        <div className="flex flex-wrap items-end justify-between gap-x-16 gap-y-7 pt-14 pb-10 lg:pt-20">
          <div>
            <h2 className="title-section">Mon planning</h2>
            <p className="mt-4 text-ink-soft">
              Les dates viennent des annonces : à vérifier auprès de l’avocat poursuivant.
            </p>
            {highest > 0 ? (
              <p className="mt-1 text-sm text-ink-soft">{pointLegend(pointValue)}.</p>
            ) : null}
          </div>
          {calendar.saleIds.length > 0 ? (
            <FollowedCalendarExport
              saleIds={calendar.saleIds}
              truncated={calendar.truncated}
              unlockedOutsideFavorites={unlockedOutsideFavorites}
            />
          ) : null}
        </div>

        {following.length > 0 ? <PlanningRows rows={following} pointValue={pointValue} /> : null}
        {!next && archived.length === 0 ? (
          <div className="border-t border-rule pt-6 pb-10">
            <p className="title-row">Aucune vente à venir</p>
            <p className="mt-2 text-ink-soft">
              Vos ventes datées apparaissent ici, par ordre de date.
            </p>
          </div>
        ) : null}

        {planning.undated.length + postponed.length > 0 ? (
          <SplitSection id="planning-undated" title="Sans date" className="mt-14 lg:mt-20">
            <p className="text-ink-soft">
              Ces ventes n’ont pas de date annoncée, sont reportées sans nouvelle date connue, ou
              leur date est écartée : elles ne figurent ni dans le planning ni dans le fichier
              d’agenda.
            </p>
            <ul className="mt-7 divide-y divide-rule border-y border-rule">
              {planning.undated.map((planned) => (
                <li key={planned.saleId} className="py-5">
                  <SaleDetailLink
                    saleId={planned.saleId}
                    returnTo="/favoris"
                    className="font-semibold underline underline-offset-4 hover:decoration-2"
                  >
                    {saleHeading(planned.sale, saleBlockedFields(reviewOf(planned.saleId))).text}
                  </SaleDetailLink>
                  {planned.sale.status === "postponed" ? (
                    <p className="mt-1 text-sm text-ink-soft">{POSTPONED_SALE_LABEL}</p>
                  ) : null}
                  <PlannedSaleNote planned={planned} />
                </li>
              ))}
              {postponed.map((sale) => (
                <li key={sale.saleId} className="py-6">
                  <KeptSaleCard sale={sale} />
                </li>
              ))}
            </ul>
          </SplitSection>
        ) : null}

        {archived.length > 0 ? (
          <details className="mt-10 border-b border-rule">
            <summary className="ruled-link list-none [&::-webkit-details-marker]:hidden">
              <h2 className="title-row">Archivées ({archived.length})</h2>
            </summary>
            <PlanningRows rows={archived} pointValue={pointValue} />
          </details>
        ) : null}
      </div>
    </div>
  );
}

function PlanningRows({
  rows,
  pointValue,
}: {
  rows: readonly { entry: PlanningEntry; description: EntryDescription }[];
  pointValue: number;
}) {
  return (
    <ol className="border-b border-rule">
      {rows.map(({ entry, description }) => (
        <li key={entry.saleId} className="border-t border-rule">
          <PlanningRow entry={entry} description={description} pointValue={pointValue} />
        </li>
      ))}
    </ol>
  );
}

/** Sous la vente : « Mon dossier » d'un favori, ou de quoi mettre en favori une vente débloquée. */
function PlannedSaleNote({
  planned: { saleId, favorite },
  ceiling,
}: {
  planned: PlannedSale;
  /** Faux : le plafond est déjà écrit à côté de son dessin. */
  ceiling?: boolean;
}) {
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
        <FavoriteDossierLine favorite={favorite} ceiling={ceiling} className="mt-1.5" />
      ) : (
        <div className="mt-2 max-w-[34rem] text-sm text-ink-soft">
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

function PlannedSaleVisual({ entry, title }: { entry: PlanningEntry; title: string }) {
  // Le résumé d'une vente débloquée ne porte pas de photo.
  return entry.favorite ? (
    <SaleVisual sale={entry.favorite.sale} title={title} preferPhoto sectorMap={false} />
  ) : (
    <SaleIllustration propertyType={entry.sale.property_type} />
  );
}

function PlannedSaleLink({ saleId, children }: { saleId: string; children: ReactNode }) {
  return (
    <SaleDetailLink
      saleId={saleId}
      returnTo="/favoris"
      className="underline-offset-6 hover:underline hover:decoration-1"
    >
      {children}
    </SaleDetailLink>
  );
}

function Visits({ visits }: { visits: readonly string[] }) {
  if (visits.length === 0) return null;
  return (
    <p className="mt-1 text-ink-soft" data-testid="planning-visits">
      <span className="font-semibold text-brand-navy">
        {visits.length > 1 ? "Visites annoncées" : "Visite annoncée"} :
      </span>{" "}
      {visits.join(" ; ")}
    </p>
  );
}

/** La mise à prix et ce qui la sépare du plafond de la personne, en points. */
function Gauge({
  favorite,
  description: { priceShown, priceEur, ceilingEur },
  pointValue,
  grid,
  ceilingClass,
}: {
  favorite: PlannedSale["favorite"];
  description: EntryDescription;
  pointValue: number;
  grid: PointGrid;
  ceilingClass: string;
}) {
  if (!priceShown && !favorite) return null;
  const margin = priceEur && ceilingEur ? Math.max(ceilingEur - priceEur, 0) : 0;
  return (
    <div>
      <p className="flex flex-wrap gap-x-8 gap-y-1 text-note">
        {priceShown ? (
          <span>
            {priceEur ? (
              <>
                <LegendPoint />
                Mise à prix{" "}
              </>
            ) : null}
            <span className="font-semibold tabular-nums">{formatStartingPrice(priceEur)}</span>
          </span>
        ) : null}
        {favorite ? (
          <span>
            {margin > 0 ? <LegendPoint className={ceilingClass} /> : null}
            <BidCeilingText favorite={favorite} />
          </span>
        ) : null}
      </p>
      {priceEur ? (
        <PointStrip
          segments={[
            { points: priceEur / pointValue },
            { points: margin / pointValue, className: ceilingClass },
          ]}
          grid={grid}
          className="mt-3.5 h-auto max-w-full"
        />
      ) : null}
    </div>
  );
}

function LegendPoint({ className }: { className?: string }) {
  return <span aria-hidden className={cn("mr-2 inline-block size-2.5 bg-current", className)} />;
}

/** La prochaine échéance, en grand : elle prolonge l'en-tête bordeaux de la page. */
function NextSale({
  entry,
  description,
  pointValue,
}: {
  entry: PlanningEntry;
  description: EntryDescription;
  pointValue: number;
}) {
  const days = planningDaysLabel(entry.daysUntil);
  return (
    <article className="on-dark relative bg-brand-navy-soft">
      {/* Sur un grand écran, la photo monte jusqu'en haut de la page, à droite de l'en-tête. */}
      <div className="h-60 [--visual-label-top:1rem] lg:absolute lg:top-[calc(-1*var(--my-sales-header))] lg:right-0 lg:bottom-0 lg:h-auto lg:w-[44%] lg:[--visual-label-top:7rem]">
        <PlannedSaleVisual entry={entry} title={description.title} />
      </div>
      <div className="px-(--page-gutter) pt-9 pb-12 lg:w-[56%] lg:pr-14 lg:pb-16">
        <div className="grid items-end gap-x-12 gap-y-6 xl:grid-cols-[auto_minmax(0,1fr)]">
          <p
            className={cn(
              "figure tracking-[-0.04em]",
              entry.daysUntil > 0
                ? "text-[clamp(112px,14.5vw,216px)] leading-[0.84]"
                : "text-[clamp(64px,7vw,104px)]",
            )}
          >
            {days}
          </p>
          <div className="xl:pb-3">
            <p className="font-semibold">{description.when}</p>
            <h2 className="title-section mt-2.5">
              <PlannedSaleLink saleId={entry.saleId}>{description.title}</PlannedSaleLink>
            </h2>
            <p className="mt-3 text-ink-soft">{description.details}</p>
            <Visits visits={description.visits} />
          </div>
        </div>
        <div className="mt-9 lg:mt-12">
          <Gauge
            favorite={entry.favorite}
            description={description}
            pointValue={pointValue}
            grid={NEXT_GRID}
            ceilingClass="text-(--gilt)"
          />
        </div>
        <div className="mt-5 grid gap-x-12 gap-y-4 xl:grid-cols-2">
          <PlannedSaleNote planned={entry} ceiling={false} />
          <PlannedSaleCalendar entry={entry} />
        </div>
      </div>
    </article>
  );
}

function PlanningRow({
  entry,
  description,
  pointValue,
}: {
  entry: PlanningEntry;
  description: EntryDescription;
  pointValue: number;
}) {
  return (
    <article className="grid gap-x-7 gap-y-4 py-6 md:grid-cols-[8.5rem_minmax(0,1fr)] xl:grid-cols-[8.5rem_9.25rem_minmax(0,1fr)_20.25rem]">
      <p
        className={cn(
          "figure",
          entry.daysUntil > 0 ? "text-[3.625rem] leading-[0.9]" : "text-[2rem]",
        )}
      >
        {planningDaysLabel(entry.daysUntil)}
      </p>
      <div className="hidden h-28 xl:block">
        <PlannedSaleVisual entry={entry} title={description.title} />
      </div>
      <div>
        <p className="font-semibold">{description.when}</p>
        <h3 className="title-row mt-1">
          <PlannedSaleLink saleId={entry.saleId}>{description.title}</PlannedSaleLink>
        </h3>
        <p className="mt-1.5 text-ink-soft">{description.details}</p>
        <Visits visits={description.visits} />
        <PlannedSaleCalendar entry={entry} />
      </div>
      <div className="md:col-start-2 xl:col-start-auto">
        <Gauge
          favorite={entry.favorite}
          description={description}
          pointValue={pointValue}
          grid={ROW_GRID}
          ceilingClass="text-(--gold)"
        />
        <PlannedSaleNote planned={entry} ceiling={false} />
      </div>
    </article>
  );
}

/** Une audience au tribunal est la seule que le site exporte vers un agenda. */
function PlannedSaleCalendar({ entry }: { entry: PlanningEntry }) {
  return entry.exportable && !entry.due.closing ? (
    <SaleCalendarButton saleId={entry.saleId} />
  ) : null;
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
    <div className="max-w-md">
      <Button
        variant="primary"
        size="lg"
        onClick={() => void download()}
        disabled={pending}
        aria-busy={pending}
      >
        <CalendarPlus className="size-4" aria-hidden />
        {pending ? "Préparation…" : "Exporter mes audiences (.ics)"}
      </Button>
      <p className="mt-3 text-sm text-ink-soft">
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
          className={`mt-2 text-sm ${message.tone === "error" ? "text-danger" : "text-ink-soft"}`}
        >
          {message.text}
        </p>
      ) : null}
    </div>
  );
}

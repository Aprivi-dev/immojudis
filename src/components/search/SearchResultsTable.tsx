import ArrowDown from "lucide-react/dist/esm/icons/arrow-down.js";
import ArrowUp from "lucide-react/dist/esm/icons/arrow-up.js";
import ArrowUpDown from "lucide-react/dist/esm/icons/arrow-up-down.js";
import Link from "next/link";
import { memo, useMemo, useState } from "react";
import { AiReviewField } from "@/components/sale-detail/AiReviewField";
import { PepiteInfoBadge } from "@/components/PepiteBadge";
import { PointsToVerifyBadge } from "@/components/PointsToVerifyBadge";
import { SaleCountdown } from "@/components/SaleCountdown";
import { SaleProcedureBadge } from "@/components/SaleProcedureBadge";
import { useFeeRegimes } from "@/components/FeeRegimesProvider";
import { useLaunchOffer } from "@/hooks/use-launch-offer";
import { useViewedSales } from "@/hooks/use-viewed-sales";
import type { AiReviewProjectionReadModel, AiReviewRequestStatus } from "@/lib/ai-review-guard";
import { pointsToVerify } from "@/lib/search/points-to-verify";
import type { SearchSortKey } from "@/lib/search/search-url-state";
import {
  nextTableSort,
  nextTableSortAction,
  sortLabel,
  tableSortDirection,
  type TableSortColumn,
} from "@/lib/search/table-sort";
import type { AuctionSale } from "@/lib/types";
import {
  LISTING_DETAIL_LINE,
  PAST_SALE_LABEL,
  listingAccessLine,
  pepiteFlags,
} from "./listing-text";
import { listingRowFacts } from "./listing-row-facts";
import { useSaleDetailLink } from "./use-sale-detail-link";
import type { CompactResultsProps } from "./CompactResults";
import { formatPrice, occupancyLabel } from "@/lib/format";

const SKELETON_ROWS = 8;

/** Tri de la recherche (`sort=` de l'adresse), que les en-têtes du tableau changent. */
export type TableSortProps = {
  sort: SearchSortKey;
  onSortChange: (sort: SearchSortKey) => void;
};

/**
 * Les mêmes annonces que les cartes, en lignes, pour parcourir beaucoup de dossiers : commune,
 * type, surface, prix, date, statut. Rien n'y est affiché que la carte ne montre pas au même
 * visiteur (mêmes champs, même relecture IA, mêmes règles d'accès).
 *
 * Les en-têtes « Surface », « Prix » et « Date de vente » sont des boutons qui changent le tri de la
 * recherche (`sort=` de l'adresse, le même que le menu « Tri » au-dessus) : le serveur trie toute la
 * recherche et la liste revient à la première page. Rien n'est trié dans le tableau lui-même.
 * Seules les lignes sont remplacées au rechargement : le bouton garde le focus, y compris depuis une
 * page suivante (la page remonte en haut des résultats sans le déplacer). Le tri choisi par un clic
 * sur un en-tête est annoncé aux lecteurs d'écran, que rien d'autre ne le leur dit (« Mise à jour des
 * résultats » ne nomme pas le tri). Rien n'est lu sans ce geste : ni à l'affichage du tableau, ni
 * quand le tri affiché change de lui-même (adresse géocodée, droits connus), ni pour le menu « Tri »,
 * dont le `<select>` dit déjà sa valeur.
 */
export function SearchResultsTable({
  sales,
  returnTo,
  locked,
  analysisLocked,
  verifying = false,
  isLoading,
  selectedSaleId,
  hoveredSaleId,
  onHover,
  onSelect,
  unlockedIds,
  freeUnlockAvailable,
  pepiteSaleIds,
  pepiteExposedSaleIds,
  favoriteIds,
  favoriteScope,
  FavoriteButton,
  aiReviewBySaleId,
  aiReviewStatus = "disabled",
  excludedNoteFor,
  dossierBySaleId,
  sort,
  onSortChange,
}: CompactResultsProps & TableSortProps) {
  // Occupation et plafond : seulement pour qui voit l'occupation sur les cartes (offre Analyse).
  const analysisColumns = !locked && !analysisLocked;
  const columnCount = analysisColumns ? 9 : 7;
  const [announcement, setAnnouncement] = useState("");
  const sortFromHeader = (next: SearchSortKey) => {
    setAnnouncement(`Tri : ${sortLabel(next)}`);
    onSortChange(next);
  };

  return (
    <div
      className="overflow-x-auto rounded-lg border border-line-soft bg-white"
      role="region"
      aria-label="Résultats sous forme de tableau"
      tabIndex={0}
    >
      <p role="status" className="sr-only">
        {announcement}
      </p>
      <table className="w-full min-w-[640px] border-collapse text-left text-sm">
        <caption className="sr-only">
          {analysisColumns
            ? "Annonces de cette page : commune et département, type de bien, surface, prix, occupation, date de vente, statut et votre enchère plafond"
            : "Annonces de cette page : commune et département, type de bien, surface, prix, date de vente et statut"}
        </caption>
        <thead className="border-b border-line-soft bg-surface-muted text-xs text-ink-soft">
          <tr>
            <th scope="col" className="px-3 py-2 font-semibold">
              Commune
            </th>
            <th scope="col" className="px-3 py-2 font-semibold">
              Type de bien
            </th>
            <SortableHeader column="surface" sort={sort} onSortChange={sortFromHeader}>
              Surface
            </SortableHeader>
            <SortableHeader column="price" sort={sort} onSortChange={sortFromHeader}>
              Prix
            </SortableHeader>
            {analysisColumns ? (
              <th scope="col" className="px-3 py-2 font-semibold">
                Occupation
              </th>
            ) : null}
            <SortableHeader column="saleDate" sort={sort} onSortChange={sortFromHeader}>
              Date de vente
            </SortableHeader>
            <th scope="col" className="px-3 py-2 font-semibold">
              Statut
            </th>
            {analysisColumns ? (
              <th scope="col" className="px-3 py-2 text-right font-semibold">
                Mon plafond
              </th>
            ) : null}
            <th scope="col" className="px-1 py-2 font-semibold">
              <span className="sr-only">Favori</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {isLoading
            ? Array.from({ length: SKELETON_ROWS }).map((_, index) => (
                <tr key={index} aria-hidden="true" className="border-b border-line-soft">
                  <td colSpan={columnCount} className="px-3 py-4">
                    <div className="h-4 w-full animate-pulse rounded bg-surface-tint" />
                  </td>
                </tr>
              ))
            : sales.map((sale) => (
                <ListingRow
                  key={sale.id}
                  sale={sale}
                  returnTo={returnTo}
                  locked={locked}
                  verifying={verifying}
                  analysisLocked={analysisLocked}
                  active={selectedSaleId === sale.id || hoveredSaleId === sale.id}
                  onHover={onHover}
                  onSelect={onSelect}
                  unlocked={unlockedIds.has(sale.id)}
                  freeUnlockAvailable={freeUnlockAvailable}
                  {...pepiteFlags(sale.id, pepiteSaleIds, pepiteExposedSaleIds)}
                  aiReviewProjections={aiReviewBySaleId?.[sale.id]}
                  aiReviewStatus={aiReviewStatus}
                  excludedNote={excludedNoteFor?.(
                    sale,
                    aiReviewBySaleId?.[sale.id],
                    aiReviewStatus,
                  )}
                  favoriteScope={favoriteScope}
                  initialFavorite={favoriteIds.has(sale.id)}
                  FavoriteButton={FavoriteButton}
                  analysisColumns={analysisColumns}
                  // Retirée des favoris, la vente n'a plus de dossier.
                  bidCeilingEur={
                    favoriteIds.has(sale.id)
                      ? (dossierBySaleId?.get(sale.id)?.bidCeilingEur ?? null)
                      : null
                  }
                />
              ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * En-tête qui trie la recherche : `aria-sort` sur la cellule, et un bouton dont le nom dit la colonne
 * puis ce que fera le clic (« Prix, trier par ordre croissant »). La flèche montre le sens actif ;
 * hors tri, une double flèche plus discrète.
 */
function SortableHeader({
  column,
  sort,
  onSortChange,
  children,
}: TableSortProps & { column: TableSortColumn; children: string }) {
  const direction = tableSortDirection(column, sort);
  const Arrow =
    direction === "ascending" ? ArrowUp : direction === "descending" ? ArrowDown : ArrowUpDown;
  return (
    <th scope="col" aria-sort={direction ?? "none"} className="p-0 font-semibold">
      <button
        type="button"
        aria-label={`${children}, ${nextTableSortAction(column, sort)}`}
        onClick={() => onSortChange(nextTableSort(column, sort))}
        className={`inline-flex min-h-9 w-full cursor-pointer items-center gap-1 px-3 py-2 text-left font-semibold hover:text-brand-navy hover:underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold-soft ${direction ? "text-brand-navy" : ""}`}
      >
        {children}
        <Arrow
          aria-hidden="true"
          className={`size-3.5 shrink-0 ${direction ? "" : "opacity-70"}`}
        />
      </button>
    </th>
  );
}

const ListingRow = memo(function ListingRow({
  sale,
  returnTo,
  locked,
  verifying = false,
  analysisLocked,
  active,
  onHover,
  onSelect,
  unlocked,
  freeUnlockAvailable,
  pepite = false,
  pepiteFloodExposed = false,
  aiReviewProjections,
  aiReviewStatus,
  favoriteScope,
  initialFavorite,
  FavoriteButton,
  analysisColumns = false,
  bidCeilingEur = null,
  excludedNote,
}: {
  analysisColumns?: boolean;
  excludedNote?: string | null;
  bidCeilingEur?: number | null;
  sale: AuctionSale;
  returnTo: string;
  locked: boolean;
  verifying?: boolean;
  analysisLocked: boolean;
  active: boolean;
  onHover: (saleId: string | null) => void;
  onSelect: (saleId: string | null) => void;
  unlocked: boolean;
  freeUnlockAvailable: boolean;
  pepite?: boolean;
  pepiteFloodExposed?: boolean;
  aiReviewProjections?: readonly AiReviewProjectionReadModel[] | null;
  aiReviewStatus: AiReviewRequestStatus;
  favoriteScope: string | null;
  initialFavorite: boolean;
  FavoriteButton: CompactResultsProps["FavoriteButton"];
}) {
  const { isViewed } = useViewedSales();
  const detailLink = useSaleDetailLink(sale.id, returnTo);
  const viewed = !locked && isViewed(sale.id);
  // Mêmes points que la carte (l'occupation n'est comptée que si elle est montrée).
  const premiumLocked = locked || analysisLocked;
  const verifyPoints = useMemo(
    () => pointsToVerify(sale, { occupancyVisible: !premiumLocked }),
    [sale, premiumLocked],
  );
  const facts = listingRowFacts(sale, {
    aiReviewProjections,
    aiReviewStatus,
    pepite,
    pepiteFloodExposed,
  });
  const { active: launchOffer, pending: launchPending } = useLaunchOffer();
  const openFeeRegimes = useFeeRegimes()?.open;
  const accessLine = listingAccessLine(sale, {
    locked,
    analysisLocked,
    unlocked,
    freeUnlockAvailable,
    verifying,
    launchOffer,
    launchPending,
    openFeeRegimes,
  });
  const review = facts.review;

  return (
    <tr
      onMouseEnter={() => onHover(sale.id)}
      onMouseLeave={() => onHover(null)}
      onFocusCapture={() => onHover(sale.id)}
      onBlurCapture={() => onHover(null)}
      className={`border-b border-line-soft align-top last:border-b-0 ${active ? "bg-surface-tint" : "hover:bg-surface-muted"}`}
    >
      <th scope="row" className="min-w-0 px-3 py-3 text-left font-normal">
        <Link
          id={`sale-card-${sale.id}`}
          href={detailLink.href}
          {...detailLink.armProps}
          prefetch={false}
          onClick={() => onSelect(sale.id)}
          aria-label={facts.linkLabel}
          className="font-semibold text-brand-navy underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft"
        >
          {facts.blocked.city ? (
            <AiReviewField fieldKey="property.city" fallback="Localisation à préciser" {...review}>
              {facts.city}
            </AiReviewField>
          ) : (
            facts.place
          )}
        </Link>
        {facts.departmentLine ? (
          <span className="mt-0.5 block text-xs text-ink-soft">{facts.departmentLine}</span>
        ) : null}
        {accessLine !== LISTING_DETAIL_LINE ? (
          <span className="mt-0.5 block text-xs text-ink-soft">{accessLine}</span>
        ) : null}
        {excludedNote ? (
          <span className="mt-0.5 block text-xs text-ink-strong">{excludedNote}</span>
        ) : null}
      </th>
      <td className="px-3 py-3">
        <AiReviewField
          fieldKey="property.property_type"
          fallback="Type de bien à confirmer"
          {...review}
        >
          {facts.typeLabel}
        </AiReviewField>
      </td>
      <td className="whitespace-nowrap px-3 py-3">
        {facts.blocked.surface ? (
          <AiReviewField
            fieldKey={facts.blocked.surface}
            fallback="Surface à confirmer"
            {...review}
          >
            {facts.surfaceText}
          </AiReviewField>
        ) : (
          facts.surfaceText
        )}
      </td>
      <td className="px-3 py-3">
        {/* Prix en marine, chiffres alignés (docs/design/fondations.md). */}
        <span className="block whitespace-nowrap font-semibold text-brand-navy tabular-nums">
          <AiReviewField fieldKey="sale.starting_price_eur" {...review}>
            {facts.priceText}
          </AiReviewField>
        </span>
        {facts.priceLabel ? (
          <span className="block text-xs text-ink-soft">{facts.priceLabel}</span>
        ) : null}
      </td>
      {analysisColumns ? (
        <td className="whitespace-nowrap px-3 py-3">
          {sale.occupancy_status ? (
            <span
              className={
                occupancyLabel(sale.occupancy_status) === "Libre"
                  ? "font-semibold text-success"
                  : /^(Occupé|Loué)/.test(occupancyLabel(sale.occupancy_status))
                    ? "font-semibold text-warning"
                    : ""
              }
            >
              <AiReviewField fieldKey="property.occupancy_status" {...review}>
                {occupancyLabel(sale.occupancy_status)}
              </AiReviewField>
            </span>
          ) : (
            <span className="text-ink-soft">n.c.</span>
          )}
        </td>
      ) : null}
      <td className="px-3 py-3">
        {facts.closing || facts.procedure.venueType === "tribunal" ? (
          <span className="block text-xs text-ink-soft">
            {facts.closing ? "Clôture le" : "Audience"}
          </span>
        ) : null}
        <AiReviewField fieldKey="sale.sale_date" {...review}>
          {facts.dateText}
        </AiReviewField>
      </td>
      <td className="px-3 py-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {pepite ? <PepiteInfoBadge variant="icon" floodExposed={pepiteFloodExposed} /> : null}
          {unlocked ? (
            <span className="rounded-md bg-gold px-2 py-0.5 text-xs font-semibold text-brand-navy">
              Débloquée
            </span>
          ) : null}
          {viewed ? (
            <span className="rounded-md bg-surface-tint px-2 py-0.5 text-xs font-semibold text-brand-navy">
              Vu
            </span>
          ) : null}
          <SaleCountdown
            sale={sale}
            precisionUnknown={locked}
            variant="chip"
            omitPast={facts.dateText === PAST_SALE_LABEL}
          />
          <SaleProcedureBadge procedure={facts.procedure} />
          {/* Pas la place d'un libellé en tableau : une icône, au nom accessible « N points à vérifier ». */}
          <PointsToVerifyBadge
            variant="icon"
            points={verifyPoints}
            detailHref={detailLink.href}
            detailLinkProps={detailLink.armProps}
            onNavigate={() => onSelect(sale.id)}
          />
        </div>
      </td>
      {analysisColumns ? (
        <td className="whitespace-nowrap px-3 py-3 text-right tabular-nums">
          {bidCeilingEur != null ? (
            <span className="font-semibold text-brand-navy">{formatPrice(bidCeilingEur)}</span>
          ) : (
            <>
              <span className="text-ink-soft" aria-hidden="true">
                –
              </span>
              <span className="sr-only">Aucun plafond enregistré</span>
            </>
          )}
        </td>
      ) : null}
      <td className="px-1 py-1 text-right">
        <FavoriteButton
          key={`${sale.id}:${favoriteScope ?? "anonymous"}`}
          saleId={sale.id}
          locked={locked}
          favoriteScope={favoriteScope}
          initialFavorite={initialFavorite}
        />
      </td>
    </tr>
  );
});

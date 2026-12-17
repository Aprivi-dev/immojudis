import Link from "next/link";
import { memo, type ComponentType } from "react";
import { AiReviewField } from "@/components/sale-detail/AiReviewField";
import { PepiteInfoBadge } from "@/components/PepiteBadge";
import type { AiReviewProjectionReadModel, AiReviewRequestStatus } from "@/lib/ai-review-guard";
import { formatPricePerM2, lowerFirst } from "@/lib/format";
import type { AuctionSale } from "@/lib/types";
import { keepUnitsTogether } from "./keep-units-together";
import { listingRowFacts } from "./listing-row-facts";
import { useSaleDetailLink } from "./use-sale-detail-link";
import type { ExcludedNoteFor } from "./SearchResultsList";

const SKELETON_ROWS = 8;

type FavoriteButtonComponent = ComponentType<{
  saleId: string;
  locked: boolean;
  favoriteScope: string | null;
  initialFavorite: boolean;
}>;

/**
 * Les mêmes annonces que les cartes, une ligne chacune, pour parcourir une page sur un petit écran :
 * date, type et surface, commune, prix, favori. Mêmes faits que le tableau (`listingRowFacts`), donc
 * rien que la carte ne montre pas au même visiteur ; ni photo, ni comparaison.
 */
export function SearchResultsDenseList({
  sales,
  returnTo,
  locked,
  isLoading,
  selectedSaleId,
  hoveredSaleId,
  onHover,
  onSelect,
  unlockedIds,
  pepiteSaleIds,
  pepiteExposedSaleIds,
  favoriteIds,
  favoriteScope,
  FavoriteButton,
  aiReviewBySaleId,
  aiReviewStatus = "disabled",
  excludedNoteFor,
}: {
  sales: AuctionSale[];
  returnTo: string;
  locked: boolean;
  isLoading: boolean;
  selectedSaleId: string | null;
  hoveredSaleId: string | null;
  onHover: (saleId: string | null) => void;
  onSelect: (saleId: string | null) => void;
  /** Ventes que le compte Découverte a débloquées. */
  unlockedIds: ReadonlySet<string>;
  pepiteSaleIds?: ReadonlySet<string>;
  pepiteExposedSaleIds?: ReadonlySet<string>;
  favoriteIds: ReadonlySet<string>;
  favoriteScope: string | null;
  /** Le cœur des cartes (`CompactFavoriteButton`), fourni par la liste qui porte l'état des favoris. */
  FavoriteButton: FavoriteButtonComponent;
  aiReviewBySaleId?: Readonly<Record<string, readonly AiReviewProjectionReadModel[]>>;
  aiReviewStatus?: AiReviewRequestStatus;
  /** La ligne « Contraire à vos choix : … » d'une vente (voir `SearchResultsList`). */
  excludedNoteFor?: ExcludedNoteFor;
}) {
  // Sans résultat, c'est l'état vide de la liste qui parle : pas de liste creuse.
  if (!isLoading && sales.length === 0) return null;
  return (
    <ul
      aria-label="Résultats en liste"
      className="divide-y divide-line-soft overflow-hidden rounded-lg border border-line-soft bg-white"
    >
      {isLoading
        ? Array.from({ length: SKELETON_ROWS }).map((_, index) => (
            <li key={index} aria-hidden="true" className="flex items-center gap-3 px-3 py-3.5">
              <div className="size-14 shrink-0 animate-pulse rounded-lg bg-surface-tint motion-reduce:animate-none" />
              <div className="h-12 flex-1 animate-pulse rounded bg-surface-tint motion-reduce:animate-none" />
            </li>
          ))
        : sales.map((sale) => {
            const pepite = pepiteSaleIds?.has(sale.id.toLowerCase()) === true;
            return (
              <DenseRow
                key={sale.id}
                sale={sale}
                returnTo={returnTo}
                locked={locked}
                active={selectedSaleId === sale.id || hoveredSaleId === sale.id}
                onHover={onHover}
                onSelect={onSelect}
                unlocked={unlockedIds.has(sale.id)}
                pepite={pepite}
                pepiteFloodExposed={
                  pepite && pepiteExposedSaleIds?.has(sale.id.toLowerCase()) === true
                }
                aiReviewProjections={aiReviewBySaleId?.[sale.id]}
                aiReviewStatus={aiReviewStatus}
                excludedNote={excludedNoteFor?.(sale, aiReviewBySaleId?.[sale.id], aiReviewStatus)}
                favoriteScope={favoriteScope}
                initialFavorite={favoriteIds.has(sale.id)}
                FavoriteButton={FavoriteButton}
              />
            );
          })}
    </ul>
  );
}

const DenseRow = memo(function DenseRow({
  sale,
  returnTo,
  locked,
  active,
  onHover,
  onSelect,
  unlocked,
  pepite,
  pepiteFloodExposed,
  aiReviewProjections,
  aiReviewStatus,
  excludedNote,
  favoriteScope,
  initialFavorite,
  FavoriteButton,
}: {
  sale: AuctionSale;
  returnTo: string;
  locked: boolean;
  active: boolean;
  onHover: (saleId: string | null) => void;
  onSelect: (saleId: string | null) => void;
  unlocked: boolean;
  pepite: boolean;
  pepiteFloodExposed: boolean;
  aiReviewProjections?: readonly AiReviewProjectionReadModel[] | null;
  aiReviewStatus: AiReviewRequestStatus;
  excludedNote?: string | null;
  favoriteScope: string | null;
  initialFavorite: boolean;
  FavoriteButton: FavoriteButtonComponent;
}) {
  const detailLink = useSaleDetailLink(sale.id, returnTo);
  const facts = listingRowFacts(sale, {
    locked,
    aiReviewProjections,
    aiReviewStatus,
    pepite,
    pepiteFloodExposed,
  });
  // Le pavé ne montre qu'un jour à venir, lisible et non bloqué ; sinon la date se dit en toutes
  // lettres après la commune (« Vente passée », « Date à confirmer »…).
  const dayParts = facts.blocked.date ? null : (facts.shortDate?.split(/\s+/u) ?? null);
  const dateInText = !dayParts;
  const place = facts.blocked.city ? (
    <AiReviewField fieldKey="property.city" fallback="Localisation à préciser" {...facts.review}>
      {facts.city}
    </AiReviewField>
  ) : facts.city ? (
    facts.departmentCode ? (
      `${facts.city} (${facts.departmentCode})`
    ) : (
      facts.city
    )
  ) : (
    (facts.departmentLine ?? "Localisation à préciser")
  );

  return (
    <li
      onMouseEnter={() => onHover(sale.id)}
      onMouseLeave={() => onHover(null)}
      onFocusCapture={() => onHover(sale.id)}
      onBlurCapture={() => onHover(null)}
      className={`relative grid grid-cols-[2.75rem_minmax(0,1fr)_2.75rem] items-center gap-x-2.5 px-3 py-3.5 min-[375px]:grid-cols-[3.5rem_minmax(0,1fr)_2.75rem] min-[375px]:gap-x-3 ${active ? "bg-surface-tint" : "hover:bg-surface-muted"}`}
    >
      {/* Toute la ligne mène à la fiche (motif de la carte) : le lien la couvre, le cœur passe dessus. */}
      <Link
        id={`sale-card-${sale.id}`}
        href={detailLink.href}
        {...detailLink.armProps}
        prefetch={false}
        onClick={() => onSelect(sale.id)}
        aria-label={facts.linkLabel}
        className="absolute inset-0 z-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold-soft"
      />
      <span
        aria-hidden={dateInText ? true : undefined}
        className="row-span-3 row-start-1 flex h-14 flex-col items-center justify-center rounded-lg bg-surface-tint leading-tight text-brand-navy"
      >
        {dayParts ? (
          dayParts.map((part, index) => (
            <span
              key={index}
              className={
                index === 0
                  ? "text-lg font-semibold tabular-nums"
                  : "text-xs font-semibold text-ink-strong"
              }
            >
              {part}
            </span>
          ))
        ) : (
          <span className="text-lg font-semibold text-ink-soft">–</span>
        )}
      </span>
      <p className="col-start-2 row-start-1 flex min-w-0 items-baseline text-sm font-semibold text-brand-navy min-[375px]:text-base">
        <span className="min-w-0 truncate">
          {facts.blocked.type ? (
            <AiReviewField
              fieldKey="property.property_type"
              fallback="Type de bien à confirmer"
              {...facts.review}
            >
              {facts.typeLabel}
            </AiReviewField>
          ) : (
            facts.typeLabel
          )}
        </span>
        {/* La surface ne se coupe pas ; en cours de vérification, sa mention peut se tronquer. */}
        <span className={`tabular-nums ${facts.blocked.surface ? "min-w-0 truncate" : "shrink-0"}`}>
          {"\u00a0· "}
          {facts.blocked.surface ? (
            <AiReviewField
              fieldKey={facts.blocked.surface}
              fallback="Surface à confirmer"
              {...facts.review}
            >
              {facts.surfaceText}
            </AiReviewField>
          ) : (
            keepUnitsTogether(facts.surfaceText)
          )}
        </span>
      </p>
      <div className="relative z-20 col-start-3 row-span-2 row-start-1 self-start justify-self-end">
        <FavoriteButton
          key={`${sale.id}:${favoriteScope ?? "anonymous"}`}
          saleId={sale.id}
          locked={locked}
          favoriteScope={favoriteScope}
          initialFavorite={initialFavorite}
        />
      </div>
      <p className="col-start-2 row-start-2 flex min-w-0 items-center gap-1.5 text-sm text-ink-soft">
        <span className="min-w-0 truncate">
          {place}
          {dateInText ? (
            <>
              {" · "}
              <AiReviewField
                fieldKey="sale.sale_date"
                fallback="Date à confirmer"
                {...facts.review}
              >
                {facts.dateText}
              </AiReviewField>
            </>
          ) : null}
        </span>
        {/* Les repères de la photo d'une carte, comme dans la colonne « Statut » du tableau. */}
        {pepite ? (
          <span className="relative z-20 shrink-0">
            <PepiteInfoBadge variant="icon" floodExposed={pepiteFloodExposed} />
          </span>
        ) : null}
        {unlocked ? (
          <span className="shrink-0 rounded-md bg-gold px-2 py-0.5 text-xs font-semibold text-brand-navy">
            Débloquée
          </span>
        ) : null}
      </p>
      <p className="col-span-2 col-start-2 row-start-3 flex flex-wrap items-baseline gap-x-1">
        <span className="max-w-full truncate text-base font-semibold text-brand-navy tabular-nums">
          <AiReviewField fieldKey="sale.starting_price_eur" {...facts.review}>
            {facts.priceText}
          </AiReviewField>
        </span>
        {facts.priceLabel ? (
          <span className="text-xs text-ink-soft">{lowerFirst(facts.priceLabel)}</span>
        ) : null}
        {facts.pricePerM2 != null ? (
          <span className="whitespace-nowrap text-xs text-ink-soft tabular-nums">
            · {formatPricePerM2(facts.pricePerM2)}
          </span>
        ) : null}
      </p>
      {excludedNote ? (
        <p className="col-span-2 col-start-2 row-start-4 truncate text-xs text-ink-strong">
          {excludedNote}
        </p>
      ) : null}
    </li>
  );
});

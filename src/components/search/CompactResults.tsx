import type { ComponentType } from "react";
import type { AiReviewProjectionReadModel, AiReviewRequestStatus } from "@/lib/ai-review-guard";
import type { DisplayedResultsView } from "@/lib/search/results-view";
import type { SalesAgenda } from "@/lib/search/sales-agenda";
import type { AGENDA_VIEW } from "@/lib/search/search-url-state";
import type { AuctionSale } from "@/lib/types";
import { SearchResultsAgenda } from "./SearchResultsAgenda";
import { SearchResultsDenseList } from "./SearchResultsDenseList";
import { SearchResultsTable, type TableSortProps } from "./SearchResultsTable";
import type { ExcludedNoteFor } from "./SearchResultsList";
import type { FollowedSaleDossier } from "./use-followed-sales";

/** Ce que reçoivent les vues compactes ; la liste dense et l'agenda en lisent une partie. */
export type CompactResultsProps = {
  /**
   * Abonné de l'offre Analyse : « Mon dossier » des ventes suivies, pour la colonne « Mon plafond ».
   * Les colonnes « Occupation » et « Mon plafond » n'existent que pour qui voit l'occupation.
   */
  dossierBySaleId?: ReadonlyMap<string, FollowedSaleDossier>;
  sales: AuctionSale[];
  returnTo: string;
  locked: boolean;
  analysisLocked: boolean;
  /** Compte reconnu, liste publique gardée le temps de la vérification : ligne d'accès neutre. */
  verifying?: boolean;
  isLoading: boolean;
  selectedSaleId: string | null;
  hoveredSaleId: string | null;
  onHover: (saleId: string | null) => void;
  onSelect: (saleId: string | null) => void;
  /** Ventes que le compte Découverte a débloquées. */
  unlockedIds: ReadonlySet<string>;
  /** Le déblocage gratuit du compte est lu et n'a pas servi (ligne d'accès du tableau). */
  freeUnlockAvailable: boolean;
  /** Pépites publiables : une icône « Pépite », avec son texte pour lecteur d'écran. */
  pepiteSaleIds?: ReadonlySet<string>;
  /** Parmi les pépites, celles dont le bien est dans le périmètre d'un PPRi (mention courte). */
  pepiteExposedSaleIds?: ReadonlySet<string>;
  favoriteIds: ReadonlySet<string>;
  favoriteScope: string | null;
  /**
   * Le cœur des cartes (`CompactFavoriteButton`), fourni par la liste qui porte l'état des favoris :
   * ni lui ni sa fenêtre de confirmation n'entrent dans ce module chargé à la demande.
   */
  FavoriteButton: ComponentType<{
    saleId: string;
    locked: boolean;
    favoriteScope: string | null;
    initialFavorite: boolean;
  }>;
  aiReviewBySaleId?: Readonly<Record<string, readonly AiReviewProjectionReadModel[]>>;
  aiReviewStatus?: AiReviewRequestStatus;
  /** La ligne « Contraire à vos choix : … » d'une vente (voir `SearchResultsList`). */
  excludedNoteFor?: ExcludedNoteFor;
};

/**
 * Vue compacte à rendre : le tableau, la liste dense, ou l'agenda lui-même (ses groupes, calculés par
 * la page). Une vue agenda sans ses groupes ne peut pas s'écrire.
 */
export type CompactLayout =
  | Exclude<DisplayedResultsView, "cards" | typeof AGENDA_VIEW>
  | SalesAgenda;

/**
 * Vues compactes des résultats : le tableau sur écran large et la liste dense en dessous
 * (`?view=list`), l'agenda (`?view=agenda`). Un seul module pour les trois, chargé à la demande par
 * `SearchResultsList` : passer de l'une à l'autre (rotation, fenêtre redimensionnée, bascule) ne
 * télécharge rien de plus, et une seule vue est rendue à la fois (les identifiants
 * `sale-card-<id>` restent uniques).
 */
export function CompactResults({
  layout,
  sort,
  onSortChange,
  ...props
}: { layout: CompactLayout } & CompactResultsProps & TableSortProps) {
  // Sans résultat, c'est l'état vide de la liste qui parle : pas de vue creuse.
  if (!props.isLoading && props.sales.length === 0) return null;
  if (layout === "table") {
    return <SearchResultsTable {...props} sort={sort} onSortChange={onSortChange} />;
  }
  if (layout === "dense") return <SearchResultsDenseList {...props} />;
  return <SearchResultsAgenda {...props} agenda={layout} />;
}

import type { ComponentType } from "react";
import type { AiReviewProjectionReadModel, AiReviewRequestStatus } from "@/lib/ai-review-guard";
import type { SearchSortKey } from "@/lib/search/search-url-state";
import type { AuctionSale } from "@/lib/types";
import { SearchResultsDenseList } from "./SearchResultsDenseList";
import { SearchResultsTable } from "./SearchResultsTable";
import type { ExcludedNoteFor } from "./SearchResultsList";
import type { FollowedSaleDossier } from "./use-followed-sales";

/** Ce que reçoivent les deux vues compactes ; la liste dense en lit une partie. */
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
  /** Tri de la recherche (`sort=` de l'adresse), que les en-têtes du tableau changent. */
  sort: SearchSortKey;
  onSortChange: (sort: SearchSortKey) => void;
};

/**
 * Vue compacte des résultats (`?view=list`) : le tableau sur écran large, la liste dense en
 * dessous. Un seul module pour les deux, chargé à la demande par `SearchResultsList` : passer de
 * l'un à l'autre (rotation, fenêtre redimensionnée) ne télécharge rien de plus, et une seule des
 * deux vues est rendue à la fois (les identifiants `sale-card-<id>` restent uniques).
 */
export function CompactResults({
  layout,
  ...props
}: { layout: "dense" | "table" } & CompactResultsProps) {
  // Sans résultat, c'est l'état vide de la liste qui parle : pas de vue creuse.
  if (!props.isLoading && props.sales.length === 0) return null;
  return layout === "table" ? (
    <SearchResultsTable {...props} />
  ) : (
    <SearchResultsDenseList {...props} />
  );
}

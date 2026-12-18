import type { Map as MapboxMap, Popup } from "mapbox-gl";
import {
  AI_REVIEW_ENERGY_FIELD_KEYS,
  NOTHING_BLOCKED,
  getAiReviewFieldResult,
  saleBlockedFields,
  type AiReviewFieldKey,
  type AiReviewProjectionReadModel,
  type AiReviewRequestStatus,
  type SaleBlockedFields,
} from "@/lib/ai-review-guard";
import { dpeColor, extractDpe } from "@/lib/dpe";
import { formatDate, formatPricePerM2, formatStartingPrice, propertyTypeLabel } from "@/lib/format";
import { pricePerM2 } from "@/lib/geo";
import { escapeHtml } from "@/lib/guards";
import { mapboxSatelliteImageUrl } from "@/lib/mapbox";
import {
  isApproximatePosition,
  isMunicipalityCenter,
  isUnverifiedPrecision,
} from "@/lib/mapbox-sales";
import { MAP_PALETTE } from "@/lib/map-palette";
import { SALES_MAP_PARAM, safeSalesReturnTo, saleDetailPath } from "@/lib/navigation";
import { PEPITE_LABEL } from "@/lib/pepite-copy";
import { FLOOD_EXPOSED_SHORT } from "@/lib/pepite-flood-copy";
import { saleHeading } from "@/lib/sale-heading";
import { firstPropertyImage } from "@/lib/sale-media";
import { withDisplayCity } from "@/lib/search/city-name";
import { getDisplaySurface, getSaleSurface } from "@/lib/surface";
import type { AuctionSale } from "@/lib/types";

/**
 * Contenu de la bulle de la carte de /sales (`MapPanel` la place et l'ouvre) : la fiche d'une vente,
 * ou, quand le point cliqué en cache plusieurs (décision 60), une ligne compacte par vente (mise à
 * prix, type, surface, date d'audience) et son lien vers la fiche. Les deux suivent les mêmes droits
 * (`PopupAccess`) et mènent au même lien de fiche : la liste ne montre rien que la bulle d'une vente
 * ne montre déjà au même visiteur.
 */

/** Vente de la carte et les champs que la relecture IA en retient (`MapPanel`). */
export type ReviewedMapSale = AuctionSale & { blocked: SaleBlockedFields };

/**
 * Vente de la carte vidée de ce que la relecture IA retient, avec les champs retenus (`blocked`) : la
 * bulle les lit pour dire la même chose que la liste (« Type de bien à confirmer »). Pour les champs
 * que la bulle lit, même règle que la copie de la fiche (`saleForAiReviewDisplay`), vérifiée par
 * `map-sale-popup.test.ts`. La carte vide en plus les coordonnées et les blocs de la source ; la fiche,
 * des champs que la bulle ne lit pas (visites, prix d'adjudication, conflits de sources). La copie de
 * la fiche n'est pas réutilisée ici : elle alourdit le JavaScript client (mesuré le 18/12/2026 :
 * +4 287 octets au total).
 */
export function saleForMapReview(
  sale: AuctionSale,
  projections: readonly AiReviewProjectionReadModel[] | undefined,
  requestStatus: AiReviewRequestStatus,
  preview: boolean,
): ReviewedMapSale {
  // L'aperçu public garde son propre contrat d'affichage. Pour un compte, même règle que les cartes et
  // la fiche : un champ n'est vidé que si la relecture renvoie sa ligne ; relecture en attente ou en
  // échec, rien n'est vidé (la vente retenue est mise en quarantaine côté serveur).
  if (preview || requestStatus === "disabled") return { ...sale, blocked: NOTHING_BLOCKED };

  const blocked = saleBlockedFields({
    aiReviewProjections: projections,
    aiReviewStatus: requestStatus,
  });
  const review = (fieldKey: AiReviewFieldKey) =>
    getAiReviewFieldResult(projections, fieldKey, requestStatus).blocked;
  const { type: typeBlocked, city: cityBlocked, date: dateBlocked, price: priceBlocked } = blocked;
  const surfaceBlocked = blocked.surface != null;
  const occupancyBlocked = review("property.occupancy_status");
  const roomsBlocked = review("property.rooms_count");
  const parkingBlocked = review("property.parking_count");
  const energyBlocked = AI_REVIEW_ENERGY_FIELD_KEYS.some(review);

  if (
    !typeBlocked &&
    !cityBlocked &&
    !dateBlocked &&
    !priceBlocked &&
    !surfaceBlocked &&
    !occupancyBlocked &&
    !roomsBlocked &&
    !parkingBlocked &&
    !energyBlocked
  ) {
    return { ...sale, blocked };
  }

  return {
    ...sale,
    blocked,
    // Le titre stocké peut redire le type ou la commune : comme sur la fiche, rien ne s'en déduit.
    ...(typeBlocked || cityBlocked ? { title: null } : {}),
    property_type: typeBlocked ? null : sale.property_type,
    city: cityBlocked ? null : sale.city,
    department: cityBlocked ? null : sale.department,
    postal_code: cityBlocked ? null : sale.postal_code,
    address: cityBlocked ? null : sale.address,
    tribunal_city: cityBlocked ? null : sale.tribunal_city,
    latitude: cityBlocked ? null : sale.latitude,
    longitude: cityBlocked ? null : sale.longitude,
    sale_date: dateBlocked ? null : sale.sale_date,
    starting_price_eur: priceBlocked ? null : sale.starting_price_eur,
    occupancy_status: occupancyBlocked ? null : sale.occupancy_status,
    rooms_count: roomsBlocked ? null : sale.rooms_count,
    bedrooms_count: roomsBlocked ? null : sale.bedrooms_count,
    parking_count: parkingBlocked ? null : sale.parking_count,
    ...(surfaceBlocked
      ? {
          surface_withheld: true,
          habitable_surface_m2: null,
          carrez_surface_m2: null,
          land_surface_m2: null,
          app_surface_m2: null,
          app_surface_kind: null,
          surface_scope: null,
          surface_source: null,
          surface_confidence: null,
          surface_evidence: null,
        }
      : {}),
    ...(energyBlocked
      ? {
          source_blocks: null,
          source_blocks_by_source: null,
          documents_rich: null,
        }
      : {}),
  };
}

/** Vente localisable : seules celles-ci ont un point et une bulle sur la carte. */
export type MappedSale = ReviewedMapSale & { latitude: number; longitude: number };

/** Ce que l'offre du visiteur lui montre dans la bulle. */
export type PopupAccess = { preview: boolean; analysisLocked: boolean; detailLoading: boolean };

/**
 * Précision de la position (centre de la commune, point douteux, même endroit) : jamais dans l'aperçu
 * sans compte, dont les positions sont arrondies à environ 1 km.
 */
function showsPositionPrecision(access: PopupAccess): boolean {
  return !access.preview;
}

/** Aperçu sans compte : positions arrondies, fiche réservée aux comptes (une vente, plusieurs). */
const PREVIEW_POSITION_NOTE = {
  one: "Position approximative · fiche complète avec un compte gratuit",
  many: "Positions approximatives · fiches complètes avec un compte gratuit",
};

/** Cadenas (tracé lucide « lock ») suivi de « Offre Analyse », pour une valeur réservée. */
const ANALYSIS_LOCK_HTML =
  '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:inline;vertical-align:-1px;margin-right:3px"><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>Offre Analyse';

/**
 * Contenu de la fenêtre : la fiche détaillée (déjà relue) quand elle est celle de cette vente, la
 * ligne de carte sinon. La position, sa précision et le repère « Pépite » viennent toujours de la
 * ligne de carte : la fiche détaillée ne les porte pas.
 */
export function salePopupHtml(
  row: MappedSale,
  reviewedDetail: AuctionSale | null,
  access: PopupAccess,
) {
  const detail = reviewedDetail?.id === row.id ? reviewedDetail : null;
  return buildPopupHtml(
    {
      ...(detail ?? row),
      blocked: row.blocked,
      pepite: row.pepite,
      pepiteFloodExposed: row.pepiteFloodExposed,
      location_precision: row.location_precision,
      quality_flags: row.quality_flags,
      latitude: row.latitude,
      longitude: row.longitude,
    },
    access,
  );
}

/**
 * Adresse du « Voir le détail » de la fenêtre : la fiche, avec la recherche en cours (`from`) et
 * `map=true`, pour que « Retour à la carte » rouvre la carte. La fenêtre n'existe qu'après un clic
 * dans le navigateur : l'origine n'entre dans aucun HTML rendu par le serveur ni pour les robots.
 */
function popupDetailUrl(saleId: string): string {
  const search = new URLSearchParams(window.location.search);
  search.set(SALES_MAP_PARAM, "true");
  const from = safeSalesReturnTo(`${window.location.pathname}?${search.toString()}`);
  return saleDetailPath(saleId, from);
}

function buildPopupHtml(row: MappedSale, access: PopupAccess) {
  // Nom de la commune mis en forme pour l'affichage, comme sur les cartes de la liste.
  const sale = withDisplayCity(row);
  const saleTitle = saleHeading(sale, sale.blocked).text;
  const dpe = extractDpe(sale);
  const dpeTheme = dpeColor(dpe.class);
  const surface = getSaleSurface(sale);
  const displaySurface = getDisplaySurface(sale);
  const pricePerSquareMeter = pricePerM2(sale.starting_price_eur, surface.value, surface.kind);
  const score =
    sale.investment_score == null ? "non calculé" : `${Math.round(sale.investment_score)}`;
  const riskCount = sale.risks?.length ?? 0;
  const riskLabel =
    riskCount > 1
      ? `${riskCount} risques signalés`
      : riskCount === 1
        ? "1 risque signalé"
        : "à vérifier dans les pièces";
  const imageUrl = access.preview
    ? firstPropertyImage(sale.media)
    : mapboxSatelliteImageUrl({
        lat: sale.latitude,
        lng: sale.longitude,
        zoom: 15,
        width: 420,
        height: 250,
      }) || firstPropertyImage(sale.media);
  const detailUrl = popupDetailUrl(sale.id);
  const positionNote = isMunicipalityCenter(sale)
    ? "Centre de la commune, position approximative"
    : isUnverifiedPrecision(sale)
      ? "Précision non vérifiée"
      : isApproximatePosition(sale)
        ? "Position approximative"
        : "";
  const location = [sale.city, sale.tribunal_city ?? sale.tribunal_name]
    .filter(Boolean)
    .join(" · ");

  return `
    <article class="immo-mapbox-popup-card">
      ${
        imageUrl
          ? `<img class="immo-mapbox-popup-image" src="${escapeHtml(
              imageUrl,
            )}" alt="" loading="lazy" decoding="async" referrerpolicy="strict-origin-when-cross-origin" />`
          : ""
      }
      <div class="immo-mapbox-popup-body">
        <strong class="immo-mapbox-popup-price">${escapeHtml(
          formatStartingPrice(sale.starting_price_eur),
        )}</strong>
        <a class="immo-mapbox-popup-title" href="${escapeHtml(detailUrl)}">${escapeHtml(
          saleTitle,
        )}</a>
        <p class="immo-mapbox-popup-location">${escapeHtml(location)}</p>
        ${
          sale.pepite
            ? `<p class="immo-mapbox-popup-location"><strong>${escapeHtml(PEPITE_LABEL)}</strong> · repère calculé automatiquement</p>`
            : ""
        }
        ${
          sale.pepite && sale.pepiteFloodExposed
            ? `<p class="immo-mapbox-popup-location">${escapeHtml(FLOOD_EXPOSED_SHORT)}</p>`
            : ""
        }
        <div class="immo-mapbox-popup-metrics">
          <span>${escapeHtml(displaySurface.label)}</span>
          <span>${escapeHtml(formatPricePerM2(pricePerSquareMeter))}</span>
          <span>Indice Immojudis : ${access.analysisLocked ? ANALYSIS_LOCK_HTML : escapeHtml(score)} <a class="immo-mapbox-popup-help" href="/classement-des-annonces" aria-label="Comment est calculé l’indice Immojudis (score d’investissement) ?">?</a></span>
          <span>Risques : ${access.analysisLocked ? ANALYSIS_LOCK_HTML : escapeHtml(riskLabel)}</span>
        </div>
        <div class="immo-mapbox-popup-tags">
          <span>${escapeHtml(propertyTypeLabel(sale.property_type))}</span>
          ${sale.sale_date ? `<span>${escapeHtml(formatDate(sale.sale_date))}</span>` : ""}
          ${
            !access.analysisLocked && dpe.class
              ? `<span style="background:${escapeHtml(
                  dpeTheme?.background ?? "#eef3f5",
                )};border-color:${escapeHtml(
                  dpeTheme?.border ?? "transparent",
                )};color:${escapeHtml(dpeTheme?.foreground ?? MAP_PALETTE.navy)}">DPE ${escapeHtml(
                  dpe.class,
                )}</span>`
              : ""
          }
        </div>
        ${
          access.detailLoading
            ? '<p class="immo-mapbox-popup-location">Chargement des informations complémentaires…</p>'
            : ""
        }
        ${
          positionNote && showsPositionPrecision(access)
            ? `<p class="immo-mapbox-popup-location">${escapeHtml(positionNote)}</p>`
            : ""
        }
        ${access.preview ? `<p class="immo-mapbox-popup-location">${PREVIEW_POSITION_NOTE.one}</p>` : ""}
        <a class="immo-mapbox-popup-link" href="${escapeHtml(detailUrl)}">Voir le détail</a>
      </div>
    </article>
  `;
}

let nextTitleId = 0;

/** Ventes du point cliqué, groupées par position affichée (voir `saleIdsByPosition`). */
export type SaleGroups = readonly (readonly MappedSale[])[];

/** Ce que la liste affiche : deux listes au contenu égal ne se redessinent pas. */
type StackView = {
  title: string;
  note: string | null;
  rows: Array<{ saleId: string; href: string; price: string; facts: string; flood: string | null }>;
};

/** Liste ouverte : `update` la redessine si son contenu change, la ferme s'il reste moins de deux ventes. */
export type SaleStackPopup = { update(groups: SaleGroups, access: PopupAccess): boolean };

function stackPlace(groups: SaleGroups, access: PopupAccess): string {
  if (!showsPositionPrecision(access)) return "dans ce secteur";
  if (groups.length > 1) return "autour de ce point";
  return groups[0].every(isMunicipalityCenter) ? "au centre de la commune" : "à cet endroit";
}

function saleStackView(groups: SaleGroups, access: PopupAccess): StackView {
  const sales = groups.flat();
  return {
    title: `${sales.length} ventes ${stackPlace(groups, access)}`,
    note: access.preview ? PREVIEW_POSITION_NOTE.many : null,
    rows: sales.map((sale) => ({
      saleId: sale.id,
      href: popupDetailUrl(sale.id),
      price: formatStartingPrice(sale.starting_price_eur),
      facts: saleFacts(sale),
      flood: sale.pepite && sale.pepiteFloodExposed ? FLOOD_EXPOSED_SHORT : null,
    })),
  };
}

/**
 * Remplit `popup` avec la liste et l'ouvre, sur la ligne de carte de la première vente : le premier
 * lien prend le focus, Échap referme la bulle et rend le focus à la carte.
 */
export function openSaleStackPopup(
  popup: Popup,
  map: MapboxMap,
  groups: SaleGroups,
  access: PopupAccess,
): SaleStackPopup {
  let view = saleStackView(groups, access);
  const root = element("div", "immo-mapbox-stack");
  root.append(...stackNodes(view));
  popup.setDOMContent(root).addTo(map);
  root.querySelector("a")?.focus({ preventScroll: true });
  // Écouté sur `window` à la capture : sur mobile, la carte est dans une fenêtre Radix qui lit Échap
  // sur `document` à la capture, et se fermerait avec la bulle.
  const closeOnEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !root.contains(event.target as Node | null)) return;
    event.stopPropagation();
    popup.remove();
    map.getCanvas().focus({ preventScroll: true });
  };
  window.addEventListener("keydown", closeOnEscape, true);
  popup.once("close", () => window.removeEventListener("keydown", closeOnEscape, true));
  return {
    update(nextGroups, nextAccess) {
      const next = saleStackView(nextGroups, nextAccess);
      if (next.rows.length < 2) {
        popup.remove();
        return false;
      }
      if (JSON.stringify(next) === JSON.stringify(view)) return true;
      view = next;
      const active = document.activeElement;
      const focused =
        active instanceof HTMLElement && root.contains(active) && active.dataset.saleId;
      root.replaceChildren(...stackNodes(view));
      const [first] = nextGroups.flat();
      popup.setLngLat([first.longitude, first.latitude]);
      [...root.querySelectorAll("a")]
        .find((link) => focused && link.dataset.saleId === focused)
        ?.focus({ preventScroll: true });
      return true;
    },
  };
}

function stackNodes(view: StackView): HTMLElement[] {
  nextTitleId += 1;
  const titleId = `immo-mapbox-stack-title-${nextTitleId}`;
  const title = element("p", "immo-mapbox-stack-title", view.title);
  title.id = titleId;
  const list = element("ul", "immo-mapbox-stack-list");
  list.setAttribute("aria-labelledby", titleId);
  for (const row of view.rows) {
    const link = element("a", "immo-mapbox-stack-row");
    link.href = row.href;
    link.dataset.saleId = row.saleId;
    // Séparateurs lus seulement : le nom du lien ne colle pas le prix aux faits.
    link.append(
      element("strong", "immo-mapbox-stack-price", row.price),
      element("span", "sr-only", ", "),
      element("span", "immo-mapbox-stack-facts", row.facts),
    );
    if (row.flood) {
      link.append(
        element("span", "sr-only", ", "),
        element("span", "immo-mapbox-stack-facts", row.flood),
      );
    }
    const item = document.createElement("li");
    item.append(link);
    list.append(item);
  }
  const note = view.note ? [element("p", "immo-mapbox-stack-note", view.note)] : [];
  return [title, ...note, list];
}

function saleFacts(sale: AuctionSale): string {
  const surface = getDisplaySurface(sale);
  return [
    sale.pepite ? PEPITE_LABEL : null,
    propertyTypeLabel(sale.property_type),
    surface.value == null ? null : surface.label,
    sale.sale_date ? formatDate(sale.sale_date) : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

import type { Map as MapboxMap, Popup } from "mapbox-gl";
import { formatDate, formatStartingPrice, propertyTypeLabel } from "@/lib/format";
import { isMunicipalityCenter } from "@/lib/mapbox-sales";
import { getDisplaySurface } from "@/lib/surface";
import type { AuctionSale } from "@/lib/types";

/**
 * Bulle de la carte de /sales quand le point cliqué cache plusieurs ventes (décision 60) : une ligne
 * compacte par vente (mise à prix, type, surface, date d'audience), chacune un lien vers sa fiche,
 * sans fiche dans la bulle. Les valeurs viennent des lignes de carte déjà relues que `MapPanel` lui
 * passe, et sont celles que la bulle d'une vente montre au même visiteur : rien de plus.
 */

type StackOptions = {
  preview: boolean;
  detailUrl: (saleId: string) => string;
};

let nextTitleId = 0;

/** « 3 ventes à cet endroit », ou « au centre de la commune » quand c'est le cas de toutes. */
export function saleStackTitle(sales: readonly AuctionSale[], preview: boolean): string {
  // Comme la mention de position de la bulle d'une vente : jamais dans l'aperçu sans compte.
  const place =
    !preview && sales.every(isMunicipalityCenter) ? "au centre de la commune" : "à cet endroit";
  return `${sales.length} ventes ${place}`;
}

/**
 * Remplit `popup` avec la liste et l'ouvre : le premier lien prend le focus, Échap referme la bulle
 * et rend le focus à la carte.
 */
export function openSaleStackPopup(
  popup: Popup,
  map: MapboxMap,
  sales: readonly AuctionSale[],
  options: StackOptions,
) {
  const content = saleStackElement(sales, options);
  popup.setDOMContent(content).addTo(map);
  content.querySelector("a")?.focus();
  // Écouté sur `window` à la capture : sur mobile, la carte est dans une fenêtre Radix qui lit Échap
  // sur `document` à la capture, et se fermerait avec la bulle.
  const closeOnEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !content.contains(event.target as Node | null)) return;
    event.stopPropagation();
    popup.remove();
    map.getCanvas().focus();
  };
  window.addEventListener("keydown", closeOnEscape, true);
  popup.once("close", () => window.removeEventListener("keydown", closeOnEscape, true));
}

function saleStackElement(sales: readonly AuctionSale[], { preview, detailUrl }: StackOptions) {
  nextTitleId += 1;
  const titleId = `immo-mapbox-stack-title-${nextTitleId}`;
  const title = element("p", "immo-mapbox-stack-title", saleStackTitle(sales, preview));
  title.id = titleId;
  const list = element("ul", "immo-mapbox-stack-list");
  list.setAttribute("aria-labelledby", titleId);
  for (const sale of sales) {
    const link = element("a", "immo-mapbox-stack-row");
    link.href = detailUrl(sale.id);
    link.append(
      element("strong", "immo-mapbox-stack-price", formatStartingPrice(sale.starting_price_eur)),
      element("span", "immo-mapbox-stack-facts", saleFacts(sale)),
    );
    const item = document.createElement("li");
    item.append(link);
    list.append(item);
  }
  const root = element("div", "immo-mapbox-stack");
  root.append(title, list);
  return root;
}

function saleFacts(sale: AuctionSale): string {
  const surface = getDisplaySurface(sale);
  return [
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

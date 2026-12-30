import { formatPrice } from "@/lib/format";
import type { AiReviewProjectionReadModel, AiReviewRequestStatus } from "@/lib/ai-review-guard";
import { saleForSearchReview } from "@/lib/search/reviewed-sale";
import type { AuctionSale } from "@/lib/types";
import styles from "./SalesFigure.module.css";

type Pin = { sale: AuctionSale; x: number; y: number };

/** Latitude projetée comme le contour de `france-points.svg` (Mercator), en degrés. */
const mercator = (latitude: number) =>
  (Math.log(Math.tan(Math.PI / 4 + (latitude * Math.PI) / 360)) * 180) / Math.PI;

/** Cadre de l'image : ouest et est en longitude, nord et sud en latitude. */
const FRAME = { west: -4.795, east: 9.56, north: mercator(51.089), south: mercator(41.333) };

/** Position dans l'image, en pourcentage ; `null` hors du cadre (outre-mer) ou sans coordonnées. */
export function figurePin(sale: AuctionSale): Pin | null {
  if (sale.latitude == null || sale.longitude == null) return null;
  const x = ((sale.longitude - FRAME.west) / (FRAME.east - FRAME.west)) * 100;
  const y = ((FRAME.north - mercator(sale.latitude)) / (FRAME.north - FRAME.south)) * 100;
  return x >= 0 && x <= 100 && y >= 0 && y <= 100 ? { sale, x, y } : null;
}

/** Place d'une étiquette de prix, en pourcentage de l'image. */
const TAG = { width: 21, height: 6 };

type Side = "right" | "left";

/** Côté où écrire le prix de chaque vente, sans recouvrir un autre prix ni un autre carré. */
function tagSides(pins: readonly Pin[]): Map<string, Side> {
  const sides = new Map<string, Side>();
  const placed: { x: number; y: number }[] = [];
  for (const pin of pins) {
    const side = (["right", "left"] as const).find((candidate) => {
      const x = candidate === "right" ? pin.x : pin.x - TAG.width;
      const free = (other: { x: number; y: number }, width: number) =>
        Math.abs(other.y - pin.y) > TAG.height || other.x + width < x || other.x > x + TAG.width;
      if (!placed.every((other) => free(other, TAG.width))) return false;
      if (!pins.every((other) => other === pin || free(other, 0))) return false;
      placed.push({ x, y: pin.y });
      return true;
    });
    if (side) sides.set(pin.sale.id, side);
  }
  return sides;
}

/**
 * La France en points et les ventes de la page, un carré chacune ; la vente survolée dans la liste
 * s'agrandit. Un dessin, pas une carte : ni tuile ni requête Mapbox. Décoratif (`aria-hidden`) : tout
 * ce qu'il montre est écrit dans la liste.
 */
export function SalesFigure({
  sales,
  activeSaleId,
  aiReviewBySaleId,
  aiReviewStatus = "disabled",
}: {
  sales: readonly AuctionSale[];
  activeSaleId?: string | null;
  /** Comme les annonces : ce qui est en cours de vérification (prix, ville) n'est pas montré. */
  aiReviewBySaleId?: Readonly<Record<string, readonly AiReviewProjectionReadModel[]>>;
  aiReviewStatus?: AiReviewRequestStatus;
}) {
  const pins = sales
    .map((sale) =>
      figurePin(saleForSearchReview(sale, aiReviewBySaleId?.[sale.id], aiReviewStatus)),
    )
    .filter((pin) => pin !== null);
  const sides = tagSides(pins);
  return (
    <div aria-hidden="true" className={styles.frame}>
      <div className={styles.france}>
        {pins.map((pin) => {
          const active = pin.sale.id === activeSaleId;
          const price = pin.sale.starting_price_eur;
          return (
            <span
              key={pin.sale.id}
              className={styles.pin}
              data-active={active || undefined}
              data-side={sides.get(pin.sale.id) ?? (pin.x > 62 ? "left" : "right")}
              style={{ left: `${pin.x.toFixed(2)}%`, top: `${pin.y.toFixed(2)}%` }}
            >
              {price != null && (active || sides.has(pin.sale.id)) ? (
                <span className={styles.tag}>
                  {formatPrice(price)}
                  {active && pin.sale.city ? <span className="block">{pin.sale.city}</span> : null}
                </span>
              ) : null}
            </span>
          );
        })}
      </div>
    </div>
  );
}

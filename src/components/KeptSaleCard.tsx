import { NOTHING_BLOCKED } from "@/lib/ai-review-guard";
import type { KeptFavoriteSale } from "@/lib/kept-favorite-sales";
import { PASSED_SALE_LABEL } from "@/lib/listing-evidence";
import { POSTPONED_SALE_LABEL } from "@/lib/postponed-sale";
import { saleHeading } from "@/lib/sale-heading";
import { FavoriteButton } from "./FavoriteButton";
import { FollowedSaleSummary } from "./FollowedSaleSummary";

/** Un favori gardé après sa date : son nom, son état, et de quoi le retirer. Sa fiche n'est plus publiée. */
export function KeptSaleCard({ sale }: { sale: KeptFavoriteSale }) {
  const { propertyType, city, surfaceM2 } = sale;
  const heading = saleHeading(
    { property_type: propertyType, city, app_surface_m2: surfaceM2 },
    NOTHING_BLOCKED,
  );
  return (
    <FollowedSaleSummary
      heading={heading.text}
      sale={{ ...sale, saleDate: sale.postponed ? undefined : sale.saleDate }}
      label={sale.postponed ? POSTPONED_SALE_LABEL : PASSED_SALE_LABEL}
    >
      <FavoriteButton saleId={sale.saleId} listed className="mt-3" />
    </FollowedSaleSummary>
  );
}

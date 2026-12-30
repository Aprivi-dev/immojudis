import { SaleDetailLink } from "@/components/SaleDetailLink";
import { favoriteDossierStatusLabel } from "@/lib/favorite-dossier-shared";
import { formatPrice } from "@/lib/format";
import type { FavoriteSale } from "@/lib/favorites";

/** L'enchère plafond que la personne a enregistrée ; `null` si elle n'en a pas. */
export function savedBidCeiling({ bidCeilingEur }: Pick<FavoriteSale, "bidCeilingEur">) {
  // Jamais « 0 € » : un plafond nul (ancienne saisie) s'affiche comme absent.
  return bidCeilingEur != null && bidCeilingEur > 0 ? bidCeilingEur : null;
}

export function BidCeilingText({ ceilingEur }: { ceilingEur: number }) {
  return (
    <span>
      <span className="font-semibold text-brand-navy">Mon plafond :</span>{" "}
      <span className="tabular-nums">{formatPrice(ceilingEur)}</span>
    </span>
  );
}

/**
 * « Mon dossier » (point 68) sous un favori : le statut et l'enchère plafond que la personne a
 * enregistrés sur la fiche. Rien d'enregistré : seulement le lien pour le noter. Sans `ceiling`, le
 * plafond est déjà écrit à côté de son dessin.
 */
export function FavoriteDossierLine({
  favorite,
  ceiling = true,
  className = "",
}: {
  favorite: Pick<FavoriteSale, "saleId" | "personalStatus" | "bidCeilingEur">;
  ceiling?: boolean;
  className?: string;
}) {
  const ceilingEur = savedBidCeiling(favorite);
  const noted = favorite.personalStatus != null || ceilingEur != null;
  return (
    <p className={`flex flex-wrap items-center gap-x-5 text-sm text-ink-soft ${className}`}>
      {favorite.personalStatus ? (
        <span>
          <span className="font-semibold text-brand-navy">Mon statut :</span>{" "}
          {favoriteDossierStatusLabel(favorite.personalStatus)}
        </span>
      ) : null}
      {ceiling && ceilingEur != null ? <BidCeilingText ceilingEur={ceilingEur} /> : null}
      <SaleDetailLink
        saleId={favorite.saleId}
        returnTo="/favoris"
        className="text-action text-brand-navy"
      >
        {noted ? "Modifier sur la fiche" : "Noter mon statut sur la fiche"}
      </SaleDetailLink>
    </p>
  );
}

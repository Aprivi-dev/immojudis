import { SaleDetailLink } from "@/components/SaleDetailLink";
import { favoriteDossierStatusLabel } from "@/lib/favorite-dossier-shared";
import { formatPrice } from "@/lib/format";
import type { FavoriteSale } from "@/lib/favorites";

/** L'enchère plafond que la personne a enregistrée ; `null` si elle n'en a pas. */
export function savedBidCeiling({ bidCeilingEur }: Pick<FavoriteSale, "bidCeilingEur">) {
  // Jamais « 0 € » : un plafond nul (ancienne saisie) s'affiche comme absent.
  return bidCeilingEur != null && bidCeilingEur > 0 ? bidCeilingEur : null;
}

export function BidCeilingText({ favorite }: { favorite: Pick<FavoriteSale, "bidCeilingEur"> }) {
  const ceiling = savedBidCeiling(favorite);
  return (
    <span>
      <span className="font-semibold text-brand-navy">Mon plafond :</span>{" "}
      <span className="tabular-nums">{ceiling ? formatPrice(ceiling) : "aucun enregistré"}</span>
    </span>
  );
}

/**
 * « Mon dossier » (point 68) sous un favori : le statut et l'enchère plafond que la personne a
 * enregistrés sur la fiche. Une valeur absente s'affiche comme absente. Sans `ceiling`, le plafond est
 * déjà écrit à côté de son dessin.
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
  return (
    <p className={`flex flex-wrap items-center gap-x-5 text-sm text-ink-soft ${className}`}>
      <span>
        <span className="font-semibold text-brand-navy">Mon statut :</span>{" "}
        {favorite.personalStatus ? favoriteDossierStatusLabel(favorite.personalStatus) : "aucun"}
      </span>
      {ceiling ? <BidCeilingText favorite={favorite} /> : null}
      <SaleDetailLink
        saleId={favorite.saleId}
        returnTo="/favoris"
        className="text-action text-brand-navy"
      >
        Modifier sur la fiche
      </SaleDetailLink>
    </p>
  );
}

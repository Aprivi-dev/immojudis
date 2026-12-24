import type { ReactNode } from "react";
import { Badge, Card } from "@/components/ui/primitives";
import { formatDate, formatPrice, propertyTypeLabel } from "@/lib/format";
import type { KeptFavoriteSale } from "@/lib/kept-favorite-sales";

/**
 * Une vente suivie qui n'est plus au catalogue, par son nom et ses données clés. Une valeur absente
 * s'affiche comme absente ; `saleDate` indéfinie : la date n'est pas montrée.
 */
export function FollowedSaleSummary({
  heading,
  sale,
  label,
  children,
}: {
  heading: string;
  sale: Pick<
    KeptFavoriteSale,
    | "city"
    | "department"
    | "propertyType"
    | "tribunalName"
    | "startingPriceEur"
    | "lawyerName"
    | "bidCeilingEur"
  > & { saleDate: string | null | undefined };
  label: string;
  children: ReactNode;
}) {
  const place = [
    sale.city,
    sale.department ? `(${sale.department})` : null,
    sale.propertyType ? `· ${propertyTypeLabel(sale.propertyType)}` : null,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <Card as="article" className="h-full">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h3 className="font-display text-xl text-brand-navy">{heading}</h3>
        <Badge tone="neutral">{label}</Badge>
      </div>
      {place ? <p className="mt-1 text-sm text-ink-soft">{place}</p> : null}
      <dl className="mt-3 grid gap-x-4 gap-y-1 text-sm sm:grid-cols-2">
        {sale.saleDate === undefined ? null : (
          <Fact
            label="Audience"
            value={sale.saleDate ? formatDate(sale.saleDate) : "Date non connue"}
          />
        )}
        <Fact label="Tribunal" value={sale.tribunalName ?? "Non renseigné"} />
        <Fact label="Mise à prix" value={formatPrice(sale.startingPriceEur)} />
        <Fact label="Avocat" value={sale.lawyerName ?? "Non renseigné"} />
        <Fact
          label="Mon plafond"
          value={sale.bidCeilingEur != null ? formatPrice(sale.bidCeilingEur) : "Aucun enregistré"}
        />
      </dl>
      {children}
    </Card>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-1">
      <dt className="font-semibold text-brand-navy">{label} :</dt>
      <dd>{value}</dd>
    </div>
  );
}

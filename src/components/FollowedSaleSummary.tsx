import type { ReactNode } from "react";
import { formatDate, formatPrice, propertyTypeLabel } from "@/lib/format";
import type { KeptFavoriteSale } from "@/lib/kept-favorite-sales";

/**
 * Une vente suivie qui n'est plus au catalogue, par son nom et ses données clés. La date
 * et la mise à prix absentes se disent ; le reste n'apparaît que s'il est connu. `saleDate`
 * indéfinie : la date n'est pas montrée.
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
    <article>
      <h3 className="title-row">{heading}</h3>
      <p className="mt-2 text-ink-soft">
        {place ? <span className="block">{place}</span> : null}
        <span className="font-semibold text-brand-navy">{label}</span>
      </p>
      <dl className="mt-4 grid gap-x-8 gap-y-3 sm:grid-cols-2">
        {sale.saleDate === undefined ? null : (
          <Fact
            label="Audience"
            value={sale.saleDate ? formatDate(sale.saleDate) : "Date non connue"}
          />
        )}
        {sale.tribunalName ? <Fact label="Tribunal" value={sale.tribunalName} /> : null}
        <Fact label="Mise à prix" value={formatPrice(sale.startingPriceEur)} />
        {sale.lawyerName ? <Fact label="Avocat" value={sale.lawyerName} /> : null}
        {sale.bidCeilingEur != null ? (
          <Fact label="Mon plafond" value={formatPrice(sale.bidCeilingEur)} />
        ) : null}
      </dl>
      {children}
    </article>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-sm text-ink-soft">{label}</dt>
      <dd className="font-semibold tabular-nums">{value}</dd>
    </div>
  );
}

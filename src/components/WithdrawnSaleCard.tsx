import { Card } from "@/components/ui/primitives";
import { WITHDRAWN_FROM_CATALOGUE_LABEL } from "@/lib/catalogue-withdrawn-label";
import { formatDate, formatPrice } from "@/lib/format";
import { withdrawnSaleText } from "@/lib/sale-change-display";
import type { WithdrawnSale } from "@/lib/withdrawn-sales";
import { FavoriteButton } from "./FavoriteButton";

/**
 * Un favori que le catalogue ne publie plus : son nom et ce qui s'est passé quand le serveur les donne
 * (`sale`), sinon seulement qu'il n'est plus au catalogue.
 */
export function WithdrawnSaleCard({ saleId, sale }: { saleId: string; sale?: WithdrawnSale }) {
  if (!sale) {
    return (
      <Card className="flex items-center justify-between gap-3 !py-3">
        <span>{WITHDRAWN_FROM_CATALOGUE_LABEL}</span>
        <FavoriteButton saleId={saleId} listed />
      </Card>
    );
  }
  // Sur mobile, le texte prend la largeur : le bouton passe dessous.
  return (
    <Card className="flex flex-col items-start gap-3 !py-3 sm:flex-row sm:items-center sm:justify-between">
      <Explained sale={sale} />
      <FavoriteButton saleId={saleId} listed className="shrink-0" />
    </Card>
  );
}

function Explained({ sale }: { sale: WithdrawnSale }) {
  const { label, detail } = withdrawnSaleText(sale.outcome);
  const date = formatDate(sale.saleDate, null, sale.timeZone);
  // Chaque fait reste entier : la ligne ne se coupe qu'entre les deux.
  const facts = [
    date && `Date annoncée : ${date}`,
    sale.startingPriceEur ? `Mise à prix : ${formatPrice(sale.startingPriceEur)}` : null,
  ].flatMap((fact) => (fact ? [fact.replaceAll(" ", "\u00a0")] : []));
  return (
    <div className="min-w-0">
      <h3 className="font-semibold">{sale.heading}</h3>
      {facts.length ? <p className="mt-1 text-sm text-ink-soft">{facts.join(" · ")}</p> : null}
      <p className="mt-1 text-sm">
        <span className="font-semibold">{label}.</span> {detail}
      </p>
    </div>
  );
}

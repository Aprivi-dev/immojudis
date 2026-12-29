"use client";

import Link from "next/link";
import ArrowLeft from "lucide-react/dist/esm/icons/arrow-left.js";
import frame from "@/components/SalePageFrame.module.css";
import { salesReturnHref, salesReturnLabel } from "@/lib/navigation";
import { saleCityName } from "@/lib/search/city-name";
import type { AuctionSale } from "@/lib/types";

/** Haut de la fiche vente : retour à la liste et fil d'Ariane. */
export function SaleDetailTopbar({
  saleId,
  displaySale,
  returnTo,
  backLabel,
  cityBlocked,
}: {
  saleId: string;
  displaySale: AuctionSale;
  returnTo: string | undefined;
  backLabel: string | undefined;
  cityBlocked: boolean;
}) {
  const city = saleCityName(displaySale.city);
  return (
    <div className={frame.crumbs}>
      <Link href={salesReturnHref(returnTo, saleId)} className={frame.back}>
        <ArrowLeft className="h-4 w-4" aria-hidden />
        {backLabel ?? salesReturnLabel(returnTo)}
      </Link>
      <nav aria-label="Fil d’Ariane" className={frame.breadcrumb}>
        <ol>
          <li>
            <Link href="/">Accueil</Link>
          </li>
          <li>
            <Link href="/sales">Ventes</Link>
          </li>
          {city && !cityBlocked ? <li aria-current="page">{city}</li> : null}
        </ol>
      </nav>
    </div>
  );
}

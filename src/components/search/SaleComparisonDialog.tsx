"use client";

import { useId, useState } from "react";
import ChevronDown from "lucide-react/dist/esm/icons/chevron-down.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SaleComparisonTable } from "./SaleComparisonTable";
import { SavedSaleComparisons } from "./SavedSaleComparisons";
import { formatDate } from "@/lib/format";
import { ACCOUNT_ACCESS_LINE } from "@/lib/sale-unlock-account-texts";
import type { ComparisonViewer } from "@/lib/search/comparison-rows";
import type { SelectedSale } from "@/lib/search/sale-comparison";

export default function SaleComparisonDialog({
  open,
  items,
  returnTo,
  userId,
  viewer,
  unlockOffered,
  onOpenChange,
  onRemove,
  onRestore,
  onRestoreFocus,
}: {
  open: boolean;
  items: SelectedSale[];
  returnTo: string;
  userId: string | null;
  viewer: ComparisonViewer;
  /** Le compte gratuit peut encore débloquer une des ventes comparées. */
  unlockOffered: boolean;
  onOpenChange: (open: boolean) => void;
  onRemove: (saleId: string) => void;
  onRestore: (items: SelectedSale[]) => void;
  onRestoreFocus: () => void;
}) {
  // Le pied (comparaisons enregistrées, mentions) prendrait la place du tableau : il est replié par
  // défaut et se déplie à la demande.
  const [footerToggled, setFooterToggled] = useState(false);
  // Sans bien à comparer, les comparaisons enregistrées sont la seule chose à voir : dépliées.
  const footerOpen = footerToggled || items.length === 0;
  const footerId = useId();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        // Écran très bas (zoom à 200 %) : la fenêtre entière défile, sinon il ne resterait rien au tableau.
        className="grid max-h-[90svh] w-[calc(100%-1.5rem)] max-w-5xl grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden p-0 text-brand-navy [@media(max-height:30rem)]:block [@media(max-height:30rem)]:overflow-y-auto [&>button]:right-0.5 [&>button]:top-0.5 [&>button]:grid [&>button]:size-11 [&>button]:place-items-center"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onRestoreFocus();
        }}
      >
        <DialogHeader className="space-y-0 px-4 pb-3 pr-14 pt-4 text-left sm:px-6">
          <DialogTitle className="title-row text-[clamp(26px,2.4vw,34px)]">
            Comparer les biens
          </DialogTitle>
          <DialogDescription className="sr-only sm:not-sr-only sm:pt-1 sm:text-base sm:text-ink-soft">
            Les faits publiés, côte à côte. À vous de les peser.
          </DialogDescription>
          {unlockOffered ? <p className="text-sm text-ink-soft">{ACCOUNT_ACCESS_LINE}</p> : null}
          {items.length < 2 ? (
            <p className="text-sm text-ink-soft">
              Ajoutez un autre bien depuis la liste pour le comparer.
            </p>
          ) : null}
        </DialogHeader>
        {items.length ? (
          <SaleComparisonTable
            items={items}
            returnTo={returnTo}
            viewer={viewer}
            onRemove={onRemove}
          />
        ) : (
          <div className="grid min-h-24 place-items-center px-4 py-6 text-center">
            Restaurez une comparaison ci-dessous ou ajoutez des biens depuis le catalogue.
          </div>
        )}
        <div className="border-t border-rule bg-sand text-sm leading-relaxed text-ink-soft">
          <button
            type="button"
            aria-expanded={footerOpen}
            aria-controls={footerId}
            onClick={() => setFooterToggled((value) => !value)}
            className="flex min-h-11 w-full items-center justify-between gap-2 px-4 text-left text-sm font-semibold text-brand-navy sm:px-6"
          >
            Enregistrer, partager et mentions
            <ChevronDown
              aria-hidden="true"
              className={`h-4 w-4 transition-transform ${footerOpen ? "rotate-180" : ""}`}
            />
          </button>
          <div
            id={footerId}
            className={`max-h-[25svh] space-y-3 overflow-y-auto px-4 py-3 sm:max-h-[42svh] sm:px-6 ${
              footerOpen ? "block" : "hidden"
            }`}
          >
            <SavedSaleComparisons
              items={items}
              returnTo={returnTo}
              userId={userId}
              onRestore={onRestore}
            />
            <p>
              Les surfaces de nature différente ne sont pas directement comparables. Vérifiez les
              pièces officielles.
            </p>
            <p>
              Sans sauvegarde, la sélection s’efface en quittant ou en rechargeant le catalogue, ou
              en changeant de compte.
            </p>
            <p>{recordedFactsText(items)}</p>
            <p>
              Lus à l’ouverture : repère du marché, pépites et documents publiés, ainsi que visites
              et enchère plafond avec un compte.
            </p>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Ce qui ne se relit pas à l'ouverture, et de quand cela date. */
function recordedFactsText(items: readonly SelectedSale[]): string {
  const facts = "Mise à prix, date de vente, occupation et caractéristiques";
  const restored = items.filter((sale) => sale.savedAt !== undefined);
  if (!restored.length) {
    return `${facts}, ainsi que points à vérifier : relevés à la sélection, sans mise à jour ensuite.`;
  }
  const savedAt = restored[0].savedAt;
  const day = savedAt ? ` du ${formatDate(savedAt)}` : "";
  return restored.length === items.length
    ? `${facts} : relevées à l’enregistrement${day}, sans mise à jour ensuite.`
    : `${facts} : relevées à l’enregistrement${day} pour les biens restaurés, à la sélection pour les autres, sans mise à jour ensuite.`;
}

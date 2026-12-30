import Link from "next/link";
import { useEffect, type ReactNode } from "react";
import type { AiReviewProjectionReadModel, AiReviewRequestStatus } from "@/lib/ai-review-guard";
import { saleDetailPath } from "@/lib/navigation";
import { saleDueDate } from "@/lib/sale-window";
import { saleDisplayTime } from "@/lib/seo";
import {
  useFollowedSales,
  type FollowedSaleDossier,
  type FollowedSales,
} from "./use-followed-sales";
import type { DescribedSaleChange } from "@/lib/sale-change-display";

/** Ce que les cartes et le tableau de /sales montrent des ventes suivies. */
export type FollowedCardData = {
  dossierBySaleId: ReadonlyMap<string, FollowedSaleDossier>;
  lastChangeBySaleId: ReadonlyMap<string, DescribedSaleChange>;
};

/**
 * Le suivi de l'abonné, chargé à part (import dynamique, offre Analyse seulement) : les lectures
 * (`useFollowedSales`) et leur code ne pèsent rien dans le JavaScript initial de /sales. Il rend le
 * bandeau « Votre suivi » et transmet à la page ce que les cartes montrent (`onCardData`).
 */
export function FollowedSalesPanel({
  userId,
  today,
  aiReviewBySaleId,
  aiReviewStatus,
  onCardData,
}: {
  userId: string;
  today: string;
  aiReviewBySaleId?: Readonly<Record<string, readonly AiReviewProjectionReadModel[]>>;
  aiReviewStatus: AiReviewRequestStatus;
  onCardData: (data: FollowedCardData) => void;
}) {
  const followed = useFollowedSales({
    userId,
    enabled: true,
    today,
    aiReviewBySaleId,
    aiReviewStatus,
  });
  const { dossierBySaleId, lastChangeBySaleId } = followed;
  useEffect(() => {
    onCardData({ dossierBySaleId, lastChangeBySaleId });
  }, [dossierBySaleId, lastChangeBySaleId, onCardData]);
  return <FollowedSalesSummary followed={followed} />;
}

/** Section « Changements récents » de « Mes favoris » (`FavoriteSaleChanges`). */
const FAVORITE_CHANGES_HREF = "/favoris#favorite-changes-title";

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return count > 1 ? pluralForm : singular;
}

type Case = {
  key: string;
  href: string;
  value: string;
  /** Libellé complet (écran large). */
  label: string;
  /** Libellé court de la rangée défilante du mobile. */
  shortLabel: string;
  urgent?: boolean;
};

/**
 * « Votre suivi » sous le titre de /sales, pour un abonné de l'offre Analyse : un lien par donnée
 * déjà connue du compte, vers l'endroit où la voir en entier.
 *
 * - favoris (« Mes favoris ») ;
 * - favoris qui ont lieu ou se clôturent aujourd'hui, seulement s'il y en a (une seule : lien vers sa fiche) ;
 * - changements récents des favoris (30 jours, « Changements récents » de « Mes favoris ») ;
 * - nouvelles ventes des alertes : notifications non lues de la cloche (« Mes alertes »).
 *
 * Une case à zéro, ou dont la donnée n'est pas lue (chargement, panne), n'est pas affichée : jamais de
 * chiffre de remplacement ; sans aucune case, rien. Une rangée d'une ligne, qui défile sur mobile.
 */
export function FollowedSalesSummary({ followed }: { followed: FollowedSales }) {
  const cases: Case[] = [];
  const { favorites, todaySales, changes, alertNews } = followed;

  if (favorites?.length) {
    cases.push({
      key: "followed",
      href: "/favoris",
      value: favorites.length.toLocaleString("fr-FR"),
      label: plural(favorites.length, "favori", "favoris"),
      shortLabel: plural(favorites.length, "favori", "favoris"),
    });
  }

  if (todaySales.length > 0) {
    const closings = todaySales.every(({ sale }) => saleDueDate(sale).closing);
    const only = todaySales.length === 1 ? todaySales[0] : null;
    const due = only && saleDueDate(only.sale);
    const time = due && saleDisplayTime(due.date, due.timeZone);
    const place = only?.sale.city?.trim() || null;
    const detail = [place, time].filter(Boolean).join(", ");
    cases.push({
      key: "today",
      href: only ? saleDetailPath(only.saleId) : "/favoris",
      value: todaySales.length.toLocaleString("fr-FR"),
      label: `${closings ? plural(todaySales.length, "clôture") : plural(todaySales.length, "favori", "favoris")} aujourd’hui${detail ? `, ${detail}` : ""}`,
      shortLabel: `${closings ? `${plural(todaySales.length, "clôture")} ` : ""}aujourd’hui${time ? `, ${time}` : ""}`,
      urgent: true,
    });
  }

  if (changes?.length) {
    cases.push({
      key: "changes",
      href: FAVORITE_CHANGES_HREF,
      value: changes.length.toLocaleString("fr-FR"),
      label: `${plural(changes.length, "changement récent", "changements récents")} sur vos favoris`,
      shortLabel: plural(changes.length, "changement", "changements"),
    });
  }

  if (alertNews && alertNews.saleCount > 0) {
    const value = `${alertNews.saleCount.toLocaleString("fr-FR")}${alertNews.capped ? "+" : ""}`;
    const many = alertNews.capped || alertNews.saleCount > 1;
    const sales = many ? "nouvelles ventes" : "nouvelle vente";
    const alerts =
      alertNews.alertCount > 1
        ? `dans vos ${alertNews.alertCount.toLocaleString("fr-FR")} alertes`
        : alertNews.alertCount === 1
          ? "dans votre alerte"
          : "dans vos alertes";
    cases.push({
      key: "alerts",
      href: "/alertes",
      value,
      label: `${sales} ${alerts}`,
      shortLabel: sales,
    });
  }

  if (cases.length === 0) return null;

  return (
    <nav
      aria-label="Votre suivi"
      data-testid="followed-sales-summary"
      className="-mx-(--page-gutter) flex gap-x-7 overflow-x-auto px-(--page-gutter) [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0"
    >
      {cases.map((item) => (
        <SummaryCase key={item.key} item={item} />
      ))}
    </nav>
  );
}

function SummaryCase({ item }: { item: Case }): ReactNode {
  return (
    <Link
      href={item.href}
      prefetch={false}
      className="inline-block shrink-0 py-3 text-sm text-brand-navy underline decoration-1 underline-offset-4 transition-colors hover:text-gold-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold-soft"
    >
      <span className={`font-semibold tabular-nums ${item.urgent ? "text-danger" : ""}`}>
        {item.value}
      </span>{" "}
      <span className={item.urgent ? "font-semibold text-danger" : "text-ink-soft"}>
        <span className="sm:hidden">{item.shortLabel}</span>
        <span className="hidden sm:inline">{item.label}</span>
      </span>
    </Link>
  );
}

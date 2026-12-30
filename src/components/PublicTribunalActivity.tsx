import Link from "next/link";
import Search from "lucide-react/dist/esm/icons/search.js";
import { TribunalFinder, type TribunalFinderRow } from "@/app/tribunaux/tribunal-finder";
import { PointStrip } from "@/components/PointStrip";
import { departmentFromCode } from "@/lib/department-pages";
import { formatDayMonth, formatPrice } from "@/lib/format";
import { pathWithSearch } from "@/lib/navigation";
import type { PointGrid } from "@/lib/point-grid";
import {
  publicTribunalTotals,
  tribunalPriceFigure,
  tribunalSampleLabel,
  type PublicTribunalActivity,
  type TribunalPriceFigure,
} from "@/lib/public-tribunal-activity";
import { tribunalPages } from "@/lib/tribunal-pages";

/** Busiest courts shown upfront; the others stay one click away. */
const FIRST_ROWS = 15;

/** Comment lire la colonne « Mise à prix » (seuils de `tribunalPriceFigure`). */
const PRICE_RULE =
  "La mise à prix n’est publiée qu’avec assez de ventes chiffrées : « — » sous 5, la fourchette observée (minimum et maximum) de 5 à 9, la médiane à partir de 10. Maisons, appartements et autres biens y sont réunis : l’écart entre deux tribunaux peut venir du type des biens mis en vente.";

/** Une vente à venir, un point : quatre rangées. */
const COUNT_GRID: PointGrid = { rows: 4, size: 5, gap: 2 };

function formatCount(value: number): string {
  return new Intl.NumberFormat("fr-FR").format(value);
}

function mix(item: PublicTribunalActivity): string {
  return [
    item.houseCount ? `${item.houseCount} maison${item.houseCount > 1 ? "s" : ""}` : null,
    item.apartmentCount
      ? `${item.apartmentCount} appartement${item.apartmentCount > 1 ? "s" : ""}`
      : null,
    item.otherCount ? `${item.otherCount} autre${item.otherCount > 1 ? "s" : ""}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** La mise à prix d'un tribunal : « — » sous 5 ventes chiffrées, fourchette de 5 à 9, médiane dès 10. */
function PriceCell({ figure }: { figure: TribunalPriceFigure }) {
  if (figure.kind === "median") return <>{formatPrice(figure.median)}</>;
  if (figure.kind === "range") {
    return (
      <>
        {formatPrice(figure.min)} – {formatPrice(figure.max)}
        <span className="block text-sm font-normal text-ink-soft">fourchette observée</span>
      </>
    );
  }
  return (
    <>
      <span aria-label="Non publiée">—</span>
      <span className="block text-sm font-normal text-ink-soft sm:hidden">
        {tribunalSampleLabel(figure.sampleSize)}
      </span>
    </>
  );
}

/**
 * Les lignes du tableau, rendues ici (serveur) : le filtre « Trouver un tribunal » ne fait que les
 * choisir. `search` réunit le nom, la ville, le numéro et le nom du département.
 */
function finderRows(
  items: PublicTribunalActivity[],
  /** Adresse de la page de chaque tribunal (`/tribunaux/[slug]`), par code. */
  pagePaths: ReadonlyMap<string, string>,
): TribunalFinderRow[] {
  return items.map((item) => ({
    code: item.code,
    search: [
      item.name,
      item.searchName,
      item.city,
      item.department,
      departmentFromCode(item.department)?.name,
    ]
      .filter(Boolean)
      .join(" "),
    row: <Row item={item} pagePaths={pagePaths} />,
  }));
}

function Row({
  item,
  pagePaths,
}: {
  item: PublicTribunalActivity;
  pagePaths: ReadonlyMap<string, string>;
}) {
  const figure = tribunalPriceFigure(item);
  return (
    <tr className="border-t border-rule">
      <th scope="row" className="py-4 pr-2 sm:pr-4 text-left font-normal">
        <Link
          href={pagePaths.get(item.code) ?? pathWithSearch("/sales", { tribunal: item.searchName })}
          className="title-row underline-offset-4 hover:underline"
        >
          {item.name}
        </Link>
        {item.department ? <span className="ml-1.5 text-ink-soft">({item.department})</span> : null}
        <span className="block text-sm font-normal text-ink-soft sm:hidden">
          Audience le {formatDayMonth(item.nextSaleDate)} · {mix(item)}
        </span>
      </th>
      {/* Un seul lien par ligne : le nom, vers la page du tribunal (qui renvoie à la recherche). */}
      <td className="py-4 pr-2 text-right text-lg font-semibold tabular-nums sm:pr-4">
        <span className="flex items-center justify-end gap-4">
          <PointStrip
            segments={[{ points: item.upcomingCount }]}
            grid={COUNT_GRID}
            className="hidden text-gold lg:block"
          />
          {formatCount(item.upcomingCount)}
        </span>
      </td>
      <td className="hidden whitespace-nowrap py-4 pr-4 text-right sm:table-cell">
        {formatDayMonth(item.nextSaleDate)}
      </td>
      <td className="hidden py-4 pr-4 text-right tabular-nums sm:table-cell">
        {formatCount(figure.sampleSize)}
      </td>
      <td className="py-4 text-right font-semibold tabular-nums sm:pr-8 sm:whitespace-nowrap">
        <PriceCell figure={figure} />
      </td>
      <td className="hidden py-4 text-ink-soft sm:table-cell">{mix(item)}</td>
    </tr>
  );
}

/** En-tête des colonnes, commun aux tableaux du filtre. */
function Head() {
  return (
    <thead>
      <tr className="text-sm text-ink-soft">
        <th scope="col" className="pb-3 pr-4 text-left font-normal">
          Tribunal judiciaire
        </th>
        <th scope="col" className="pb-3 pr-2 text-right font-normal sm:pr-4">
          Ventes à venir
        </th>
        <th scope="col" className="hidden pb-3 pr-4 text-right font-normal sm:table-cell">
          Prochaine audience
        </th>
        <th scope="col" className="hidden pb-3 pr-4 text-right font-normal sm:table-cell">
          Ventes chiffrées (n)
        </th>
        <th scope="col" className="pb-3 text-right font-normal sm:pr-8">
          Mise à prix
        </th>
        <th scope="col" className="hidden pb-3 text-left font-normal sm:table-cell">
          Biens
        </th>
      </tr>
    </thead>
  );
}

/**
 * Free, public figures of the courts: what the catalogue lists today. The
 * adjudication results (who won, at what price) remain in the Analyse barometer.
 */
export function PublicTribunalActivitySection({
  items,
  adjudicationStatisticsEnabled = false,
  ambiguousCodes,
}: {
  items: PublicTribunalActivity[];
  /** Tribunaux sans adresse lisible (homonymes du référentiel complet) : `loadAmbiguousTribunalCodes`. */
  ambiguousCodes?: ReadonlySet<string>;
  /** Only mentions the Analyse adjudication results once they are open. */
  adjudicationStatisticsEnabled?: boolean;
}) {
  if (!items.length) return null;
  const totals = publicTribunalTotals(items);
  const heading = `${formatCount(totals.upcoming)} ${
    totals.upcoming > 1 ? "ventes judiciaires" : "vente judiciaire"
  } à venir dans ${formatCount(totals.tribunals)} ${totals.tribunals > 1 ? "tribunaux" : "tribunal"}`;
  const pagePaths = new Map(
    tribunalPages(items, ambiguousCodes).map((page) => [page.activity.code, page.path]),
  );
  return (
    <section
      aria-labelledby="public-tribunal-activity-title"
      className="border-t border-rule px-(--page-gutter) py-14 lg:py-20"
    >
      <div className="grid gap-x-20 gap-y-6 lg:grid-cols-[1fr_1.25fr]">
        <div>
          <h2 id="public-tribunal-activity-title" className="title-section">
            {heading}
          </h2>
          <p className="mt-4 text-sm text-ink-soft">Accès libre · mis à jour chaque heure</p>
        </div>
        <div className="grid max-w-[46rem] gap-4 text-ink-soft">
          <p>
            Le volume d’audiences, la prochaine date et la mise à prix des biens annoncés, tribunal
            par tribunal.
            {adjudicationStatisticsEnabled
              ? " Les prix d’adjudication et les résultats des ventes passées sont réservés à l’offre Analyse."
              : null}{" "}
            Les audiences des prochains jours sont réunies sur{" "}
            <Link href="/audiences-a-venir" className="font-semibold text-gold-text underline">
              la page des audiences à venir
            </Link>
            .
          </p>
          {/* La règle de lecture : en clair sur ordinateur, dans un dépliant sur mobile (n° 44). */}
          <p className="hidden sm:block">{PRICE_RULE}</p>
          <details className="border-b border-rule sm:hidden">
            <summary className="ruled-link text-foreground">Comment lire la mise à prix</summary>
            <p className="pb-4">{PRICE_RULE}</p>
          </details>
        </div>
      </div>
      <TribunalFinder
        rows={finderRows(items, pagePaths)}
        firstCount={FIRST_ROWS}
        head={<Head />}
        searchIcon={
          <Search
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-0 size-5 -translate-y-1/2 text-ink-soft"
          />
        }
      />
    </section>
  );
}

import Link from "next/link";
import ChevronRight from "lucide-react/dist/esm/icons/chevron-right.js";
import Search from "lucide-react/dist/esm/icons/search.js";
import { TribunalFinder, type TribunalFinderRow } from "@/app/tribunaux/tribunal-finder";
import { departmentFromCode } from "@/lib/department-pages";
import { formatDayMonth, formatPrice } from "@/lib/format";
import { pathWithSearch } from "@/lib/navigation";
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
  "Mise à prix : médiane à partir de 10 ventes, fourchette de 5 à 9, « — » en dessous. Tous types de biens confondus.";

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
    .join(", ");
}

/** La mise à prix d'un tribunal : « — » sous 5 ventes chiffrées, fourchette de 5 à 9, médiane dès 10. */
function PriceCell({ figure }: { figure: TribunalPriceFigure }) {
  const sample = tribunalSampleLabel(figure.sampleSize);
  if (figure.kind === "median") {
    return (
      <>
        {formatPrice(figure.median)}
        <span className="block text-sm font-normal text-ink-soft">sur {sample}</span>
      </>
    );
  }
  if (figure.kind === "range") {
    return (
      <>
        {formatPrice(figure.min)} – {formatPrice(figure.max)}
        <span className="block text-sm font-normal text-ink-soft">fourchette sur {sample}</span>
      </>
    );
  }
  return (
    <>
      <span aria-hidden>—</span>
      <span className="sr-only">Non publiée</span>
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
          className="group flex items-center gap-1.5"
        >
          <span className="title-row underline-offset-4 group-hover:underline">{item.name}</span>{" "}
          {item.department ? <span className="text-ink-soft">({item.department})</span> : null}
          <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-soft" />
        </Link>
        <span className="block text-sm font-normal text-ink-soft sm:hidden">
          Audience le {formatDayMonth(item.nextSaleDate)}, {mix(item)}
        </span>
      </th>
      {/* Un seul lien par ligne : le nom, vers la page du tribunal (qui renvoie à la recherche). */}
      <td className="py-4 pr-2 text-right text-lg font-semibold tabular-nums sm:pr-4">
        {formatCount(item.upcomingCount)}
      </td>
      <td className="hidden whitespace-nowrap py-4 pr-4 text-right sm:table-cell">
        {formatDayMonth(item.nextSaleDate)}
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
      className="border-t border-rule px-(--page-gutter) py-10 lg:py-14"
    >
      <h2 id="public-tribunal-activity-title" className="title-section">
        {heading}
      </h2>
      <div className="mt-4 grid max-w-[46rem] gap-2 text-ink-soft">
        <p>{PRICE_RULE}</p>
        {adjudicationStatisticsEnabled ? (
          <p>
            Les prix d’adjudication et les résultats des ventes passées sont réservés à l’offre
            Analyse.
          </p>
        ) : null}
        <p>
          <Link href="/audiences-a-venir" className="font-semibold text-gold-text underline">
            Audiences des 30 prochains jours
          </Link>
        </p>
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

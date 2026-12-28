import {
  formatDate,
  formatDueDate,
  formatPrice,
  formatPricePerM2,
  formatStartingPrice,
  occupancyLabel,
  summaryDueDate,
} from "@/lib/format";
import { pricePerM2 } from "@/lib/geo";
import { PARTIAL_RIGHTS_BAND, type PublicMarketGapBand } from "@/lib/market-gap-band";
import { postponedDue } from "@/lib/postponed-sale";
import type { ComparedSaleDetails } from "@/lib/search/comparison-facts";
import type { PointToVerify } from "@/lib/search/points-to-verify";
import {
  comparedSaleSurface,
  comparedSurfaceKind,
  type SelectedSale,
  type WithheldField,
} from "@/lib/search/sale-comparison";

/** Qui regarde le tableau : ce que chacun peut y lire en dépend. */
export type ComparisonViewer =
  | { kind: "visitor" }
  /** Lien de comparaison partagé : la personne qui l'ouvre n'est pas connue. */
  | { kind: "shared" }
  | {
      kind: "account";
      /** Lit les visites avec les droits du compte ; `null` tant que ses droits ne sont pas connus. */
      readVisits: ((saleId: string) => Promise<string[] | null>) | null;
      /** Lit l'enchère plafond déjà enregistrée. */
      readCeiling: (saleId: string) => Promise<number | null>;
    };

/** Une lecture : en attente tant que `data` manque, en panne si `isError` (forme de React Query). */
export type FactRead<T> = { data: T | undefined; isError: boolean };

/** Les faits lus à l'ouverture, une entrée par vente dans l'ordre des colonnes. */
export type ComparisonFacts = {
  details: FactRead<ComparedSaleDetails | null>[];
  bands: FactRead<string | null>[];
  /** Lues pour un compte seulement. */
  visits: FactRead<string[] | null>[];
  /** Enchères plafonds déjà enregistrées par le compte, lues pour lui seul. */
  ceilings: FactRead<number | null>[];
  pepiteIds: FactRead<ReadonlySet<string>>;
};

export type ComparisonCell = {
  text: string;
  /** Seconde ligne, propre à la vente. */
  detail?: string;
  /** Renvoi à une autre colonne (« Même jour que le bien 2 ») : ne compte pas comme une différence. */
  crossReference?: string;
  /** L'écran ne connaît pas la valeur (masquée, retenue, non lue) : la ligne ne se dit jamais identique. */
  unknown?: boolean;
};
type ComparisonRow = { label: string; cells: ComparisonCell[] };
export type ComparisonGroup = { title: string; folded?: boolean; rows: ComparisonRow[] };

const TO_CONFIRM: ComparisonCell = { text: "À confirmer", unknown: true };
const UNAVAILABLE: ComparisonCell = { text: "Non disponible", unknown: true };
const SEE_LISTING: ComparisonCell = { text: "Voir la fiche", unknown: true };
const WITH_ACCOUNT: ComparisonCell = { text: "Avec un compte gratuit", unknown: true };
const VISITS_WITH_ACCOUNT: ComparisonCell = {
  text: "Annoncée : dates avec un compte gratuit",
  unknown: true,
};

const VENUE_LABELS = {
  tribunal: "Au tribunal",
  notary: "Chez le notaire",
  state: "Domaniale",
  online: "À préciser (en ligne)",
  unknown: "À préciser",
};

const BAND_LABELS: Record<PublicMarketGapBand, string> = {
  under: "Sous la fourchette des ventes comparables",
  near: "Dans la fourchette des ventes comparables",
  above: "Au-dessus de la fourchette des ventes comparables",
  occupied: "Non situé : bien occupé",
  occupancy_unknown: "Non situé : occupation non précisée",
  partial_rights: "Non situé : nue-propriété, usufruit ou quote-part",
  insufficient_surface: "Non situé : surface inconnue",
  insufficient_type: "Non situé : type de bien non pris en charge",
  insufficient: "Non situé : pas assez de ventes comparables",
};

const POINT_LABELS: Record<PointToVerify["key"], string> = {
  surface: "surface",
  occupancy: "occupation",
  date: "date",
  procedure: "type de vente",
};

/** Les lignes du comparateur, groupées, dans l'ordre d'affichage. */
export function comparisonGroups(
  sales: readonly SelectedSale[],
  facts: ComparisonFacts,
  viewer: ComparisonViewer,
): ComparisonGroup[] {
  const row = (
    label: string,
    cell: (sale: SelectedSale, index: number) => string | ComparisonCell,
  ): ComparisonRow => ({
    label,
    cells: sales.map((sale, index) => {
      const value = cell(sale, index);
      return typeof value === "string" ? { text: value } : value;
    }),
  });
  /** Une valeur déduite d'un champ retenu l'est aussi. */
  const reviewed =
    (
      fields: WithheldField[],
      cell: (sale: SelectedSale, index: number) => string | ComparisonCell,
    ) =>
    (sale: SelectedSale, index: number) =>
      isWithheld(sale, fields) ? TO_CONFIRM : cell(sale, index);

  return [
    {
      title: "Prix",
      rows: [
        row(
          "Mise à prix",
          reviewed(["price"], (sale) => formatStartingPrice(sale.startingPriceEur)),
        ),
        row(
          "Mise à prix / m²",
          reviewed(["price", "surface"], (sale, index) => perM2Cell(sale, facts.bands[index])),
        ),
        ...(viewer.kind === "account"
          ? [
              row("Mon enchère plafond", (sale, index) =>
                readCell(facts.ceilings[index], (ceiling) => ceilingCell(sale, ceiling)),
              ),
            ]
          : []),
        row(
          "Repère du marché",
          reviewed(["price", "surface", "type", "occupancy"], (_, index) =>
            readCell(facts.bands[index], (band) => bandCell(band, viewer)),
          ),
        ),
        ...(showsPepites(sales, facts.pepiteIds)
          ? [
              row("Pépite", (sale) =>
                readCell(facts.pepiteIds, (ids) =>
                  ids.has(sale.id.toLowerCase()) ? "Pépite" : "Pas de repère",
                ),
              ),
            ]
          : []),
      ],
    },
    {
      title: "Calendrier",
      rows: [
        row(
          "Date de vente",
          reviewed(["date"], (_, index) => dateCell(sales, index)),
        ),
        row(
          "Visite",
          reviewed(["date"], (_, index) =>
            viewer.kind === "account"
              ? readCell(facts.visits[index], (visits) =>
                  visits ? visits.join("\n") || "Non communiquée" : UNAVAILABLE,
                )
              : readCell(facts.details[index], (details) => {
                  if (!details) return UNAVAILABLE;
                  // Sans date structurée, une visite peut encore être annoncée dans le texte de l'annonce.
                  return details.hasVisitDates ? VISITS_WITH_ACCOUNT : SEE_LISTING;
                }),
          ),
        ),
      ],
    },
    {
      title: "À vérifier",
      rows: [
        row(
          "Occupation",
          reviewed(["occupancy"], (sale) => {
            if (viewer.kind === "visitor") return WITH_ACCOUNT;
            return sale.occupancy ? occupancyLabel(sale.occupancy) : "Non renseignée";
          }),
        ),
        row("Points à vérifier", (sale) => pointsCell(sale, viewer)),
        row("Documents publiés", (_, index) =>
          readCell(facts.details[index], (details) => {
            if (!details) return UNAVAILABLE;
            const { documentCount: count } = details;
            return count ? `${count} document${count > 1 ? "s" : ""}` : "Aucun";
          }),
        ),
      ],
    },
    {
      title: "Caractéristiques",
      folded: true,
      rows: [
        row("Type de vente", (sale) => VENUE_LABELS[sale.venueType]),
        row(
          "Département",
          reviewed(["city"], (sale) => sale.department || "Non renseigné"),
        ),
        row("Surface", reviewed(["surface"], surfaceText)),
        row(
          "Pièces",
          reviewed(["rooms"], (sale) => countText(sale.rooms)),
        ),
        row(
          "Chambres",
          reviewed(["rooms"], (sale) => countText(sale.bedrooms)),
        ),
        row("Salles de bains", (sale) => countText(sale.bathrooms)),
      ],
    },
  ];
}

/** « Seulement les différences » : sans les lignes identiques, ni les groupes qu'elles vident. */
export function onlyDifferences(groups: readonly ComparisonGroup[]): {
  groups: ComparisonGroup[];
  hiddenRows: number;
} {
  let hiddenRows = 0;
  const kept = groups.map((group) => {
    const rows = group.rows.filter((row) => !isIdentical(row));
    hiddenRows += group.rows.length - rows.length;
    return { ...group, rows };
  });
  return { groups: kept.filter((group) => group.rows.length > 0), hiddenRows };
}

function isIdentical({ cells }: ComparisonRow): boolean {
  const [first] = cells;
  return cells.every(
    (cell) => !cell.unknown && cell.text === first.text && cell.detail === first.detail,
  );
}

function isWithheld(sale: SelectedSale, fields: WithheldField[]): boolean {
  return fields.some((field) => sale.withheld?.includes(field));
}

function readCell<T>(
  read: FactRead<T>,
  cell: (value: T) => string | ComparisonCell,
): string | ComparisonCell {
  if (read.data !== undefined) return cell(read.data);
  return read.isError ? UNAVAILABLE : { text: "Chargement…", unknown: true };
}

/** La ligne « Pépite » n'existe que si une vente est concernée, ou si l'on n'a pas pu le savoir. */
function showsPepites(
  sales: readonly SelectedSale[],
  { data: ids, isError }: ComparisonFacts["pepiteIds"],
): boolean {
  return ids ? sales.some((sale) => ids.has(sale.id.toLowerCase())) : isError;
}

/**
 * Une vente lue par la recherche dit elle-même si elle porte sur un droit partiel. Sans `partialRights` (résumé public,
 * comparaison enregistrée avant ce champ), seul le repère du marché le dit : pas de prix au m² avant de l'avoir lu.
 */
function perM2Cell(sale: SelectedSale, band: FactRead<string | null>): string | ComparisonCell {
  const { value, kind } = comparedSaleSurface(sale);
  if (value == null) return "Surface non renseignée";
  const perM2 = pricePerM2(sale.startingPriceEur, value, kind);
  if (perM2 == null || sale.partialRights || band.data === PARTIAL_RIGHTS_BAND) {
    return "Non calculable";
  }
  const text = formatPricePerM2(perM2);
  return sale.partialRights === false ? text : readCell(band, () => text);
}

function bandCell(band: string | null, viewer: ComparisonViewer): string | ComparisonCell {
  // La ligne « Occupation » d'un visiteur dit « Avec un compte gratuit » : le motif ne la dévoile pas.
  if (viewer.kind === "visitor" && band === "occupied") {
    return { text: "Non situé : voir la fiche", unknown: true };
  }
  return band && Object.hasOwn(BAND_LABELS, band)
    ? BAND_LABELS[band as PublicMarketGapBand]
    : "Non situé";
}

/** « Aucun signalé » seulement si tout a été évalué et si le tableau ne montre lui-même aucun manque. */
function pointsCell(sale: SelectedSale, viewer: ComparisonViewer): string | ComparisonCell {
  // L'occupation n'est pas évaluée pour un visiteur : sa liste peut être incomplète.
  const partial = viewer.kind === "visitor";
  const points = sale.pointsToVerify;
  if (points?.length) {
    const text = `${points.length} : ${points.map((key) => POINT_LABELS[key]).join(", ")}`;
    return { text, unknown: partial };
  }
  const missing =
    sale.surfaceM2 == null || !sale.occupancy || sale.postponed || !summaryDueDate(sale).date;
  return !points || partial || missing ? SEE_LISTING : "Aucun signalé";
}

function ceilingCell(sale: SelectedSale, ceiling: number | null): ComparisonCell {
  if (ceiling == null) return { text: "Non enregistrée" };
  // Mise à prix d'une sauvegarde : elle a pu changer depuis, aucun écart avec un plafond lu aujourd'hui.
  if (sale.savedAt !== undefined) return { text: formatPrice(ceiling) };
  // Une mise à prix retenue par la relecture est vide ici : aucun écart ne la laisse deviner.
  return { text: formatPrice(ceiling), detail: ceilingGapText(ceiling, sale.startingPriceEur) };
}

function ceilingGapText(ceiling: number, startingPrice: number | null): string | undefined {
  if (!startingPrice) return undefined;
  if (ceiling === startingPrice) return "Égale à la mise à prix";
  const gap = formatPrice(Math.abs(ceiling - startingPrice));
  return `${gap} ${ceiling > startingPrice ? "au-dessus de" : "sous"} la mise à prix`;
}

function dateCell(sales: readonly SelectedSale[], index: number): ComparisonCell {
  const sale = sales[index];
  if (sale.postponed) {
    const due = postponedDue(sale);
    if (!due) return { text: "Reportée : nouvelle date à confirmer" };
    return { text: due.closing ? `Reportée : clôture le ${due.day}` : `Reportée au ${due.day}` };
  }
  const day = saleDay(sale);
  const sameDay = sales.flatMap((other, position) =>
    position !== index && day != null && saleDay(other) === day ? [position + 1] : [],
  );
  return {
    text: formatDueDate(summaryDueDate(sale)),
    ...(sameDay.length
      ? {
          crossReference: `Même jour que ${sameDay.length > 1 ? "les biens" : "le bien"} ${sameDay.join(" et ")}`,
        }
      : {}),
  };
}

/** Jour de la vente sur son lieu ; `null` pour une clôture, une vente reportée ou sans date. */
function saleDay(sale: SelectedSale): string | null {
  const due = summaryDueDate(sale);
  return sale.postponed || due.closing ? null : formatDate(due.date, null, due.timeZone);
}

function surfaceText(sale: SelectedSale): string {
  if (sale.surfaceM2 == null) return "Non renseignée";
  const surface = sale.surfaceM2.toLocaleString("fr-FR", { maximumFractionDigits: 2 });
  return `${surface} m² (${comparedSurfaceKind(sale)})`;
}

function countText(value: number | null): string {
  return value == null ? "Non renseigné" : value.toLocaleString("fr-FR");
}

import type { Metadata } from "next";
import { Fragment, type ReactNode } from "react";
import Link from "next/link";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { DepartmentAlertProposal } from "@/components/DepartmentAlertProposalLazy";
import { MethodSection as Section } from "@/components/MethodSection";
import { Card, PageShell } from "@/components/ui/primitives";
import { formatNumber, formatPercent } from "@/lib/format";
import { jsonLdString } from "@/lib/json-ld";
import {
  OBSERVATORY_DATA_PATH,
  OBSERVATORY_EDITION,
  OBSERVATORY_PATH,
  OBSERVATORY_PDF_PATH,
  OBSERVATORY_PRICE_GAP,
  OBSERVATORY_TITLE,
  observatoryDatasetStructuredData,
} from "@/lib/observatory";
import { departmentTrends } from "@/lib/observatory-department-trends";
import { pageMetadata } from "@/lib/page-metadata";
import { siteOrigin } from "@/lib/site-url";

export const metadata: Metadata = pageMetadata({
  path: OBSERVATORY_PATH,
  title: OBSERVATORY_TITLE,
  description:
    "Ventes aux enchères immobilières en France : combien d’adjudications, à quel prix et avec quel écart au marché ? Onze ans de données publiques (DVF), méthode et fichiers à télécharger.",
});

/**
 * Les chiffres ci-dessous sont recopiés de l'étude (`OBSERVATORY_PDF_PATH`) : section 5.3 (volumes) ;
 * l'écart de prix (section 9.4) est dans `src/lib/observatory.ts`, que l'accueil lit aussi. Ils ne se
 * recalculent pas dans le site ; une nouvelle édition les remplace avec le PDF.
 */
const KEY_FIGURES = [
  {
    value: "3 000",
    label: "adjudications immobilières en 2024 (chiffre provisoire), contre 5 800 en 2016",
  },
  {
    value: "−35 %",
    label:
      "d’adjudications entre 2014 et 2023, dernière année complète, alors que l’ensemble des ventes progressait de 26 %. L’essentiel du recul date d’après 2019.",
  },
  {
    value: "64 %",
    label:
      "du prix au m² des ventes de surface proche à moins d’un kilomètre, de 2021 à 2024 : c’est le rapport médian pour un logement adjugé, hors frais. Il varie beaucoup d’une vente à l’autre.",
  },
  {
    value: "11 ans",
    label:
      "de stabilité : le prix au m² adjugé médian est resté entre 59 % et 64 % du prix médian au m² des ventes de logements de la même commune, chaque année de 2014 à 2024",
  },
] as const;

/** Année, adjudications, part dans l'ensemble des mutations, prix médian adjugé (étude, section 5.3). */
const VOLUMES = [
  ["2014", "5 247", "0,49 %", "71 000 €"],
  ["2015", "5 316", "0,46 %", "71 000 €"],
  ["2016", "5 805", "0,46 %", "72 000 €"],
  ["2017", "5 781", "0,40 %", "71 600 €"],
  ["2018", "5 365", "0,38 %", "75 000 €"],
  ["2019", "5 039", "0,33 %", "80 000 €"],
  ["2020", "3 530", "0,24 %", "82 000 €"],
  ["2021", "4 317", "0,25 %", "86 000 €"],
  ["2022", "3 770", "0,23 %", "90 000 €"],
  ["2023", "3 403", "0,25 %", "90 000 €"],
  ["2024", "3 039", "0,25 %", "92 000 €"],
] as const;

/** Le tableau de l'écart de prix, mis en forme depuis `OBSERVATORY_PRICE_GAP` (section 9.4). */
const PRICE_GAP = OBSERVATORY_PRICE_GAP.map((row) => [
  String(row.year),
  formatNumber(row.compared),
  formatPercent(row.q1),
  formatPercent(row.median),
  formatPercent(row.q3),
]);

/** « −50 % », « +5 % », et « 0 % » sans signe. */
function formatChange(value: number): string {
  const rounded = Math.round(value);
  const sign = rounded === 0 ? "" : rounded < 0 ? "−" : "+";
  return `${sign}${formatPercent(Math.abs(rounded))}`;
}

const average = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });

const DEPARTMENT_TRENDS = departmentTrends().map((trend) => [
  <Link
    key={trend.department.code}
    href={trend.department.path}
    className="font-semibold text-gold-text underline"
  >
    {trend.department.name}
  </Link>,
  average.format(trend.firstAverage),
  average.format(trend.lastAverage),
  <Fragment key="evolution">
    {formatChange(trend.change)}{" "}
    <span className="whitespace-nowrap">
      ({formatChange(trend.changeLow)} à {formatChange(trend.changeHigh)})
    </span>
  </Fragment>,
]);

const LIMITS = [
  "Les fichiers fonciers ne distinguent pas les adjudications judiciaires des adjudications volontaires devant notaire : les nombres donnés ici sont un maximum pour les ventes judiciaires.",
  "Ils ne couvrent ni l’Alsace, ni la Moselle, ni Mayotte. Les chiffres de 2024 sont provisoires, car une adjudication n’est publiée que plusieurs mois après l’audience.",
  "L’écart de prix compare des biens différents. Un logement vendu aux enchères est souvent occupé, parfois dégradé, vendu sans visite libre ni garantie : l’écart n’est pas une économie pour l’acheteur.",
  "Les prix sont hors frais. Les frais préalables, les émoluments et les droits de mutation s’ajoutent au prix adjugé.",
  "L’étude n’a pas été relue par un avocat. Elle ne constitue ni un conseil juridique ni un conseil en investissement.",
] as const;

const TH = "py-2 pr-4 font-semibold";
const TD = "py-2 pr-4 tabular-nums";

function DataTable({
  caption,
  headers,
  rows,
}: {
  caption: string;
  headers: readonly string[];
  rows: readonly (readonly ReactNode[])[];
}) {
  return (
    <div
      role="region"
      aria-label={caption}
      tabIndex={0}
      className="overflow-x-auto outline-offset-[-2px] focus-visible:outline-2 focus-visible:outline-gold-soft"
    >
      <table className="w-full text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-line text-ink-soft">
            {headers.map((header) => (
              <th key={header} scope="col" className={TH}>
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([rowHeader, ...cells], rowIndex) => (
            <tr key={rowIndex} className="border-b border-line">
              <th scope="row" className={TH}>
                {rowHeader}
              </th>
              {cells.map((cell, index) => (
                <td key={headers[index + 1]} className={TD}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function Page() {
  return (
    <>
      <BreadcrumbJsonLd trail={[{ name: OBSERVATORY_TITLE, path: OBSERVATORY_PATH }]} />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: jsonLdString(observatoryDatasetStructuredData(siteOrigin())),
        }}
      />
      <PageShell
        eyebrow={`Étude · ${OBSERVATORY_EDITION}`}
        title={OBSERVATORY_TITLE}
        description="Aucune statistique officielle ne compte les ventes aux enchères immobilières en France. Cette étude les mesure à partir des fichiers fonciers publics : combien de ventes, à quel prix, et avec quel écart au marché, de 2014 à 2024."
        width="narrow"
      >
        <div className="grid gap-5 [&>*]:min-w-0">
          <Card as="section" aria-labelledby="telecharger" className="bg-surface-muted">
            <h2 id="telecharger" className="font-display text-2xl font-semibold">
              Télécharger l’étude
            </h2>
            <ul className="mt-3 list-disc space-y-1 pl-5 text-ink-soft">
              <li>
                <a href={OBSERVATORY_PDF_PATH} className="font-semibold text-gold-text underline">
                  L’étude complète (PDF, 59 pages)
                </a>{" "}
                : droit applicable, volumes, géographie, prix, frais, limites et sources.
              </li>
              <li>
                <a href={OBSERVATORY_DATA_PATH} className="font-semibold text-gold-text underline">
                  Les données et une partie des scripts de calcul (ZIP)
                </a>{" "}
                : séries par année, par mois et par département, au format CSV.
              </li>
            </ul>
            <p className="mt-3 text-ink-soft">
              Les chiffres et les tableaux peuvent être repris librement en citant la source.
            </p>
            <p className="mt-2 text-ink-soft [overflow-wrap:anywhere]">
              Pour citer ces chiffres : Immojudis, {OBSERVATORY_TITLE}, édition 2026,{" "}
              {`${siteOrigin()}${OBSERVATORY_PATH}`}
            </p>
          </Card>

          <Section id="chiffres-cles" title="Les chiffres clés">
            <dl className="grid gap-4 sm:grid-cols-2">
              {KEY_FIGURES.map((figure) => (
                <div key={figure.value}>
                  <dt className="font-display text-3xl font-semibold text-foreground">
                    {figure.value}
                  </dt>
                  <dd>{figure.label}</dd>
                </div>
              ))}
            </dl>
            <p>
              Ces rapports comparent des biens différents : ils ne disent rien du prix d’une vente
              donnée, et l’écart n’est pas une économie pour l’acheteur (voir « Ce que ces chiffres
              ne disent pas »).
            </p>
          </Section>

          <Section id="volumes" title="35 % d’adjudications en moins entre 2014 et 2023">
            <p>
              De 2014 à 2019, les fichiers fonciers enregistrent entre 5 000 et 5 800 adjudications
              immobilières par an. Les audiences s’arrêtent presque complètement au printemps 2020,
              reprennent, puis le nombre de ventes descend une marche à la mi-2021 et ne la remonte
              pas. Les adjudications représentaient une vente immobilière sur 200 en 2014 ; elles en
              représentent une sur 400 depuis 2021.
            </p>
            <p>
              Le recul n’est donc pas régulier : 4 % de 2014 à 2019, puis 32 % de 2019 à 2023. En
              comptant 2024, encore provisoire, il atteint 42 % depuis 2014 : c’est le chiffre du
              PDF de l’étude.
            </p>
            <DataTable
              caption="Adjudications immobilières par année, de 2014 à 2024"
              headers={[
                "Année",
                "Adjudications",
                "Part des ventes",
                "Prix médian adjugé (euros courants, tous biens)",
              ]}
              rows={VOLUMES}
            />
            <p className="text-sm">
              Source : calcul Immojudis d’après DVF+ open data (Cerema, d’après DGFiP), mise à jour
              du 6 octobre 2026. Toutes natures de biens ; adjudications judiciaires et notariales
              confondues.
            </p>
            <p className="text-sm">
              Prix médians de 2017 et de 2019 : ce tableau et le PDF donnent 71 600 € et 80 000 €,
              le fichier de données 71 000 € et 79 000 €. L’écart n’est pas encore expliqué. En
              attendant un nouveau calcul, ne reprenez pas ces deux valeurs.
            </p>
          </Section>

          <Section id="departements" title="Les départements qui comptent le plus d’adjudications">
            <p>
              Ces 22 départements ont enregistré au moins 100 adjudications sur 2014-2015 et au
              moins 100 sur 2022-2023. Le tableau donne leur nombre moyen par an. Ils sont classés
              par nombre récent, pas par ampleur du recul. Ailleurs, les nombres sont trop petits
              pour publier une évolution assez précise.
            </p>
            <DataTable
              caption="Adjudications par an dans 22 départements, 2014-2015 et 2022-2023"
              headers={["Département", "2014-2015", "2022-2023", "Évolution (intervalle à 95 %)"]}
              rows={DEPARTMENT_TRENDS}
            />
            <p>
              L’intervalle donne les évolutions compatibles avec les données, compte tenu des
              variations habituelles d’une année à l’autre : s’il atteint zéro ou le dépasse, ni
              baisse ni hausse n’est établie.
            </p>
            <p>
              Sur la même période, le recul est de 32 % pour l’ensemble des départements étudiés. Un
              écart à cette moyenne ne suffit pas à dire qu’un département évolue autrement que les
              autres. Le chiffre du Val-d’Oise tient surtout à 2022, une année atypique (148
              adjudications, puis 82 en 2023).
            </p>
            <p className="text-sm">
              Source : calcul Immojudis d’après DVF+ open data (Cerema). Moyennes annuelles ;
              adjudications judiciaires et notariales confondues.
            </p>
          </Section>

          <Section
            id="ecart-de-prix"
            title="Un prix au m² adjugé autour de 60 % du prix de la commune, stable depuis 2014"
          >
            <p>
              Le prix au mètre carré d’un logement adjugé est comparé au prix médian des ventes
              ordinaires de logements du même type, la même année, dans la même commune. Sur onze
              ans et près de 30 000 adjudications, le rapport médian reste compris entre 59 % et 64
              %. Il n’a suivi ni les prix, ni les taux de crédit, ni le recul du nombre de ventes.
            </p>
            <DataTable
              caption="Prix au mètre carré adjugé rapporté au prix médian de la commune, par année"
              headers={[
                "Année",
                "Adjudications comparées",
                "1er quartile",
                "Rapport médian",
                "3e quartile",
              ]}
              rows={PRICE_GAP}
            />
            <p className="text-sm">
              Source : calcul Immojudis d’après DVF+ open data (Cerema). Adjudications d’un seul
              logement ; au moins dix ventes de référence par commune, type de bien et année ; prix
              hors frais.
            </p>
            <p>
              Sur 2021-2024, une comparaison plus fine, avec les ventes de surface proche situées à
              moins d’un kilomètre, donne un rapport médian de 64 %. Il va de 54 % là où le mètre
              carré vaut moins de 1 500 € à 74 % au-delà de 5 000 €, et atteint 78 % à Paris.
            </p>
          </Section>

          <Section id="limites" title="Ce que ces chiffres ne disent pas">
            <ul className="list-disc space-y-2 pl-5">
              {LIMITS.map((limit) => (
                <li key={limit}>{limit}</li>
              ))}
            </ul>
          </Section>

          <Section id="methode" title="Méthode et sources">
            <p>
              L’étude repose sur deux bases publiques, sous Licence Ouverte : les « demandes de
              valeurs foncières » (DVF) de la DGFiP, dans leur version géolocalisée diffusée par
              Etalab, et DVF+ open data du Cerema, qui les cumule depuis 2014. Les calculs ont été
              refaits séparément à partir des mêmes fichiers. Les scripts de l’écart de prix sont
              fournis avec les données. Ceux qui extraient les ventes de DVF+ et qui comptent les
              adjudications par année, par mois et par département ne sont pas dans l’archive.
            </p>
            <p>
              Immojudis édite une plateforme d’information sur les ventes aux enchères immobilières
              et a intérêt à ce que ce marché soit mieux connu. C’est pourquoi les résultats
              reposent sur des données que chacun peut retraiter.
            </p>
          </Section>

          <DepartmentAlertProposal title="Recevoir les ventes de votre département" />

          <Card as="section" aria-labelledby="pour-aller-plus-loin" className="bg-surface-muted">
            <h2 id="pour-aller-plus-loin" className="font-display text-2xl font-semibold">
              Pour aller plus loin
            </h2>
            <ul className="mt-3 list-disc space-y-1 pl-5 text-ink-soft">
              <li>
                <Link href="/contact" className="font-semibold text-gold-text underline">
                  Journalistes, chercheurs : nous écrire
                </Link>
              </li>
              <li>
                <Link
                  href="/ventes-immobilieres-judiciaires"
                  className="font-semibold text-gold-text underline"
                >
                  Le guide des ventes immobilières judiciaires
                </Link>
              </li>
              <li>
                <Link href="/sales" className="font-semibold text-gold-text underline">
                  Les ventes à venir
                </Link>
              </li>
            </ul>
          </Card>
        </div>
      </PageShell>
    </>
  );
}

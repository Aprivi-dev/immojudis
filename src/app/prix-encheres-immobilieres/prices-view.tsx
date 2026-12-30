import Link from "next/link";
import type { ReactNode } from "react";
import { PageHeader } from "@/components/PageShell";
import { Breadcrumb } from "@/components/Breadcrumb";
import { buttonClasses } from "@/components/ui/primitives";
import type { ShareInterval } from "@/lib/adjudication-barometer";
import { formatDate } from "@/lib/format/dates";
import { formatPrice, formatShareAsPercent } from "@/lib/format/numbers";
import { OBSERVATORY_PATH, OBSERVATORY_TITLE } from "@/lib/observatory";
import type { PublicAdjudicationPrices } from "@/lib/public-adjudication-prices";
import { PUBLIC_ADJUDICATION_MIN_SAMPLE } from "@/lib/public-adjudication-prices";

const integer = new Intl.NumberFormat("fr-FR");
const ratio = new Intl.NumberFormat("fr-FR", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const multiple = (value: number) => `× ${ratio.format(value)}`;

/** « de 63 % à 76 % » : l'intervalle de Wilson d'une part. */
const intervalText = (interval: ShareInterval) =>
  `de ${formatShareAsPercent(interval.low)} à ${formatShareAsPercent(interval.high)}`;

const TITLE = "Prix des adjudications immobilières";
const BREADCRUMB = <Breadcrumb current="Prix des adjudications" />;

/** Message sobre quand les chiffres ne peuvent pas être servis : aucun chiffre, aucune promesse. */
export function PricesUnavailable() {
  return (
    <main id="contenu">
      <PageHeader
        breadcrumb={BREADCRUMB}
        title={TITLE}
        description="Les statistiques de prix ne sont pas disponibles pour le moment."
      />
      <div className="px-(--page-gutter) pb-14">
        <Link href="/sales" className={buttonClasses({ variant: "primary", size: "lg" })}>
          Voir les ventes
        </Link>
      </div>
    </main>
  );
}

/** Une mesure de l'essentiel : son nom, son chiffre et ce qu'il veut dire. */
function KeyFigure({
  label,
  value,
  testId,
  children,
}: {
  label: string;
  value: string;
  testId?: string;
  children?: ReactNode;
}) {
  return (
    <div>
      <dt className="max-w-[34ch] leading-snug font-semibold">{label}</dt>
      <dd className="figure mt-3 text-5xl lg:text-6xl" data-testid={testId}>
        {value}
      </dd>
      {children ? (
        <dd className="mt-3 max-w-[52ch] text-note leading-relaxed text-ink-soft">{children}</dd>
      ) : null}
    </div>
  );
}

/** Les parts publiées dont l'intervalle de confiance est connu, pour la méthode. */
function shareIntervals(data: PublicAdjudicationPrices) {
  return [
    {
      label: "Ventes au-dessus de la mise à prix",
      share: data.aboveStartingRate,
      interval: data.aboveStartingInterval,
    },
    {
      label: "Ventes au moins au double",
      share: data.atLeastDoubleRate,
      interval: data.atLeastDoubleInterval,
    },
    ...data.propertyTypes.map((item) => ({
      label: `${item.label}, au-dessus de la mise à prix`,
      share: item.aboveStartingRate,
      interval: item.aboveStartingInterval,
    })),
    ...data.bands,
  ].flatMap(({ label, share, interval }) => (interval ? [{ label, share, interval }] : []));
}

export function PricesView({ data }: { data: PublicAdjudicationPrices }) {
  const intervals = shareIntervals(data);
  return (
    <main id="contenu">
      <PageHeader
        breadcrumb={BREADCRUMB}
        title={TITLE}
        description={
          <>
            Calculé sur {integer.format(data.sampleSize)} prix publiés du{" "}
            {formatDate(data.periodStart)} au {formatDate(data.periodEnd)}, hors frais et avant
            surenchère.{" "}
            <a href="#methode" className="font-semibold underline underline-offset-4">
              Voir la méthode
            </a>
          </>
        }
      />

      <section
        aria-labelledby="prix-essentiel"
        className="on-dark bg-brand-navy-soft px-(--page-gutter) py-10 lg:py-14"
      >
        <h2 id="prix-essentiel" className="sr-only">
          Chiffres nationaux
        </h2>
        <dl className="grid gap-x-16 gap-y-10 lg:grid-cols-[1.5fr_1fr_1fr]">
          <KeyFigure
            label="Prix d’adjudication médian, en multiple de la mise à prix"
            value={multiple(data.medianRatio)}
            testId="median-ratio"
          >
            {data.ratioMiddle50
              ? `La moitié centrale des ventes se situe entre ${multiple(data.ratioMiddle50.p25)} et ${multiple(data.ratioMiddle50.p75)}. `
              : ""}
            Une mise à prix basse donne un multiple élevé.
          </KeyFigure>
          <KeyFigure
            label="Ventes adjugées au-dessus de la mise à prix"
            value={formatShareAsPercent(data.aboveStartingRate)}
            testId="above-rate"
          />
          <KeyFigure
            label="Ventes adjugées au moins au double"
            value={formatShareAsPercent(data.atLeastDoubleRate)}
          />
        </dl>
        <p className="mt-10 border-t border-rule pt-5 text-ink-soft">
          Mise à prix médiane : {formatPrice(data.medianStartingPriceEur)}. Prix d’adjudication
          médian : {formatPrice(data.medianHammerPriceEur)}.
        </p>
      </section>

      {data.propertyTypes.length > 0 ? (
        <section aria-labelledby="prix-types" className="px-(--page-gutter) pt-10 lg:pt-14">
          <h2 id="prix-types" className="title-section">
            Par type de bien
          </h2>
          <div className="mt-6 overflow-x-auto">
            <table className="w-full text-right tabular-nums max-md:min-w-[44rem]">
              <caption className="sr-only">
                Prix d’adjudication en multiple de la mise à prix, par type de bien
              </caption>
              <thead>
                <tr className="align-bottom text-sm text-ink-soft">
                  {[
                    "Type de bien",
                    "Prix publiés",
                    "Multiple médian",
                    "Moitié centrale",
                    "Au-dessus de la mise à prix",
                  ].map((header) => (
                    <th
                      key={header}
                      scope="col"
                      className="pr-6 pb-3 text-right font-medium first:text-left last:pr-0"
                    >
                      {header}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-rule border-y border-rule">
                {data.propertyTypes.map((item) => (
                  <tr key={item.propertyType} className="align-baseline">
                    <th scope="row" className="py-3 pr-6 text-left font-semibold">
                      {item.label}
                    </th>
                    <td className="py-3 pr-6">{integer.format(item.sampleSize)}</td>
                    <td className="py-3 pr-6 font-semibold">
                      {item.medianRatio === null ? "n. d." : multiple(item.medianRatio)}
                    </td>
                    <td className="py-3 pr-6">
                      {multiple(item.ratioMiddle50.p25)} à {multiple(item.ratioMiddle50.p75)}
                    </td>
                    <td className="py-3">{formatShareAsPercent(item.aboveStartingRate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {data.bands.length > 0 ? (
        <section
          aria-labelledby="prix-tranches"
          className="grid gap-x-20 gap-y-6 px-(--page-gutter) pt-10 lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)] lg:pt-14"
        >
          <div>
            <h2 id="prix-tranches" className="title-section">
              Du prix de départ au prix d’adjudication
            </h2>
            <p className="mt-4 leading-relaxed text-ink-soft">
              Répartition des ventes selon le rapport entre le prix et la mise à prix.
            </p>
          </div>
          <ul className="divide-y divide-rule border-y border-rule">
            {data.bands.map((band) => (
              <li key={band.label} className="flex items-baseline justify-between gap-x-8 py-3">
                <span className="text-balance">{band.label}</span>
                <span className="font-semibold tabular-nums">
                  {formatShareAsPercent(band.share)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section
        aria-labelledby="prix-analyse"
        className="mt-10 grid items-center gap-x-20 gap-y-7 bg-sand px-(--page-gutter) py-10 lg:mt-14 lg:grid-cols-[minmax(0,1fr)_auto] lg:py-12"
      >
        <div>
          <h2 id="prix-analyse" className="title-section">
            Prix par tribunal
          </h2>
          <p className="mt-4 max-w-[60ch] leading-relaxed">
            Le détail tribunal par tribunal et les scénarios de prix d’une vente sont réservés à
            l’offre Analyse.
          </p>
        </div>
        <Link href="/offres" className={buttonClasses({ variant: "primary", size: "lg" })}>
          Voir les offres
        </Link>
      </section>

      <section
        id="methode"
        aria-labelledby="prix-methode"
        className="grid gap-x-20 gap-y-7 px-(--page-gutter) py-10 lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)] lg:py-14"
      >
        <h2 id="prix-methode" className="title-section">
          Méthode et limites
        </h2>
        <div className="max-w-[70ch] space-y-4 leading-relaxed">
          <p>
            Ces statistiques décrivent des ventes passées et des biens différents. Elles ne
            garantissent ni un prix, ni une adjudication, et ne constituent pas une estimation du
            bien que vous préparez. {data.warning}
          </p>
          <p>
            Pour comparer aux prix du marché local et suivre le nombre d’adjudications depuis 2014 :{" "}
            <Link href={OBSERVATORY_PATH} className="font-semibold text-gold-text underline">
              {OBSERVATORY_TITLE}
            </Link>
            .
          </p>
          <details className="border-b border-rule">
            <summary className="ruled-link">Source, calcul et marges d’incertitude</summary>
            <div className="space-y-4 pb-6 text-note text-ink-soft">
              <p>
                {data.sourceLabel}. Périmètre : lots adjugés dont le prix est publié. Seules les
                ventes judiciaires rattachées à un tribunal, avec une date valide, une mise à prix
                et un prix publié, sont retenues ; les doublons sont écartés. Les lots non adjugés,
                retirés ou sans prix publié ne sont pas comptés. Le prix est le prix d’adjudication
                publié, hors frais et avant une éventuelle surenchère : il peut ne pas être le prix
                définitif.
              </p>
              <p>
                Le multiple est le prix d’adjudication publié divisé par la mise à prix de la même
                vente ; le multiple médian est la médiane de ces rapports, et la moitié centrale est
                l’intervalle entre le premier et le troisième quartile. Diviser le prix médian par
                la mise à prix médiane ne donne donc pas le multiple médian.
              </p>
              <p>
                Aucun chiffre n’est publié sous {PUBLIC_ADJUDICATION_MIN_SAMPLE} prix, ni pour un
                type de bien ni pour l’ensemble. Au-delà, un effectif modeste reste descriptif : les
                résultats non publiés par la source peuvent créer un biais, et la couverture varie
                selon les tribunaux ({integer.format(data.tribunalCount)} en ont au moins{" "}
                {PUBLIC_ADJUDICATION_MIN_SAMPLE}).
              </p>
              <p>
                Statistiques expérimentales, calculées le {formatDate(data.builtAt)} et revues le{" "}
                {formatDate(data.reviewedAt)}.
              </p>
              {intervals.length > 0 ? (
                <table className="w-full tabular-nums">
                  <caption className="pb-3 text-left">
                    Intervalle de confiance à 95 % de chaque part (méthode de Wilson)
                  </caption>
                  <thead>
                    <tr className="text-right">
                      <th scope="col" className="py-2 pr-4 text-left font-normal">
                        Part
                      </th>
                      <th scope="col" className="py-2 pr-4 font-normal">
                        Valeur
                      </th>
                      <th scope="col" className="py-2 font-normal">
                        Intervalle à 95 %
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {intervals.map(({ label, share, interval }) => (
                      <tr key={label} className="border-t border-rule text-right">
                        <th scope="row" className="py-2 pr-4 text-left font-normal">
                          {label}
                        </th>
                        <td className="py-2 pr-4">{formatShareAsPercent(share)}</td>
                        <td className="py-2">{intervalText(interval)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : null}
            </div>
          </details>
        </div>
      </section>
    </main>
  );
}

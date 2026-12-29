import Link from "next/link";
import type { ReactNode } from "react";
import { Breadcrumb } from "@/components/Breadcrumb";
import { PointStrip } from "@/components/PointStrip";
import { ReadingHeader } from "@/components/reading/ReadingLayout";
import { buttonClasses } from "@/components/ui/primitives";
import type { ShareInterval } from "@/lib/adjudication-barometer";
import { formatDate } from "@/lib/format/dates";
import { formatPrice, formatShareAsPercent } from "@/lib/format/numbers";
import { keepPunctuation } from "@/lib/format/typography";
import { OBSERVATORY_PATH, OBSERVATORY_TITLE } from "@/lib/observatory";
import type { PublicAdjudicationPrices } from "@/lib/public-adjudication-prices";
import { PUBLIC_ADJUDICATION_MIN_SAMPLE } from "@/lib/public-adjudication-prices";

const integer = new Intl.NumberFormat("fr-FR");
const ratio = new Intl.NumberFormat("fr-FR", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const multiple = (value: number) => `× ${ratio.format(value)}`;

/** « intervalle à 95 % : de 63 % à 76 % » : l'incertitude de Wilson de la part affichée à côté. */
function intervalText(interval: ShareInterval | null): string | null {
  return interval
    ? keepPunctuation(
        `intervalle à 95 % : de ${formatShareAsPercent(interval.low)} à ${formatShareAsPercent(interval.high)}`,
      )
    : null;
}

const TITLE = "Prix des adjudications immobilières";
const BREADCRUMB = <Breadcrumb current="Prix des adjudications" />;

/** Message sobre quand les chiffres ne peuvent pas être servis : aucun chiffre, aucune promesse. */
export function PricesUnavailable() {
  return (
    <main id="contenu">
      <ReadingHeader
        breadcrumb={BREADCRUMB}
        title={TITLE}
        description="Les statistiques de prix ne sont pas disponibles pour le moment. Aucun chiffre n’est affiché tant qu’un calcul revu et suffisamment fourni n’est pas disponible."
      />
      <section aria-label="Statistiques indisponibles" className="px-(--page-gutter) pb-20">
        <p className="border-t border-rule pt-6 text-lg">
          Revenez plus tard, ou consultez{" "}
          <Link href="/sales" className="font-semibold underline underline-offset-4">
            les ventes à venir
          </Link>
          .
        </p>
      </section>
    </main>
  );
}

/** Un point vaut un centième : de la mise à prix, ou des ventes. */
const HUNDRED = { rows: 5, size: 14, gap: 6 };

/** Une part des ventes, en points sur cent. */
function SharePoints({ share }: { share: number }) {
  const points = Math.round(share * 100);
  return (
    <PointStrip
      grid={HUNDRED}
      className="mt-7 h-auto w-full max-w-[25rem]"
      segments={[{ points }, { points: 100 - points, className: "opacity-25" }]}
    />
  );
}

/** Une mesure de l'essentiel : son nom, son chiffre, son dessin et ce qu'il veut dire. */
function KeyFigure({
  label,
  value,
  testId,
  drawing,
  children,
}: {
  label: string;
  value: string;
  testId?: string;
  drawing: ReactNode;
  children: ReactNode;
}) {
  return (
    <div>
      <dt className="max-w-[34ch] leading-snug font-semibold">{label}</dt>
      <dd
        className="figure mt-6 text-[clamp(60px,6.6vw,104px)] leading-[0.85]"
        data-testid={testId}
      >
        {value}
      </dd>
      <dd aria-hidden>{drawing}</dd>
      <dd className="mt-6 max-w-[52ch] text-note leading-relaxed text-ink-soft">{children}</dd>
    </div>
  );
}

export function PricesView({ data }: { data: PublicAdjudicationPrices }) {
  return (
    <main id="contenu">
      <ReadingHeader
        breadcrumb={BREADCRUMB}
        title={TITLE}
        description={
          <>
            Combien se vendent réellement les biens aux enchères, par rapport à leur mise à prix ?
            Des chiffres nationaux calculés sur les prix adjugés publiés (hors frais, avant
            surenchère), avec leur période, leur effectif et leur méthode.{" "}
            <a href="#methode" className="font-semibold underline underline-offset-4">
              Voir la méthode
            </a>
            .
          </>
        }
      />

      <section
        aria-labelledby="prix-essentiel"
        className="on-dark bg-brand-navy-soft px-(--page-gutter) py-16 lg:py-24"
      >
        <h2 id="prix-essentiel" className="title-section">
          L’essentiel
        </h2>
        <dl className="mt-10 grid gap-x-16 gap-y-14 lg:mt-14 lg:grid-cols-[1.5fr_1fr_1fr]">
          <KeyFigure
            label="Prix adjugé publié (hors frais, avant surenchère), médian, rapporté à la mise à prix"
            value={multiple(data.medianRatio)}
            testId="median-ratio"
            drawing={
              <PointStrip
                grid={HUNDRED}
                className="mt-7 h-auto max-w-full"
                segments={[
                  { points: Math.min(100, Math.round(data.medianRatio * 100)) },
                  {
                    points: Math.max(0, Math.round(data.medianRatio * 100) - 100),
                    className: "text-(--gilt)",
                  },
                ]}
              />
            }
          >
            Pour la moitié des biens, le prix adjugé publié est inférieur à ce multiple de la mise à
            prix.
            {data.ratioMiddle50
              ? ` La moitié centrale des ventes se situe entre ${multiple(data.ratioMiddle50.p25)} et ${multiple(data.ratioMiddle50.p75)}.`
              : ""}
          </KeyFigure>
          <KeyFigure
            label="Ventes adjugées au-dessus de la mise à prix"
            value={formatShareAsPercent(data.aboveStartingRate)}
            testId="above-rate"
            drawing={<SharePoints share={data.aboveStartingRate} />}
          >
            Part des prix publiés strictement supérieurs à la mise à prix
            {intervalText(data.aboveStartingInterval)
              ? ` (${intervalText(data.aboveStartingInterval)})`
              : ""}
            .
          </KeyFigure>
          <KeyFigure
            label="Ventes adjugées au moins au double"
            value={formatShareAsPercent(data.atLeastDoubleRate)}
            drawing={<SharePoints share={data.atLeastDoubleRate} />}
          >
            Part des prix publiés égaux ou supérieurs à deux fois la mise à prix
            {intervalText(data.atLeastDoubleInterval)
              ? ` (${intervalText(data.atLeastDoubleInterval)})`
              : ""}
            .
          </KeyFigure>
        </dl>
        <div className="mt-14 grid gap-x-16 gap-y-5 border-t border-rule pt-7 text-note leading-relaxed text-ink-soft lg:grid-cols-[1.5fr_2fr]">
          <p>
            Mise à prix médiane : {formatPrice(data.medianStartingPriceEur)} ; prix adjugé publié
            médian : {formatPrice(data.medianHammerPriceEur)}. Ces deux médianes portent sur les
            mêmes ventes mais ne se divisent pas pour retrouver le multiple médian : celui-ci est la
            médiane des rapports calculés vente par vente. Le multiple reflète la mise à prix
            choisie : une mise à prix basse donne mécaniquement un multiple élevé.
          </p>
          <div className="space-y-4">
            <p>
              Périmètre : lots adjugés dont le prix est publié. Les lots non adjugés, retirés ou
              sans prix publié ne sont pas comptés.
            </p>
            <p>
              <strong className="font-semibold text-foreground">Expérimental</strong> · Ventes du{" "}
              {formatDate(data.periodStart)} au {formatDate(data.periodEnd)} ·{" "}
              {integer.format(data.sampleSize)} prix adjugés publiés ·{" "}
              {integer.format(data.tribunalCount)} tribunaux ayant au moins{" "}
              {PUBLIC_ADJUDICATION_MIN_SAMPLE} prix · calcul du {formatDate(data.builtAt)}, revu le{" "}
              {formatDate(data.reviewedAt)}
            </p>
          </div>
        </div>
      </section>

      {data.propertyTypes.length > 0 ? (
        <section aria-labelledby="prix-types" className="px-(--page-gutter) pt-18 lg:pt-26">
          <h2 id="prix-types" className="title-section">
            Par type de bien
          </h2>
          <p className="mt-5 max-w-[68ch] leading-relaxed text-ink-soft">
            Seuls les types de biens avec au moins {PUBLIC_ADJUDICATION_MIN_SAMPLE} prix publiés
            sont affichés ; les autres sont masqués.
          </p>
          <div className="mt-9 overflow-x-auto">
            <table className="w-full text-left max-md:min-w-[44rem]">
              <caption className="sr-only">
                Prix adjugé publié rapporté à la mise à prix, par type de bien
              </caption>
              <thead>
                <tr className="align-bottom text-sm text-ink-soft">
                  {[
                    "Type de bien",
                    "Prix publiés",
                    "Multiple médian",
                    "Moitié centrale des multiples",
                    "Au-dessus de la mise (intervalle à 95 %)",
                  ].map((header) => (
                    <th key={header} scope="col" className="pr-6 pb-3.5 font-medium last:pr-0">
                      {header}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-rule border-y border-rule">
                {data.propertyTypes.map((item) => (
                  <tr key={item.propertyType} className="align-baseline">
                    <th scope="row" className="py-4 pr-6 font-semibold">
                      {item.label}
                    </th>
                    <td className="py-4 pr-6">{integer.format(item.sampleSize)}</td>
                    <td className="figure py-4 pr-6 text-[1.75rem] leading-none">
                      {item.medianRatio === null ? "n. d." : multiple(item.medianRatio)}
                    </td>
                    <td className="py-4 pr-6">
                      {multiple(item.ratioMiddle50.p25)} à {multiple(item.ratioMiddle50.p75)}
                    </td>
                    <td className="py-4">
                      {formatShareAsPercent(item.aboveStartingRate)}
                      {item.aboveStartingInterval ? (
                        <span className="mt-0.5 block text-sm text-ink-soft">
                          de {formatShareAsPercent(item.aboveStartingInterval.low)} à{" "}
                          {formatShareAsPercent(item.aboveStartingInterval.high)}
                        </span>
                      ) : null}
                    </td>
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
          className="grid gap-x-20 gap-y-9 px-(--page-gutter) pt-18 lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)] lg:pt-26"
        >
          <div>
            <h2 id="prix-tranches" className="title-section">
              Où se situe le prix adjugé publié
            </h2>
            <p className="mt-5 leading-relaxed text-ink-soft">
              Répartition des prix adjugés publiés selon leur rapport à la mise à prix, avec
              l’intervalle de confiance à 95 % de chaque part.
            </p>
          </div>
          <ul className="divide-y divide-rule border-y border-rule">
            {data.bands.map((band) => (
              <li
                key={band.label}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-8 gap-y-3 py-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_9rem]"
              >
                <span className="font-semibold text-balance">{band.label}</span>
                <span className="max-md:col-span-2 max-md:row-start-2">
                  <PointStrip
                    grid={{ rows: 2, size: 9, gap: 4 }}
                    segments={[{ points: Math.round(band.share * 100) }]}
                  />
                </span>
                <span className="text-right">
                  <span className="figure text-[1.75rem] leading-none">
                    {formatShareAsPercent(band.share)}
                  </span>
                  {band.interval ? (
                    <span className="mt-0.5 block text-sm text-ink-soft">
                      de {formatShareAsPercent(band.interval.low)} à{" "}
                      {formatShareAsPercent(band.interval.high)}
                    </span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section
        aria-labelledby="prix-analyse"
        className="mt-18 grid items-center gap-x-20 gap-y-7 bg-sand px-(--page-gutter) py-12 lg:mt-26 lg:grid-cols-[minmax(0,1fr)_auto] lg:py-16"
      >
        <div>
          <h2 id="prix-analyse" className="title-section text-[clamp(30px,3.1vw,48px)]">
            Aller plus loin avec l’offre Analyse
          </h2>
          <p className="mt-4 max-w-[60ch] leading-relaxed">
            Le détail tribunal par tribunal et les scénarios de prix d’une vente sont réservés à
            l’offre Analyse.
          </p>
        </div>
        <Link href="/offres" className={buttonClasses({ variant: "primary", size: "lg" })}>
          Découvrir l’offre Analyse
        </Link>
      </section>

      <section
        id="methode"
        aria-labelledby="prix-methode"
        className="grid gap-x-20 gap-y-7 px-(--page-gutter) py-18 lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)] lg:py-26"
      >
        <h2 id="prix-methode" className="title-section">
          Méthode et limites
        </h2>
        <div className="max-w-[70ch] space-y-5 leading-relaxed">
          <p>
            {data.sourceLabel}. Périmètre : les lots adjugés dont le prix est publié. Seules les
            ventes judiciaires rattachées à un tribunal, avec une date valide, une mise à prix et un
            prix publié, sont retenues ; les doublons sont écartés. Les lots non adjugés, retirés ou
            sans prix publié ne sont pas comptés. Le prix est le prix adjugé publié, hors frais et
            avant une éventuelle surenchère : il peut ne pas être le prix définitif.
          </p>
          <p>
            Le multiple est le prix adjugé publié divisé par la mise à prix de la même vente ; le
            multiple médian est la médiane de ces rapports, et la moitié centrale est l’intervalle
            entre le premier et le troisième quartile. Le multiple reflète la mise à prix choisie.
            Les parts utilisent l’effectif indiqué comme dénominateur, et leur incertitude est
            donnée par l’intervalle de confiance de Wilson à 95 %.
          </p>
          <p>
            Aucun chiffre n’est publié sous {PUBLIC_ADJUDICATION_MIN_SAMPLE} prix, ni pour un type
            de bien ni pour l’ensemble. Au-delà, un effectif modeste reste descriptif : les
            résultats non publiés par la source peuvent créer un biais, et la couverture varie selon
            les tribunaux.
          </p>
          <p>
            Ces statistiques décrivent des ventes passées et des biens différents. Elles ne
            garantissent ni un prix, ni une adjudication, et ne constituent pas une estimation du
            bien que vous préparez.
          </p>
          <p>
            Ces chiffres comparent le prix adjugé à la mise à prix. Pour le comparer au prix des
            ventes voisines, et suivre le nombre d’adjudications depuis 2014, voir{" "}
            <Link href={OBSERVATORY_PATH} className="font-semibold text-gold-text underline">
              l’{OBSERVATORY_TITLE}
            </Link>
            .
          </p>
          <p className="text-note text-ink-soft">{data.warning}</p>
        </div>
      </section>
    </main>
  );
}

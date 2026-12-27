import type { Metadata } from "next";
import Link from "next/link";
import { BreadcrumbJsonLd } from "@/components/BreadcrumbJsonLd";
import { Card, PageShell } from "@/components/ui/primitives";
import { OBSERVATORY_PATH, OBSERVATORY_TITLE } from "@/lib/observatory";
import {
  MARKET_GAP_MAX_DISCOUNT_PCT,
  MARKET_GAP_METHOD_PATH,
  MARKET_GAP_MIN_DISCOUNT_PCT,
  MARKET_GAP_NOT_SIGNIFICANT_LABEL,
} from "@/lib/market-gap";
import {
  MARKET_GAP_BAND_LABELS,
  MARKET_GAP_BAND_MAX_INTERVAL_WIDTH_PCT,
  MARKET_GAP_BAND_MAX_RADIUS_OTHER_M,
  MARKET_GAP_BAND_MAX_RADIUS_URBAN_APARTMENT_M,
  MARKET_GAP_BAND_MIN_EFFECTIVE_SAMPLE,
} from "@/lib/market-gap-band";
import {
  MARKET_JACKKNIFE_MIN_COMPARABLES,
  MARKET_NON_JACKKNIFE_MIN_COMPARABLES,
  MARKET_WIDEN_UNTIL_COMPARABLES,
  VALUATION_MODEL_MIN_COVERAGE_PCT,
} from "@/lib/market-comparable-minimums";
import { COMPARABLE_MAX_AGE_MONTHS, comparableRadiiM } from "@/lib/market-estimation-engine";
import { DVF_STATISTICS_MIN_SALES } from "@/lib/dvf-fallback-scope";
import { aggregateMedianSentence, NO_MARKET_PRICE_SENTENCE } from "@/lib/market-estimate-display";
import { pageMetadata } from "@/lib/page-metadata";
import { MethodSection as Section } from "@/components/MethodSection";

export const metadata: Metadata = pageMetadata({
  path: MARKET_GAP_METHOD_PATH,
  title: "Comment est calculé l’écart avec le marché",
  description:
    "La méthode derrière l’écart entre la mise à prix et la valeur de marché : source DVF, ventes comparables, périmètre, période, repli et limites de l’estimation.",
});

/**
 * Cette page décrit le code, pas une intention : `buildValuePreview` (src/lib/value-preview.ts),
 * `analyzeMarketCandidates` (market-estimation-engine.ts), `buildEstimate` (market.server.ts),
 * `getDvfMarketStatisticsFallback` (dvf-market-statistics.ts), `estimateMarketDiscountPct`
 * (alert-matches.ts) et le garde-fou de `src/lib/market-gap.ts`.
 *
 * Les chiffres ne viennent pas tous d'une constante importée. Seuls ceux qui existent sous forme
 * de constante exportée ou de fonction exportée du moteur sont lus ou vérifiés par
 * `page.test.tsx` : les seuils du garde-fou (importés ici), le seuil urbain de 10 000 habitants
 * (`URBAN_POPULATION_THRESHOLD`) et le minimum de ventes du repli, à la commune comme à
 * l'intercommunalité (`DVF_STATISTICS_MIN_SALES`, importé ici, vérifié par `selectStatisticScope`).
 * La période et les rayons viennent aussi du moteur (`COMPARABLE_MAX_AGE_MONTHS`, `comparableRadiiM`).
 * Les autres (4 ventes, tolérances de surface, plage 300 à 50 000 €/m², 24 mois,
 * 12 % par an…) sont recopiés à la main depuis des constantes privées du moteur : quand l'une
 * change, cette page doit changer avec elle.
 */
const FORMULA = "écart = (valeur estimée − mise à prix) ÷ valeur estimée × 100";

/** La phrase de la fiche et du rapport pour un repli, sur un exemple. */
const AGGREGATE_MEDIAN_EXAMPLE = aggregateMedianSentence({
  comparableMode: "geographic_aggregate",
  geographyLevel: "commune",
  medianPricePerM2: 2_250,
  sampleSize: 18,
});

const COMPARABLE_STEPS = [
  `On retient les ventes du même type de bien que le vôtre (appartement, maison, immeuble, local commercial ou terrain), dans un rayon autour de l’adresse : de ${comparableRadiiM("apartment", "urban")[0]} m pour un appartement en ville à ${comparableRadiiM("land", "rural").at(-1)! / 1_000} km pour un terrain à la campagne. Une commune de 10 000 habitants ou plus est considérée comme urbaine.`,
  `Seules comptent les ventes des ${COMPARABLE_MAX_AGE_MONTHS} derniers mois. Pour chaque parcelle, on garde la vente la plus récente, afin qu’un immeuble très actif ne pèse pas plus que les autres.`,
  "On garde les ventes de surface voisine (à plus ou moins 35 % pour un appartement, 40 % pour une maison, 50 % pour un immeuble ou un local, 60 % pour un terrain). Il en faut au moins 4 ; sinon l’estimation reste « indicative ».",
  "On écarte les prix au m² invraisemblables (hors de 300 à 50 000 € le m² pour le bâti), puis, à partir de 7 ventes, les valeurs extrêmes.",
  "Chaque vente reçoit un poids qui dépend de sa distance au bien, de son ancienneté (ce critère est divisé par deux tous les 24 mois), de sa surface et de sa proximité dans le quartier. Le prix au m² est ajusté de l’évolution locale des prix quand elle est mesurable (au moins 6 ventes sur 12 mois ou plus, plafonnée à 12 % par an).",
  "La valeur estimée est la médiane pondérée de ces prix au m², multipliée par la surface du bien. La fourchette affichée (arrondie au millier d’euros) se lit ainsi : on écarte les 10 % de ventes comparables les moins chères et les 10 % les plus chères, puis on l’élargit si besoin pour qu’elle couvre l’écart observé entre chaque vente comparable et la médiane des autres (dans huit cas sur dix), avec au minimum 8 % de part et d’autre de la valeur. Avec moins de 6 ventes comparables, cette mesure n’est pas possible : la fourchette reprend alors une marge fixe autour de la valeur, qui dépend du type de bien.",
] as const;

const RELIABLE_CRITERIA = [
  "au moins 4 ventes comparables, dont l’échantillon effectif atteint 3 ;",
  "des ventes de surface voisine (pas d’élargissement à tout le type de bien) ;",
  "des prix pas trop dispersés : l’écart entre le 25e et le 75e centile ne dépasse pas 75 % de la médiane ;",
  "toutes les années de données ont pu être lues ;",
  "la surface du bien n’est pas une estimation, et sa position n’est pas approximative.",
] as const;

const LIMITS = [
  "La DVF recense des prix de vente déclarés. Elle ignore l’état du bien, ses travaux, son occupation, la qualité de l’étage ou de l’exposition : l’estimation ne les corrige pas.",
  "La DVF est publiée avec un décalage (la base est renouvelée deux fois par an) : les ventes les plus récentes n’y figurent pas encore, et un quartier peu actif a peu de ventes à comparer.",
  "La DVF ne couvre pas l’Alsace, la Moselle ni Mayotte : les biens de ces territoires n’ont en principe pas d’écart avec le marché.",
  "La mise à prix n’est pas le prix d’adjudication : le prix final peut être très différent, et des frais s’y ajoutent. Un écart important ne dit pas ce que vous paierez.",
  "Une surface mal renseignée (un terrain pris pour la surface habitable, par exemple) fausse la valeur estimée et donc l’écart.",
  "L’estimation donne un ordre de grandeur, pas une expertise, et ne constitue ni un conseil juridique ni un conseil financier.",
] as const;

export default function Page() {
  return (
    <>
      <BreadcrumbJsonLd
        trail={[
          { name: "Comment est calculé l’écart avec le marché", path: MARKET_GAP_METHOD_PATH },
        ]}
      />
      <PageContent />
    </>
  );
}

function PageContent() {
  return (
    <PageShell
      eyebrow="Transparence"
      title="Comment est calculé l’écart avec le marché ?"
      description="Sur une fiche de vente, Immojudis compare la mise à prix à la valeur de marché estimée du bien. Voici d’où vient cette valeur, comment l’écart se calcule, quand il n’est pas affiché et ce qu’il ne dit pas."
      width="narrow"
    >
      <div className="grid gap-5">
        <Section id="formule" title="L’écart, en une formule">
          <p>
            L’écart compare la mise à prix de la vente à la valeur de marché estimée du bien. Il
            s’exprime en pourcentage de cette valeur, arrondi à l’unité :
          </p>
          <p className="rounded-lg bg-surface-muted p-3 font-semibold text-foreground">{FORMULA}</p>
          <p>
            Un écart positif signifie que la mise à prix est <strong>sous</strong> la valeur estimée
            ; un écart négatif, qu’elle est <strong>au-dessus</strong>. Il compare une mise à prix,
            c’est-à-dire un prix de départ, à une valeur de marché : ce n’est pas une promesse
            d’économie.
          </p>
        </Section>

        <Section id="source" title="D’où vient la valeur de marché">
          <p>
            La valeur vient de la base <strong>DVF</strong> (« demandes de valeurs foncières »), qui
            recense les ventes immobilières réalisées en France, publiée en données ouvertes par
            l’administration fiscale. Immojudis la lit à partir de copies normalisées de ces
            fichiers ou, à défaut, des fichiers publics de data.gouv.fr et de l’API ouverte du
            Cerema.
          </p>
          <p>
            L’aperçu de la fiche lit une estimation calculée à l’avance et mémorisée : l’afficher ne
            déclenche pas de nouveau calcul.
          </p>
        </Section>

        <Section id="comparables" title="Les ventes comparables : périmètre et période">
          <ol className="list-decimal space-y-2 pl-5">
            {COMPARABLE_STEPS.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <p>
            Quand un modèle statistique entraîné sur des ventes passées est actif pour ce type de
            bien, il est combiné à cette médiane et à cette fourchette, avec un poids qui dépend de
            la qualité des comparables.
          </p>
          <p>
            Quand l’estimation est jugée fiable, repose sur au moins{" "}
            {MARKET_JACKKNIFE_MIN_COMPARABLES} ventes comparables et ne combine aucun modèle
            statistique, la fourchette est construite pour contenir environ 8 prix de vente sur 10 :
            c’est un objectif de construction, pas une garantie. Elle situe des ventes comparables ;
            elle ne dit pas à quel prix ce bien se vendra. Cette proportion n’est pas encore
            vérifiée, sur des ventes mises de côté, pour la fourchette tirée des seules ventes
            comparables. Pour le modèle statistique, une porte d’activation mesure, sur les ventes
            les plus récentes mises de côté, la part qui tombe dans l’intervalle du modèle seul,
            avant combinaison avec les ventes comparables. Un modèle dont cette mesure manque ou
            reste sous {VALUATION_MODEL_MIN_COVERAGE_PCT} % n’est pas utilisé pour l’estimation. La
            fourchette combinée n’est pas encore vérifiée.
          </p>
        </Section>

        <Section id="fiabilite" title="Quand l’estimation est jugée fiable">
          <p>
            L’écart n’est affiché que pour une estimation jugée fiable. Elle l’est lorsque toutes
            ces conditions sont réunies :
          </p>
          <ul className="list-disc space-y-1 pl-5">
            {RELIABLE_CRITERIA.map((criterion) => (
              <li key={criterion}>{criterion}</li>
            ))}
          </ul>
          <p>
            Le rayon est élargi pas à pas (jusqu’à cinq rayons selon le type de bien) tant que
            l’estimation n’est pas fiable, puis tant qu’elle repose sur moins de{" "}
            {MARKET_WIDEN_UNTIL_COMPARABLES} ventes comparables, dans la limite de{" "}
            {MARKET_GAP_BAND_MAX_RADIUS_URBAN_APARTMENT_M.toLocaleString("fr-FR")} m pour un
            appartement en ville et de {MARKET_GAP_BAND_MAX_RADIUS_OTHER_M.toLocaleString("fr-FR")}{" "}
            m pour les autres biens. Quand il a été élargi, l’estimation l’indique.
          </p>
        </Section>

        <Section id="repli" title="Quand il y a trop peu de ventes">
          <p>
            Si, même avec le rayon le plus large, il n’y a pas assez de ventes comparables,
            Immojudis se replie sur des statistiques DVF agrégées : celles de la commune si elles
            reposent sur au moins {DVF_STATISTICS_MIN_SALES} ventes, sinon celles de
            l’intercommunalité si elles reposent sur au moins {DVF_STATISTICS_MIN_SALES} ventes.
            Celles du département ne sont jamais retenues. Quand la date de mise à jour de ces
            statistiques est connue, elle doit remonter à 24 mois au plus ; des statistiques sans
            date sont retenues. Il n’y a pas de repli pour un terrain.
          </p>
          <p>
            Ces statistiques ne donnent qu’une médiane, sans dispersion des prix : la fiche et le
            rapport PDF affichent cette médiane seule, avec son échelle et le nombre de ventes qui
            la fondent, et <strong>aucune fourchette</strong>. Par exemple : «{" "}
            {AGGREGATE_MEDIAN_EXAMPLE} »
          </p>
          <p>
            Si ni la commune ni l’intercommunalité n’atteint {DVF_STATISTICS_MIN_SALES} ventes, ces
            statistiques ne servent pas. Sans vente comparable ni statistique utilisable, aucun prix
            de marché n’est donné, et la fiche le dit : « {NO_MARKET_PRICE_SENTENCE} »
          </p>
          <p>
            Quand ces statistiques ne servent pas mais qu’il existe quelques ventes comparables,
            trop peu pour une estimation fiable, la valeur estimée en reste tirée, avec une
            fourchette qui s’étend d’au moins 28 % de part et d’autre de cette valeur, davantage
            quand la surface du bien est incertaine. La même fourchette d’au moins 28 % s’applique à
            toute estimation par ventes comparables qui n’est pas jugée fiable.
          </p>
          <p>
            Ces valeurs, de repli ou par ventes comparables non fiables, sont présentées comme{" "}
            <strong>indicatives et fragiles</strong>. Elles ne sont pas jugées fiables :{" "}
            <strong>aucun écart en pourcentage n’en est tiré</strong>, ni sur la fiche, ni dans les
            alertes, ni dans le rapport.
          </p>
        </Section>

        <Section id="garde-fou" title="Quand l’écart n’est pas affiché">
          <p>
            Un écart très éloigné de zéro peut venir d’une estimation fausse (surface erronée, vente
            d’une part seulement, type de bien mal qualifié). Par prudence, Immojudis n’affiche
            alors <strong>aucun pourcentage</strong>. La fiche signale un écart inhabituel et, quand
            elle en relève, liste des incohérences à vérifier dans les pièces de la vente (surface
            du titre, surface par pièce, surface impossible pour un logement) ; cette liste n’est
            pas exhaustive. La fiche donne aussi le prix au m² de la mise à prix quand la surface de
            référence de l’estimation est connue. Le rapport PDF donne seulement le prix au m² de la
            mise à prix, avec la mention « {MARKET_GAP_NOT_SIGNIFICANT_LABEL} ». Les seuils sont les
            suivants, par rapport à la valeur estimée :
          </p>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              mise à prix inférieure de plus de {MARKET_GAP_MAX_DISCOUNT_PCT} % à la valeur estimée
              (moins de {100 - MARKET_GAP_MAX_DISCOUNT_PCT} % de cette valeur) ;
            </li>
            <li>
              mise à prix supérieure de plus de {-MARKET_GAP_MIN_DISCOUNT_PCT} % à la valeur estimée
              (plus de {100 - MARKET_GAP_MIN_DISCOUNT_PCT} % de cette valeur).
            </li>
          </ul>
          <p>
            La fourchette de valeur reste affichée. Dans le rapport PDF, le prix au m² n’est donné
            que si la surface de référence de l’estimation est connue.
          </p>
          <p>
            La même plage s’applique dans les <strong>alertes</strong> : une vente dont l’écart la
            dépasse ne remplit jamais un critère d’écart minimal avec le marché et son résumé
            n’affiche aucun pourcentage. Elle s’applique aussi au facteur « Décote de départ » de la
            prévision de résultat de la fiche, qui indique alors seulement «{" "}
            {MARKET_GAP_NOT_SIGNIFICANT_LABEL} ».
          </p>
        </Section>

        <Section id="bandes" title="Le repère en trois bandes de la fiche publique">
          <p>
            Sans compte, la fiche d’une vente au tribunal ou chez le notaire peut afficher un repère
            en trois bandes, <strong>sans aucun chiffre</strong>. Il situe la mise à prix par
            rapport à la fourchette des ventes comparables (on écarte les 10 % de ventes comparables
            les moins chères et les 10 % les plus chères, puis on l’élargit comme indiqué plus
            haut), et non par rapport à la seule valeur centrale. La DVF est la base des ventes
            immobilières déclarées aux notaires :
          </p>
          <ul className="list-disc space-y-1 pl-5">
            <li>
              « {MARKET_GAP_BAND_LABELS.under} » : la mise à prix est sous le bas de la fourchette ;
            </li>
            <li>« {MARKET_GAP_BAND_LABELS.near} » : elle est dans la fourchette ;</li>
            <li>
              « {MARKET_GAP_BAND_LABELS.above} » : elle est au-dessus du haut de la fourchette.
            </li>
          </ul>
          <p>
            Aux enchères, la mise à prix est volontairement basse : le prix final est souvent bien
            supérieur. La fiche le rappelle à côté du repère.
          </p>
          <p>
            Le repère n’apparaît que si l’estimation est jugée fiable (critères ci-dessus) et passe
            une porte plus stricte : au moins {MARKET_JACKKNIFE_MIN_COMPARABLES} ventes comparables
            ({MARKET_NON_JACKKNIFE_MIN_COMPARABLES} quand la fourchette vient d’un modèle
            statistique plutôt que des ventes elles-mêmes), un échantillon effectif d’au moins{" "}
            {MARKET_GAP_BAND_MIN_EFFECTIVE_SAMPLE}, une fourchette dont la largeur (écart entre ses
            deux bornes, rapporté à la valeur centrale) ne dépasse pas{" "}
            {MARKET_GAP_BAND_MAX_INTERVAL_WIDTH_PCT} % de la valeur estimée, et des ventes
            comparables cherchées dans un rayon d’au plus{" "}
            {MARKET_GAP_BAND_MAX_RADIUS_URBAN_APARTMENT_M.toLocaleString("fr-FR")} m pour un
            appartement en ville, {MARKET_GAP_BAND_MAX_RADIUS_OTHER_M.toLocaleString("fr-FR")} m
            pour les autres biens. Lorsque l’estimation est combinée à un modèle statistique, ce
            modèle doit toujours être actif. Les seuils de la section précédente s’appliquent aussi
            : au-delà, aucun repère n’est donné. Une cession de l’État, dont le prix est un prix
            publié, n’a pas de repère.
          </p>
          <p>
            Pour un bien occupé, loué ou occupé par son propriétaire, la fiche n’affiche aucune
            bande : les ventes comparables sont surtout des biens libres, et la comparaison n’est
            pas pertinente. Elle dit « {MARKET_GAP_BAND_LABELS.occupied} ». Il en va de même quand
            l’occupation n’est pas connue, ce qui est fréquent dans les annonces : rien ne dit alors
            que le bien est libre, et la fiche dit « {MARKET_GAP_BAND_LABELS.occupancy_unknown} ».
            Seul un bien indiqué libre reçoit une bande. « {MARKET_GAP_BAND_LABELS.partial_rights} »
            s’affiche à la place de la bande quand l’annonce cite l’un de ces droits.
          </p>
          <p>
            Quand l’estimation n’est pas assez fiable, la fiche en donne la raison : « surface du
            bien inconnue », « type de bien non pris en charge » ou «{" "}
            {MARKET_GAP_BAND_LABELS.insufficient} » ; tant que l’estimation n’est pas calculée, elle
            ne dit rien.
          </p>
          <p>
            Avec un compte gratuit, la fiche donne aussi un niveau d’écart, sans chiffre. Le
            pourcentage, la valeur estimée et la fourchette s’affichent pour la vente débloquée avec
            le compte gratuit (une vente en tout) et pour toutes les ventes avec l’offre Analyse. Ce
            repère est indicatif : la mise à prix est un prix de départ, et il ne remplace ni une
            visite ni l’avis d’un professionnel.
          </p>
        </Section>

        <Section id="limites" title="Les limites à garder en tête">
          <ul className="list-disc space-y-2 pl-5">
            {LIMITS.map((limit) => (
              <li key={limit}>{limit}</li>
            ))}
          </ul>
        </Section>

        <Card as="section" aria-labelledby="pour-aller-plus-loin" className="bg-surface-muted">
          <h2 id="pour-aller-plus-loin" className="font-display text-2xl font-semibold">
            Pour aller plus loin
          </h2>
          <ul className="mt-3 list-disc space-y-1 pl-5 text-ink-soft">
            <li>
              <Link
                href="/classement-des-annonces"
                className="font-semibold text-gold-text underline"
              >
                Comment sont classées les annonces
              </Link>
            </li>
            <li>
              <Link
                href="/simulateur-frais-encheres"
                className="font-semibold text-gold-text underline"
              >
                Le simulateur de frais d’enchères
              </Link>
            </li>
            <li>
              <Link href={OBSERVATORY_PATH} className="font-semibold text-gold-text underline">
                L’{OBSERVATORY_TITLE} : l’écart de prix mesuré sur onze ans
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
  );
}

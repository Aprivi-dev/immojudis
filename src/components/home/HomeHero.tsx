import Link from "next/link";
import type { ReactNode } from "react";
import { feeRegimeKeysForVenue, type FeeRegimeKey } from "@/lib/fee-regime-open";
import { formatNumber, formatNumericDate, formatPrice } from "@/lib/format";
import type { HomeCatalogueSummary } from "@/lib/home-catalogue-summary.server";
import { notaryAndStatePilotsEnabled } from "@/lib/sale-types";
import { DOT_COLORS, valueTones, type DotTone, type HeroFigureName } from "./hero-figures";
import type { HomeExample } from "./home-example";
import { HomeHeroActions } from "./HomeActions";
import { HomeHeroStage } from "./HomeHeroStage";
import { HomePainting } from "./HomePainting";
import styles from "./HomePage.module.css";
import scenes from "./HomeScenes.module.css";
import { JusticeAtWork } from "./JusticeAtWork";

/**
 * « 1 753 ventes à venir dans 88 départements. Données collectées le 15/10/2026. » ; un chiffre
 * inconnu n'est pas cité. La date est celle de la dernière collecte réussie, pas celle d'une
 * modification d'annonce : la ligne ne dit pas que les ventes ont « été mises à jour ».
 */
export function catalogueSummaryLine(
  { count, verifiedAt }: HomeCatalogueSummary,
  departments: number | null,
): string {
  const sales = `${formatNumber(count)} vente${count > 1 ? "s" : ""} à venir`;
  const places = departments
    ? ` dans ${formatNumber(departments)} département${departments > 1 ? "s" : ""}`
    : "";
  const date = formatNumericDate(verifiedAt, "");
  return `${sales}${places}.${date ? ` Données collectées le ${date}.` : ""}`;
}

/** Un temps du premier écran : le titre s'efface, un nouveau texte prend sa place, à côté d'une figure. */
function Beat({
  title,
  figure,
  children,
}: {
  title: string;
  figure: HeroFigureName;
  children: ReactNode;
}) {
  return (
    <div className={scenes.beat} data-hero="beat" data-figure={figure}>
      <h2>{title}</h2>
      {children}
    </div>
  );
}

/** Une liste à trois colonnes : la couleur des points, ce qu'ils disent, d'où cela vient. */
function DotList({
  items,
}: {
  items: ReadonlyArray<{ tone: DotTone; label: string; value: string }>;
}) {
  return (
    <ul className={scenes.dotList}>
      {items.map(({ tone, label, value }) => (
        <li key={label}>
          <i
            aria-hidden
            style={
              tone === "margin"
                ? { border: `2px solid var(${DOT_COLORS.margin})` }
                : { background: `var(${DOT_COLORS[tone]})` }
            }
          />
          <span>{label}</span>
          <span>{value}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Premier écran : « Jusqu'où enchérir ? ». La Justice travaille sur son
 * ordinateur ; les points de son écran forment la question, puis la réponse, en quatre temps : elle
 * cherche, elle lit, elle calcule, vous décidez. L'exemple est celui de `/annonce-exemple`.
 */
export function HomeHero({
  example,
  summary = null,
  departments = null,
  openFeeRegimes,
}: {
  example: HomeExample;
  summary?: HomeCatalogueSummary | null;
  departments?: number | null;
  /** Régimes dont le plafond est ouvert (`CEILING_FEE_REGIMES_OPEN`) ; absent : ceux par défaut. */
  openFeeRegimes?: readonly FeeRegimeKey[];
}) {
  const { ceiling, works, holding, fees, safetyMargin, notch } = example;
  const points = valueTones(example);
  const allSellers = notaryAndStatePilotsEnabled();
  // Le plafond existe pour le tribunal et, quand son régime est ouvert, pour la vente notariale ;
  // jamais pour les ventes de l'État.
  const notaryCeiling = feeRegimeKeysForVenue("notary", openFeeRegimes).length > 0;
  return (
    <HomeHeroStage example={example}>
      <div className={scenes.opening} data-hero="opening">
        <h1 id="home-title" className={scenes.title}>
          Jusqu’où
          <br />
          <span className={scenes.titleSecond}>enchérir</span>
          <span className={scenes.mark} data-hero="mark">
            &nbsp;?
          </span>
        </h1>
        <p className={scenes.lead}>
          Immojudis réunit les ventes immobilières des tribunaux
          {allSellers ? ", des notaires et de l’État" : ""}, lit les pièces publiées et calcule, au
          tribunal{notaryCeiling ? " comme chez le notaire" : ""}, l’enchère à ne pas dépasser.
        </p>
        <HomeHeroActions />
      </div>
      <div className={scenes.painting} data-hero="painting">
        <HomePainting
          name="justice"
          alt="Peinture : la Justice, assise de profil, travaille sur un ordinateur portable ; une balance est posée près d’elle."
          sizes="(max-width: 860px) 165vw, 69vw"
          eager
        />
        <JusticeAtWork />
      </div>
      <Beat title="Elle cherche." figure="france">
        <p>
          {allSellers
            ? "Les ventes des tribunaux judiciaires, des notaires et de l’État, réunies sur une seule carte."
            : "Les ventes des tribunaux judiciaires, réunies sur une seule carte."}
        </p>
        {summary ? (
          <p className={styles.note}>{catalogueSummaryLine(summary, departments)}</p>
        ) : null}
      </Beat>
      <Beat title="Elle lit." figure="page">
        <p>
          Cahier des conditions de vente, procès-verbal, diagnostics&nbsp;: chaque information garde
          sa pièce et sa page.
        </p>
        <DotList items={exampleReadings(example)} />
        <p className={styles.note}>Exemple fictif à {example.city}.</p>
      </Beat>
      <Beat title="Elle calcule." figure="value">
        <p>
          Un point vaut {formatPrice(notch)}. Le bien en vaut {points.length}. Travaux, charges,
          frais et marge en retirent {points.filter((tone) => tone !== "ink").length}.
        </p>
        <DotList
          items={[
            { tone: "works", label: "Travaux et imprévus", value: formatPrice(works) },
            { tone: "holding", label: "Libération et charges", value: formatPrice(holding) },
            { tone: "fees", label: "Frais de la vente", value: formatPrice(fees) },
            { tone: "margin", label: "Marge de sécurité", value: formatPrice(safetyMargin) },
          ]}
        />
        <p className={styles.note}>
          Exemple fictif, points arrondis au millier d’euros. Chaque hypothèse se modifie.
        </p>
      </Beat>
      <Beat title="Vous décidez." figure="ceiling">
        <p>Dans cet exemple, l’enchère s’arrête à</p>
        <strong className={`${styles.display} ${scenes.bigAmount}`}>{formatPrice(ceiling)}</strong>
        <p>
          Immojudis n’est ni un tribunal ni un avocat. Le calcul vous éclaire, la décision reste la
          vôtre.
        </p>
        <div className={styles.actions}>
          <Link href="/annonce-exemple" prefetch={false} className={styles.button}>
            Voir l’exemple complet
          </Link>
        </div>
      </Beat>
    </HomeHeroStage>
  );
}

/**
 * Trois informations de l'exemple avec leur pièce et leur page, telles que `/annonce-exemple` les
 * source (`HomeHero.test.tsx` le vérifie).
 */
export function exampleReadings({ startingPrice, surfaceM2 }: HomeExample) {
  return [
    { tone: "holding", label: `Mise à prix ${formatPrice(startingPrice)}`, value: "Cahier, p. 1" },
    { tone: "holding", label: `${surfaceM2}\u00a0m² Carrez`, value: "Procès-verbal, p. 3" },
    { tone: "holding", label: "Bien occupé", value: "Procès-verbal, p. 3" },
  ] as const;
}

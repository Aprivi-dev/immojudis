import LockKeyhole from "lucide-react/dist/esm/icons/lock-keyhole.js";
import Link from "next/link";
import { PointStrip } from "@/components/PointStrip";
import { useLaunchOffer } from "@/hooks/use-launch-offer";
import {
  BUDGET_STEP_LABEL,
  feesStepLabelFor,
  SAFETY_MARGIN_STEP_LABEL,
  VALUE_STEP_LABEL,
} from "@/lib/ceiling-step-labels";
import { ceilingTermsFor } from "@/lib/fee-regime-labels";
import type { FeeRegimeKey } from "@/lib/fee-regime-open";
import { formatPrice } from "@/lib/format";
import { pointLegend, pointValueFor } from "@/lib/point-grid";
import { LAUNCH_OFFER_LABEL } from "@/lib/launch-offer-labels";
import type { PublicStartingPriceFees } from "@/lib/public-starting-price-fees";
import styles from "./SalePublicPreview.module.css";

/**
 * Une ligne du calcul de la fiche publique. `public` : la valeur est connue de tous (mise à prix, frais du
 * barème à la mise à prix) et affichée, avec ses hypothèses s'il y en a. `reserved` : la ligne est nommée,
 * sans valeur ; le type n'a pas de champ pour la porter, rien ne peut partir dans le HTML.
 */
export type PublicCascadeLine =
  /** `amount` : le montant dessiné en points ; absent quand il n'est pas publié. */
  | { label: string; status: "public"; value: string; amount?: number; hypotheses?: string }
  | { label: string; status: "reserved" };

const COMPARABLES_LABEL = "Ventes comparables du secteur";

/**
 * Les hypothèses comptées dans les frais à la mise à prix (frais préalables, honoraires de l'avocat
 * enchérisseur), telles que le serveur les a retenues : seulement celles que le régime compte. Aucune :
 * pas de phrase (vente notariale).
 */
function feeHypothesesText({
  preliminaryFees,
  lawyerFees,
}: PublicStartingPriceFees): string | null {
  const parts = [
    preliminaryFees > 0 ? `${formatPrice(preliminaryFees)} de frais préalables` : null,
    lawyerFees > 0 ? `${formatPrice(lawyerFees)} d’honoraires` : null,
  ].filter((part) => part != null);
  return parts.length > 0
    ? `dont ${parts.join(" et ")} supposés ; le montant réel figure dans le cahier des conditions de vente.`
    : null;
}

/**
 * Les lignes du calcul que la fiche publique montre au visiteur.
 *  - Vente dont le plafond est promis (régime de frais ouvert) : la mise à prix et les frais du barème à la mise
 *    à prix, remplis ; puis les lignes toujours présentes du calcul de l'enchère plafond (`buildSteps` de
 *    `bid-ceiling-engine.ts`, projet « habiter » par défaut), nommées sans valeur : la valeur estimée (réservée à
 *    l'offre Analyse et à une vente débloquée depuis le 15/11/2026), les ventes comparables qui la fondent, et
 *    tout ce qui en découle. Les lignes qui n'existent que selon l'occupation ou les choix du compte (bien loué,
 *    travaux, libération, portage) ne sont pas listées : leur seule présence dirait l'occupation, réservée au
 *    compte.
 *  - Sans plafond (vente domaniale, régime fermé) : les lignes de l'analyse, nommées sans valeur.
 * Aucune valeur réservée n'est lue ici : la fonction ne reçoit que des données publiques.
 */
export function publicCeilingCascadeLines({
  startingPrice,
  feeRegimeKeys,
  startingPriceFees,
}: {
  startingPrice: number | null;
  /** Régimes de frais possibles de la vente (`feeRegimeKeysForVenue`) ; vide : aucun plafond promis. */
  feeRegimeKeys: readonly FeeRegimeKey[];
  /** Calculés par le serveur (`publicStartingPriceFees`) ; absents : régime inconnu, ligne non chiffrée. */
  startingPriceFees: PublicStartingPriceFees | null;
}): PublicCascadeLine[] {
  const value: PublicCascadeLine = { label: VALUE_STEP_LABEL, status: "reserved" };
  const ceilingTerms = ceilingTermsFor(feeRegimeKeys);
  // Le régime connu du serveur ; sinon celui des régimes possibles (vente notariale au mode illisible :
  // « Frais de la vente ou de l’opération »).
  const feesLabel = startingPriceFees?.stepLabel ?? feesStepLabelFor(feeRegimeKeys);
  if (!ceilingTerms || !feesLabel) {
    return [
      value,
      ...(startingPrice != null
        ? [{ label: "Écart chiffré avec la mise à prix", status: "reserved" } as const]
        : []),
      { label: COMPARABLES_LABEL, status: "reserved" },
    ];
  }
  const hypotheses = startingPriceFees ? feeHypothesesText(startingPriceFees) : null;
  return [
    {
      label: "Mise à prix",
      status: "public",
      ...(startingPrice != null
        ? { value: formatPrice(startingPrice), amount: startingPrice }
        : { value: "À confirmer" }),
    },
    ...(startingPriceFees
      ? [
          {
            label: `${feesLabel} estimés à la mise à prix`,
            status: "public",
            value: formatPrice(startingPriceFees.amount),
            amount: startingPriceFees.amount,
            ...(hypotheses ? { hypotheses } : {}),
          } as const,
        ]
      : []),
    value,
    { label: COMPARABLES_LABEL, status: "reserved" },
    { label: SAFETY_MARGIN_STEP_LABEL, status: "reserved" },
    { label: BUDGET_STEP_LABEL, status: "reserved" },
    { label: feesLabel, status: "reserved" },
    { label: ceilingTerms.ceilingSimulationLabel, status: "reserved" },
  ];
}

/**
 * Ce qui ouvre une ligne réservée. Pendant l'essai à l'inscription, ce que l'offre Analyse ouvre l'est aussi
 * pendant les 7 jours d'essai ; tant que l'état n'est pas lu, une mention qui ne promet rien.
 */
function ReservedTier() {
  const { active, pending } = useLaunchOffer();
  const text = pending
    ? "Selon votre compte"
    : active
      ? LAUNCH_OFFER_LABEL
      : "Offre Analyse, ou une vente débloquée";
  // Décor : le texte masqué de chaque ligne dit déjà ce qui débloque la valeur.
  return (
    <p className={styles.reservedTier} aria-hidden>
      <LockKeyhole className="h-4 w-4" />
      {text}
    </p>
  );
}

/** Trois rangées de points par montant ; cent points au plus tiennent sur un petit écran. */
const CASCADE_GRID = { rows: 3, size: 7, gap: 3 };
const CASCADE_MAX_POINTS = 100;

/**
 * Le calcul en cascade de la fiche publique : les lignes publiques avec leur valeur, en points à
 * compter, puis les lignes réservées nommées, sans chiffre inventé (la même rangée de points vides pour
 * toutes). Seul lien : le simulateur de frais, sous les hypothèses des frais ; l'invitation au compte est
 * celle du haut de la fiche, puis la barre du bas.
 */
export function SalePublicCeilingCascade({ lines }: { lines: readonly PublicCascadeLine[] }) {
  const shown = lines.filter((line) => line.status === "public");
  const reserved = lines.filter((line) => line.status === "reserved");
  const highest = Math.max(0, ...shown.map((line) => line.amount ?? 0));
  const pointValue = pointValueFor(highest, CASCADE_MAX_POINTS);
  return (
    <>
      {shown.length > 0 ? (
        <dl className={styles.cascade}>
          {shown.map((line, index) => (
            <div key={line.label} className={styles.cascadeRow} data-cascade-line="public">
              <dt>{line.label}</dt>
              <dd>
                {line.amount ? (
                  <PointStrip
                    grid={CASCADE_GRID}
                    segments={[
                      {
                        points: line.amount / pointValue,
                        className: index > 0 ? "text-gold-light" : undefined,
                      },
                    ]}
                  />
                ) : null}
                <span className={styles.cascadeValue}>{line.value}</span>
                {line.hypotheses ? (
                  <span className={styles.cascadeHypotheses}>
                    {line.hypotheses}{" "}
                    <Link href="/simulateur-frais-encheres">Simulateur de frais</Link>
                  </span>
                ) : null}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {highest > 0 ? <p className={styles.cascadeLegend}>{pointLegend(pointValue)}</p> : null}
      <ReservedTier />
      <dl className={styles.cascade}>
        {reserved.map((line, index) => (
          <div
            key={line.label}
            className={`${styles.cascadeRow} ${
              shown.length > 0 && index === reserved.length - 1 ? styles.ceiling : ""
            }`}
            data-cascade-line="reserved"
          >
            <dt>{line.label}</dt>
            <dd>
              <span className={styles.hollow} aria-hidden />
              <span className="sr-only">
                Valeur masquée, visible avec l’offre Analyse, ou avec un déblocage
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </>
  );
}

import LockKeyhole from "lucide-react/dist/esm/icons/lock-keyhole.js";
import { useLaunchOffer } from "@/hooks/use-launch-offer";
import type { FeeRegimeTerms } from "@/lib/fee-regime-labels";
import { formatPrice } from "@/lib/format";
import { LAUNCH_OFFER_LABEL } from "@/lib/launch-offer-labels";
import type { PublicStartingPriceFees } from "@/lib/public-starting-price-fees";
import styles from "./SalePublicPreview.module.css";

/**
 * Une ligne du calcul de la fiche publique. `public` : la valeur est connue de tous (mise à prix, frais du
 * barème à la mise à prix) et affichée. `reserved` : la ligne est nommée, sans valeur ; le type n'a pas de
 * champ pour la porter, rien ne peut partir dans le HTML.
 */
export type PublicCascadeLine =
  | { label: string; status: "public"; value: string }
  | { label: string; status: "reserved" };

/**
 * Les lignes du calcul que la fiche publique montre au visiteur.
 *  - Vente dont le plafond est promis (régime de frais ouvert) : la mise à prix et les frais du barème à la mise
 *    à prix, remplis ; puis les lignes toujours présentes du calcul de l'enchère plafond (`buildSteps` de
 *    `bid-ceiling-engine.ts`, projet « habiter » par défaut), nommées sans valeur : la valeur estimée (réservée à
 *    l'offre Analyse et à une vente débloquée depuis le 15/11/2026) et tout ce qui en découle. Les lignes qui
 *    n'existent que selon l'occupation ou les choix du compte (bien loué, travaux, libération, portage) ne sont
 *    pas listées : leur seule présence dirait l'occupation, réservée au compte.
 *  - Sans plafond (vente domaniale, régime fermé) : les lignes de l'analyse, nommées sans valeur.
 * Aucune valeur réservée n'est lue ici : la fonction ne reçoit que des données publiques.
 */
export function publicCeilingCascadeLines({
  startingPrice,
  ceilingTerms,
  startingPriceFees,
}: {
  startingPrice: number | null;
  /** Termes du plafond promis par la fiche (`ceilingTermsFor`) ; `null` : aucun plafond promis. */
  ceilingTerms: Pick<FeeRegimeTerms, "ceilingSimulationLabel"> | null;
  /** Calculés par le serveur (`publicStartingPriceFees`) ; absents : régime inconnu, ligne non chiffrée. */
  startingPriceFees: PublicStartingPriceFees | null;
}): PublicCascadeLine[] {
  const value: PublicCascadeLine = { label: "Valeur estimée du bien", status: "reserved" };
  if (!ceilingTerms) {
    return [
      value,
      ...(startingPrice != null
        ? [{ label: "Écart chiffré avec la mise à prix", status: "reserved" } as const]
        : []),
      { label: "Ventes comparables du secteur", status: "reserved" },
    ];
  }
  const feesLabel = startingPriceFees?.stepLabel ?? "Frais de la vente";
  return [
    {
      label: "Mise à prix",
      status: "public",
      value: startingPrice != null ? formatPrice(startingPrice) : "À confirmer",
    },
    ...(startingPriceFees
      ? [
          {
            label: `${feesLabel} estimés à la mise à prix`,
            status: "public",
            value: formatPrice(startingPriceFees.amount),
          } as const,
        ]
      : []),
    value,
    { label: "Marge de sécurité", status: "reserved" },
    { label: "Coût total maximal", status: "reserved" },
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
  // Décor : le texte masqué de la ligne dit déjà ce qui débloque la valeur.
  return (
    <span className={styles.teaserTier} aria-hidden>
      {text}
    </span>
  );
}

/**
 * Le calcul en cascade de la fiche publique : les lignes publiques avec leur valeur, les lignes réservées
 * nommées, sans barre ni chiffre inventé. Aucun lien ici : l'invitation au compte est celle de la fiche de
 * vente (panneau collant sur ordinateur, barre du bas sur mobile).
 */
export function SalePublicCeilingCascade({ lines }: { lines: readonly PublicCascadeLine[] }) {
  return (
    <dl className={styles.teaser}>
      {lines.map((line) => (
        <div key={line.label} className={styles.teaserRow} data-cascade-line={line.status}>
          <dt>
            {line.status === "reserved" ? <LockKeyhole aria-hidden /> : null}
            {line.label}
          </dt>
          <dd>
            {line.status === "public" ? (
              <span className={styles.cascadeValue}>{line.value}</span>
            ) : (
              <>
                <span className="sr-only">
                  Valeur masquée, visible avec l’offre Analyse, ou avec un déblocage
                </span>
                <ReservedTier />
              </>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

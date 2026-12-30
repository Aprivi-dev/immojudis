"use client";

import { Terme } from "@/components/ceiling/Terme";
import type { SaleProcedurePresentation } from "@/lib/sale-procedure";
import styles from "./SalePublicPreview.module.css";

/** Ce que la frise lit de la procédure (la fiche publique n'en reçoit qu'une partie). */
type SaleStepsProcedure = Pick<SaleProcedurePresentation, "venueType" | "lawyerRequired">;

/**
 * Frise « La vente » : avant, le jour même, après. Des étapes de procédure, propres au type de vente,
 * jamais une donnée de la vente qui n'est pas publiée.
 */
function timelineSteps(procedure: SaleStepsProcedure): { before: string; after: string } {
  switch (procedure.venueType) {
    case "tribunal":
      return {
        before:
          procedure.lawyerRequired === true
            ? "Consulter le dossier et choisir un avocat pour porter votre enchère"
            : "Consulter le dossier et les conditions pour enchérir",
        after: "Délai de surenchère de dix jours, puis paiement du prix et des frais",
      };
    case "notary":
      return {
        before: "Consulter le dossier et les modalités de participation",
        after: "Signature de l’acte, paiement du prix et des frais selon le dossier",
      };
    case "state":
      return {
        before: "Consulter l’annonce officielle et ses conditions",
        after: "Suite de la cession selon les conditions du service vendeur",
      };
    default:
      return {
        before: "Consulter le dossier officiel et ses conditions",
        after: "Suite de la vente selon le dossier officiel",
      };
  }
}

/**
 * Un mot du métier prend sa définition (`Terme`) : « adjudication » dans le texte de `VENUE_COPY`,
 * « surenchère » dans la frise (repasse n° 26). Le texte reste une chaîne brute.
 */
function withTerm(text: string, word: string, terme: "adjudication" | "surenchere") {
  const index = text.indexOf(word);
  if (index < 0) return text;
  return (
    <>
      {text.slice(0, index)}
      <Terme terme={terme}>{word}</Terme>
      {text.slice(index + word.length)}
    </>
  );
}

/**
 * Section « La vente » de la fiche publique : la frise en trois étapes (avant, jour de la vente mis
 * en avant, après), puis le déroulement propre au type de vente. Chargée à part (`SalePublicPreview`),
 * rendue par le serveur.
 */
export function SalePublicSaleSteps({
  procedure,
  hearingLabel,
  venueSentence,
  explanation,
}: {
  procedure: SaleStepsProcedure;
  /** Date et heure de la vente, ou « Date à confirmer ». */
  hearingLabel: string;
  /** « Vente au tribunal », « Vente chez le notaire »… */
  venueSentence: string;
  /** Le déroulement propre au type de vente (`publicSaleVenueCopy`). */
  explanation: string;
}) {
  const steps = timelineSteps(procedure);
  return (
    <>
      <p className={styles.procedureText}>
        {withTerm(explanation, "adjudication", "adjudication")}
      </p>
      <ol className={styles.steps} aria-label="Déroulement de la vente">
        <li>
          <small>Avant la vente</small>
          <p>{steps.before}</p>
        </li>
        <li className={styles.stepNow}>
          <small>{hearingLabel}</small>
          <p>{venueSentence}</p>
        </li>
        <li>
          <small>Après la vente</small>
          <p>{withTerm(steps.after, "surenchère", "surenchere")}</p>
        </li>
      </ol>
    </>
  );
}

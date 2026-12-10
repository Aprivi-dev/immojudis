import styles from "./DossierInsights.module.css";

/**
 * Ce qu'un bloc de lecture par IA de la fiche montre quand son appel échoue, quelle qu'en soit la
 * cause (délai, fournisseur, réponse illisible) : un message neutre et « Réessayer ». Les causes ne
 * se distinguent qu'au journal du serveur.
 */
export function DossierAiUnavailable({
  onRetry,
  retrying,
}: {
  onRetry: () => void;
  retrying: boolean;
}) {
  return (
    <>
      <p role="alert" className={styles.lead}>
        Cette analyse automatique est momentanément indisponible. Les informations de l’annonce et
        les pièces restent consultables.
      </p>
      <button type="button" className={styles.stateAction} onClick={onRetry} disabled={retrying}>
        Réessayer
      </button>
    </>
  );
}

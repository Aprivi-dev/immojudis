import styles from "./DossierInsights.module.css";

/**
 * Ce que montre un bloc de lecture par IA de la fiche en panne, quelle qu'en soit la cause (délai,
 * fournisseur, réponse illisible) : un message neutre et « Réessayer ». Les causes ne se distinguent
 * qu'au journal du serveur.
 *
 * Pendant un nouvel essai, la zone d'état dit « Nouvel essai… » et le message est retiré : s'il
 * revient (nouvel échec), il est annoncé de nouveau. Le bouton reste à sa place, inactif
 * (`aria-disabled`, pas `disabled`, qui lui ferait perdre le focus).
 */
export function DossierAiUnavailable({
  onRetry,
  retrying,
  hint,
}: {
  onRetry: () => void;
  retrying: boolean;
  /** Quand un nouvel essai a une chance d'aboutir, si c'est connu. */
  hint?: string | null;
}) {
  return (
    <>
      <p role="status" className={styles.lead}>
        {retrying ? "Nouvel essai…" : null}
      </p>
      {retrying ? null : (
        <p role="alert" className={styles.lead}>
          Cette analyse automatique est momentanément indisponible. Les informations de l’annonce et
          les pièces restent consultables.{hint ? ` ${hint}` : null}
        </p>
      )}
      <button
        type="button"
        className={styles.stateAction}
        aria-disabled={retrying || undefined}
        onClick={() => {
          if (!retrying) onRetry();
        }}
      >
        Réessayer
      </button>
    </>
  );
}

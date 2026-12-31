/**
 * Prestataire d'IA qui lit les réponses reçues par l'agent d'information (art. 14(1)(e) RGPD).
 *
 * La lecture des réponses et pièces (texte, PDF, photos) est faite par le pipeline Python
 * (`services/data-pipeline/src/enrichment/llm_client.py`, `create_llm_client`) ; aucun appel au
 * modèle n'est fait par l'application. Le pied de chaque message nomme ce prestataire, et l'envoi
 * enregistre son identifiant : le pipeline ne lit pas la réponse à un message qui en nommait un
 * autre. En changer demande de changer aussi la politique de confidentialité et le registre.
 */
export type InformationAgentAiProvider = {
  /** Identifiant enregistré avec le message envoyé, le même que celui du pipeline. */
  id: string;
  /** Nom du prestataire tel qu'il apparaît dans le pied du message. */
  name: string;
  /**
   * Précision affichée entre parenthèses après le nom, pour l'information sur les transferts : entité et
   * pays du cocontractant, puis lieu de stockage des données s'il diffère.
   */
  country: string;
};

// Cocontractant Anthropic Ireland, Limited, données stockées aux États-Unis ; le lieu de traitement n'est
// pas fixé (politique de confidentialité).
export const INFORMATION_AGENT_AI_PROVIDER: InformationAgentAiProvider = {
  id: "anthropic",
  name: "Anthropic",
  country: "Anthropic Ireland, Limited, Irlande ; données stockées aux États-Unis",
};

/**
 * Repère posé dans le corps gardé devant une réponse écrite dans notre message cité : il dit à quelle question elle
 * répond. Posé par `own-message.ts` ; lu par les règles (`fact-extraction.ts`) et par `legal-notice.ts`.
 */
export const ANSWER_MARKER_RE = /^\[(?:Sous notre question : ([^\]\n]+)|Dans notre message)\]$/gmu;

export function answerMarker(questionLabel: string | null): string {
  return questionLabel ? `[Sous notre question : ${questionLabel}]` : "[Dans notre message]";
}

/** Texte ajouté ou modifié dans notre message, hors de toute question : il peut être une réserve sur notre envoi. */
export function hasTextInsideOwnMessage(bodyText: string): boolean {
  return bodyText.split("\n").includes(answerMarker(null));
}

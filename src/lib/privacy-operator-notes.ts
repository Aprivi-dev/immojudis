/** Longueur du journal opérateur d'une demande, bornée aussi par la base. */
export const MAX_OPERATOR_NOTES_LENGTH = 8000;

/** Ajoute une ligne au journal opérateur ; s'il est plein, sa fin cède la place à la nouvelle ligne. */
export function withOperatorNote(notes: string | null, line: string): string {
  if (!notes) return line.slice(0, MAX_OPERATOR_NOTES_LENGTH);
  const kept = notes.slice(0, Math.max(0, MAX_OPERATOR_NOTES_LENGTH - line.length - 1));
  return `${kept}\n${line}`.slice(0, MAX_OPERATOR_NOTES_LENGTH);
}

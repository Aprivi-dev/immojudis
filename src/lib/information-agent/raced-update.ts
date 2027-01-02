/**
 * Recommence une lecture suivie d'écritures conditionnées au même `updated_at`, tant qu'une autre écriture l'a devancée.
 * `pass` rend vrai si une de ses écritures n'a modifié aucune ligne ; il relit tout à chaque passage.
 */
export async function retryRacedUpdate(pass: () => Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (!(await pass())) return;
  }
  throw new Error("Update abandoned: the row kept changing");
}

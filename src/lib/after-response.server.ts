import "server-only";
import { after } from "next/server";

/**
 * Lance `task` sans retarder ni faire échouer l'appelant : dans une requête, une fois la réponse
 * envoyée (`after()` de `next/server`) ; ailleurs (scripts, tests), `after()` lève et la tâche part
 * tout de suite, sans être attendue. La tâche traite et journalise ses propres échecs : rien ici ne
 * les rattrape.
 */
export function runAfterResponse(task: () => Promise<void>): void {
  try {
    after(task);
  } catch {
    // Hors d'une requête, `after()` lève : la tâche part tout de suite, toujours sans être attendue.
    void task();
  }
}

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Sous un `loading.tsx`, React sort le contenu d'une page de plus de 12,8 ko de sa place et le pose
// dans un `<div hidden>` en fin de HTML, qu'un script remet en place. Un lecteur sans JavaScript (la
// plupart des assistants IA) voit alors le squelette de chargement à la place du catalogue ou de la
// fiche. Ces deux segments n'ont donc pas de `loading.tsx` (voir `src/app/sales/[id]/page.tsx`).
describe("catalogue et fiche de vente : pas de frontière de chargement", () => {
  it.each(["src/app/sales/loading.tsx", "src/app/sales/[id]/loading.tsx", "src/app/loading.tsx"])(
    "%s n'existe pas",
    (path) => {
      expect(existsSync(resolve(process.cwd(), path))).toBe(false);
    },
  );
});

import { globSync } from "node:fs";
import { expect, it } from "vitest";

// Sous un `loading.tsx`, React sort le contenu d'une page de plus de 12,8 ko de sa place et le pose
// dans un `<div hidden>` en fin de HTML, qu'un script remet en place. Un lecteur sans JavaScript (la
// plupart des assistants IA) voit alors le squelette de chargement à la place du contenu (voir
// `src/app/sales/[id]/page.tsx`). Et sur une page rendue à la demande, un `notFound()` sous cette
// frontière répond 200 au lieu de 404. Un `loading.tsx` ne s'ajoute donc qu'ici, avec sa raison.
const JUSTIFIED: Record<string, string> = {
  "src/app/login/loading.tsx":
    "page hors index ; `useSearchParams()` y exige une frontière Suspense (`PageLoadingSkeleton`)",
  "src/app/properties/[id]/loading.tsx":
    "démonstration fermée par défaut (`ENABLE_PROPERTY_DEMO`) : `next.config.ts` renvoie vers `/annonce-exemple`",
};

it("aucune page de l'application n'a de frontière de chargement, sauf exception justifiée", () => {
  const found = globSync("src/app/**/loading.{js,jsx,ts,tsx}", { cwd: process.cwd() });
  expect(found.sort()).toEqual(Object.keys(JUSTIFIED).sort());
});

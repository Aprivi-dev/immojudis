"use client";

import type { ReactNode } from "react";
import { LoadBoundary } from "@/components/ui/load-boundary";
import { Button } from "@/components/ui/primitives";

/** « Le bloc « A » … », ou « Les blocs « A », « B » et « C » … » quand un module en rend plusieurs. */
function failureMessage(titles: readonly string[]) {
  const quoted = titles.map((title) => `« ${title} »`);
  if (quoted.length === 1) return `Le bloc ${quoted[0]} n’a pas pu être chargé.`;
  return `Les blocs ${quoted.slice(0, -1).join(", ")} et ${quoted.at(-1)} n’ont pas pu être chargés.`;
}

/**
 * Limite d'erreur d'un bloc de la fiche chargé à la demande : si son module ne se télécharge pas
 * (réseau coupé) ou si le bloc échoue, une ligne qui le nomme prend sa place, avec « Recharger la
 * page ». Pas de « Réessayer » sur place : `next/dynamic` garde l'échec de son téléchargement pour
 * toute la vie de la page, seul un rechargement le redemande. `titles` : les intitulés que le
 * lecteur aurait vus.
 */
export function BlockLoadBoundary({
  titles,
  children,
}: {
  titles: readonly [string, ...string[]];
  children: ReactNode;
}) {
  return (
    <LoadBoundary
      fallback={
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <p role="status" className="text-sm text-ink-soft">
            {failureMessage(titles)}
          </p>
          <Button onClick={() => window.location.reload()}>Recharger la page</Button>
        </div>
      }
    >
      {children}
    </LoadBoundary>
  );
}

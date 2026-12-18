"use client";

import { useId } from "react";
import { Button } from "@/components/ui/primitives";

/**
 * Lecture du profil d'investisseur en échec (`failed` de `useInvestorProfile`), dans `/compte` : un
 * message et « Réessayer », à la place de tout champ. Sans lecture réussie, un formulaire vide
 * laisserait croire qu'il n'y a rien d'enregistré, et l'enregistrer remplacerait ce qui l'est.
 * Le message décrit le bouton : sur /sales, il peut côtoyer le « Réessayer » de la liste.
 */
export function InvestorProfileLoadError({
  message,
  retry,
  retrying,
}: {
  message: string;
  retry: () => void;
  retrying: boolean;
}) {
  const messageId = useId();
  return (
    <>
      <p id={messageId} role="alert" className="mt-2 text-sm text-danger">
        {message}
      </p>
      <Button
        className="mt-3 w-full sm:w-auto"
        disabled={retrying}
        onClick={retry}
        aria-describedby={messageId}
      >
        Réessayer
      </Button>
    </>
  );
}

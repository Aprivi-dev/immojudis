"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useLayoutEffect, useState } from "react";
import { ContactForm } from "@/components/ContactForm";
import { contactPrefill } from "@/lib/contact-message";

type ContactPrefill = ReturnType<typeof contactPrefill>;

/**
 * Formulaire de contact prérempli d'après l'adresse (`?sujet=erreur&vente=<id>&rubrique=<rubrique>`),
 * pour « Signaler une erreur sur cette fiche ». Lu dans le navigateur : la page `/contact` reste
 * statique. Sans paramètre valide, c'est le formulaire habituel.
 *
 * Le formulaire reste hors de toute frontière `Suspense`, ici comme dans la page : celui du serveur est gardé,
 * avec ce qui y est déjà saisi. Seule la lecture de l'adresse en demande une.
 */
export function ContactPrefilledForm() {
  const [prefill, setPrefill] = useState<ContactPrefill>({});
  return (
    <>
      <Suspense fallback={null}>
        <AddressPrefill onRead={setPrefill} />
      </Suspense>
      <ContactForm prefill={prefill} />
    </>
  );
}

/** Lit l'adresse, sans rien afficher. Avant le premier affichage : un lien interne arrive déjà prérempli. */
function AddressPrefill({ onRead }: { onRead: (prefill: ContactPrefill) => void }) {
  const params = useSearchParams();
  useLayoutEffect(() => onRead(contactPrefill(params)), [params, onRead]);
  return null;
}

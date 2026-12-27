"use client";

import { useEffect, useLayoutEffect, useState } from "react";
import { AuthContext, createAuthStore, useVerifiedAuth } from "@/hooks/use-auth";
import { usePublicPathname } from "@/hooks/use-public-pathname";

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [store] = useState(createAuthStore);
  const auth = useVerifiedAuth(true, usePublicPathname());
  // Arrivée par un lien de confirmation refusé, seul cas où l'explication est chargée. L'adresse est
  // relevée tout de suite : une redirection en perd le fragment. `null` : chargement en cours, pendant
  // lequel le compte reste « en vérification », sinon une page réservée aux comptes enverrait d'abord
  // vers la connexion.
  const [explanation, setExplanation] = useState<React.ReactNode>();
  useEffect(() => {
    const { hash, href } = window.location;
    if (!hash.includes("otp_expired")) return;
    setExplanation(null);
    import("@/components/ExpiredConfirmationLink").then(
      ({ ExpiredConfirmationLink }) => setExplanation(<ExpiredConfirmationLink href={href} />),
      (error: unknown) => {
        console.error("[compte] Lien refusé non expliqué", String(error));
        setExplanation(undefined);
      },
    );
  }, []);
  // La valeur du contexte reste le même magasin : seuls les consommateurs déjà montés sont
  // réveillés (voir `createAuthStore`). Publié avant l'affichage : un changement d'identité ne
  // laisse pas une image avec l'ancien état.
  // Limite connue : les consommateurs lisent le magasin, publié après le commit du fournisseur. Un
  // composant monté dans la même passe qu'un changement d'identité peut donc faire un rendu, et
  // exécuter ses effets une fois, avec l'état précédent avant le rendu synchrone de correction.
  // Aucune décision d'accès ni écriture ne doit reposer sur `user` côté client sans passer par
  // `loading` et par le serveur.
  useLayoutEffect(() => {
    store.publish(explanation === null ? { ...auth, loading: true } : auth);
  });
  return (
    <AuthContext.Provider value={store}>
      {explanation}
      {children}
    </AuthContext.Provider>
  );
}

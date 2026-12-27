import { useEffect, useState } from "react";
import { useAuth } from "@/hooks/use-auth";
import { expiredConfirmationPath } from "@/lib/expired-confirmation-link";

/**
 * Un lien de confirmation refusé peut ramener à n'importe quelle page du site : la personne est menée à
 * celle qui l'explique, sauf si un compte est connecté. L'adresse est lue à l'arrivée (une redirection
 * en perd le fragment) ; la décision attend la vérification du compte, car une session enregistrée peut
 * ne plus être valable. Vraie navigation (et non le routeur) : une page réservée aux comptes renvoie au
 * même moment vers la connexion, sans explication.
 */
export function useExpiredConfirmationLink(
  navigate: (path: string) => void = replaceLocation,
): void {
  const { user, loading, authErrorKind } = useAuth();
  const [path, setPath] = useState<string | null>(null);

  useEffect(() => setPath(expiredConfirmationPath(window.location)), []);

  // Vérification sans réponse : le compte reste inconnu, un nouvel essai tranchera.
  const verified = !loading && authErrorKind !== "unavailable";
  useEffect(() => {
    if (!path || !verified) return;
    setPath(null);
    if (!user) navigate(path);
  }, [navigate, path, user, verified]);
}

function replaceLocation(path: string) {
  window.location.replace(path);
}

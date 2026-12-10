import Link from "next/link";

/**
 * Action du bloc « Pourquoi cette pépite » verrouillé pour un visiteur sans compte (fiche et aperçu
 * public) : le détail du calcul demande un compte. Fichier à part du bloc, chargé à la demande.
 */
export function PepiteSignupLink({ href }: { href: string }) {
  return (
    <Link href={href} className="font-semibold text-gold-text underline underline-offset-4">
      Créez un compte gratuit pour voir le détail du calcul
    </Link>
  );
}

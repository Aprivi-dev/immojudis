import type { Metadata } from "next";
import type { ReactNode } from "react";
import { AuthGate } from "@/components/AuthGate";
import { AdminFrame } from "@/components/admin/AdminShell";

// Héritée par toutes les pages /admin. Une page qui définirait `robots` la remplacerait en entier
// (les métadonnées des segments sont fusionnées clé par clé, sans fusion des objets imbriqués).
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

/**
 * Une seule barrière d’accès (connexion, rôle administrateur, double authentification) pour toute
 * l’arborescence /admin. Le layout persiste d’une vue à l’autre : le contrôle du niveau
 * d’assurance TOTP n’est donc plus refait, ni l’écran vidé, à chaque changement de page.
 *
 * Le cadre de la console (`AdminFrame`) est rendu sous la barrière, jamais au-dessus : il
 * n’apparaît qu’une fois l’accès accordé, comme les vues qu’il entoure.
 */
export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <AuthGate>
      <AdminFrame>{children}</AdminFrame>
    </AuthGate>
  );
}

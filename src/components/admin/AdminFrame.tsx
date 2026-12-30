"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { AdminPanelLoading } from "@/components/admin/admin-ui";
import { AdminSidebarContent } from "@/components/admin/AdminShell";

/**
 * Modules communs aux vues, rattachés ici au layout /admin : Turbopack ne recopie pas dans une page
 * ce que son layout contient déjà, alors qu'il le recopiait dans chacune des vues. Rien ne lit cette
 * liste ; un export par module suffit à le rattacher en entier.
 *
 * @public exporté sans lecteur, exprès : signalé sinon comme code mort par knip.
 */
export const ADMIN_LAYOUT_MODULES = [useQuery, useMutation, AdminPanelLoading];

/**
 * Cadre de la console (barre latérale, emplacement de la vue), rendu une seule fois par
 * `src/app/admin/layout.tsx`, sous la barrière d'accès : il n'apparaît qu'aux administrateurs
 * vérifiés, comme les vues qu'il entoure. Rendu par chaque page, ce module était recopié dans le
 * JavaScript de chacune des vues. Chaque vue n'apporte que son en-tête et son contenu (`AdminShell`).
 */
export function AdminFrame({ children }: { children: ReactNode }) {
  return (
    <main id="contenu" className="admin-console min-h-screen bg-surface-muted text-brand-navy">
      <aside className="admin-sidebar hidden lg:flex">
        <AdminSidebarContent />
      </aside>

      <div className="min-w-0 lg:pl-[15rem]">{children}</div>
    </main>
  );
}

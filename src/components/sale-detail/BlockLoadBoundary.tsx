"use client";

import { Component, type ReactNode } from "react";

/**
 * Limite d'erreur d'un bloc de la fiche chargé à la demande : si son module ne se télécharge pas
 * (réseau coupé) ou si le bloc échoue, une ligne courte prend sa place. Sans elle, l'erreur remonte
 * jusqu'à la page d'erreur du site (`src/app/error.tsx`), qui remplace toute la fiche. Même
 * principe que `MapLoadBoundary` (`src/components/search/LazyMapPanel.tsx`).
 */
export class BlockLoadBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? (
      <p className="text-sm text-ink-soft">Ce bloc n’a pas pu être chargé.</p>
    ) : (
      this.props.children
    );
  }
}

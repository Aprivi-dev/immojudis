"use client";

import { Component, type ReactNode } from "react";

/**
 * Limite d'erreur d'un morceau chargé à la demande : si son module ne se télécharge pas (réseau
 * coupé) ou si le morceau échoue, `fallback` prend sa place. Sans elle, l'erreur remonte jusqu'à la
 * page d'erreur du site (`src/app/error.tsx`), qui remplace toute la page. Chaque appelant fournit
 * son repli ; pour un nouvel essai, il change la `key` de la limite, qui repart saine.
 */
export class LoadBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

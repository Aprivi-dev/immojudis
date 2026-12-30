// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  auth: { user: null as null | { id: string }, loading: false },
}));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => state.auth }));

import { DEPARTMENT_ALERT_LABEL, DepartmentAlertProposal } from "./DepartmentAlertProposal";

beforeEach(() => {
  state.auth = { user: null, loading: false };
});
afterEach(cleanup);

describe("DepartmentAlertProposal", () => {
  it("garde le bouton inactif tant qu'aucun département n'est choisi", () => {
    render(<DepartmentAlertProposal />);
    expect(screen.getByRole("heading", { name: DEPARTMENT_ALERT_LABEL })).toBeTruthy();
    const button = screen.getByRole("button", { name: "Créer l’alerte" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("link", { name: "Créer l’alerte" })).toBeNull();
  });

  it("dit ce qui sera envoyé : rien par email sans la case dédiée", () => {
    render(<DepartmentAlertProposal />);
    const text = document.body.textContent ?? "";
    expect(text).toContain(
      "L’email récapitulatif est facultatif : il n’est envoyé que si vous l’activez.",
    );
    // L'essai à l'inscription est fermé : le texte, affiché sans condition, ne l'annonce pas.
    expect(text).not.toContain("essai");
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("envoie un visiteur vers la connexion, motif « alerte », avec le département choisi", () => {
    render(<DepartmentAlertProposal />);
    fireEvent.change(screen.getByLabelText("Département"), { target: { value: "33" } });
    const link = screen.getByRole("link", { name: "Créer l’alerte" });
    expect(link.getAttribute("href")).toBe(
      "/login?redirect=%2Falertes%2Fcreer%3Fdepartment%3D33&mode=investor&reason=alerte",
    );
  });

  it("envoie une personne connectée directement à la confirmation de l'alerte", () => {
    state.auth = { user: { id: "u1" }, loading: false };
    render(<DepartmentAlertProposal />);
    expect(screen.queryByRole("link", { name: "Créer l’alerte" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Département"), { target: { value: "75" } });
    expect(screen.getByRole("link", { name: "Créer l’alerte" }).getAttribute("href")).toBe(
      "/alertes/creer?department=75",
    );
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("n'affiche ni bouton de connexion ni formulaire pendant la vérification du compte", () => {
    state.auth = { user: { id: "u1" }, loading: true };
    render(<DepartmentAlertProposal />);
    fireEvent.change(screen.getByLabelText("Département"), { target: { value: "75" } });
    expect(screen.queryByRole("link", { name: "Créer l’alerte" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Créer l’alerte" })).toBeNull();
  });
});

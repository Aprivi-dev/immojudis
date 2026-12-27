// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RequestedAlertPrompt, SectorAlertPrompt } from "./SectorAlertPrompt";

afterEach(cleanup);

function setup({ resultCount = 0, signedIn = false } = {}) {
  const onSaveSearch = vi.fn();
  render(
    <SectorAlertPrompt
      resultCount={resultCount}
      alertButton={{ saving: false, signedIn, onClick: onSaveSearch }}
    />,
  );
  return { onSaveSearch };
}

describe("SectorAlertPrompt", () => {
  it("dit qu'aucune vente ne correspond et propose le bouton de l'alerte", () => {
    const { onSaveSearch } = setup();
    expect(screen.getByText("Rien pour ces critères aujourd’hui.")).toBeTruthy();
    // Un visiteur : le bouton lance directement le détour par la connexion.
    fireEvent.click(
      screen.getByRole("button", { name: "Recevoir les nouvelles ventes de ce secteur" }),
    );
    expect(onSaveSearch).toHaveBeenCalledTimes(1);
  });

  it("accorde le message au nombre de ventes", () => {
    setup({ resultCount: 1 });
    expect(screen.getByText("Seulement 1 vente correspond à ces critères.")).toBeTruthy();
    cleanup();
    setup({ resultCount: 3 });
    expect(screen.getByText("Seulement 3 ventes correspondent à ces critères.")).toBeTruthy();
  });

  it("passe par la fenêtre de l'alerte, avec la case d'email décochée, pour une personne connectée", () => {
    setup({ signedIn: true, resultCount: 2 });
    fireEvent.click(
      screen.getByRole("button", { name: "Recevoir les nouvelles ventes de ce secteur" }),
    );
    const checkbox = screen.getByRole("checkbox") as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
  });
});

describe("RequestedAlertPrompt", () => {
  it("dit les critères que l'alerte ne suivra pas avant de la créer", () => {
    render(
      <RequestedAlertPrompt
        open
        saving={false}
        unfollowedNote="Non suivi par l’alerte : chambres."
        onCreate={vi.fn()}
        onDismiss={vi.fn()}
      />,
    );
    expect(screen.getByText(/Non suivi par l’alerte : chambres\./)).toBeTruthy();
  });
});

// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import dynamic from "next/dynamic";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BlockLoadBoundary } from "./BlockLoadBoundary";

// Le `next/dynamic` des pages de l'App Router (alias posé par Next au build) : un `React.lazy`, dont
// le téléchargement rejeté remonte à la limite d'erreur. Celui que Vitest résout sans l'alias
// (Pages Router) avale l'échec dans son `loading`.
vi.mock("next/dynamic", async () => await vi.importActual("next/dist/api/app-dynamic"));
// Le morceau du bloc ne se télécharge pas : l'`import()` est rejeté.
vi.mock("@/components/sale-detail/LawyerQuestions", () => {
  throw new Error("Loading chunk 4821 failed.");
});

const LawyerQuestions = dynamic(
  () => import("@/components/sale-detail/LawyerQuestions").then((module) => module.LawyerQuestions),
  { loading: () => null },
);

function Failing(): never {
  throw new Error("Le bloc a échoué");
}

beforeEach(() => {
  // React signale l'erreur rattrapée dans la console.
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("BlockLoadBoundary", () => {
  it("rattrape l'import() rejeté d'un bloc chargé à la demande : la ligne le nomme, le reste demeure", async () => {
    render(
      <>
        <BlockLoadBoundary titles={["Mes questions pour l’avocat"]}>
          <LawyerQuestions saleId="sale-1" access="analysis" userKey="user-1" />
        </BlockLoadBoundary>
        <p>Voir toutes les conditions de la vente</p>
      </>,
    );

    expect((await screen.findByRole("status")).textContent).toBe(
      "Le bloc « Mes questions pour l’avocat » n’a pas pu être chargé.",
    );
    expect(screen.getByText("Voir toutes les conditions de la vente")).toBeTruthy();
  });

  it("un module qui rend plusieurs blocs : la ligne les nomme tous", () => {
    render(
      <BlockLoadBoundary titles={["Le calendrier", "La tenue de la vente", "Les frais"]}>
        <Failing />
      </BlockLoadBoundary>,
    );
    expect(screen.getByRole("status").textContent).toBe(
      "Les blocs « Le calendrier », « La tenue de la vente » et « Les frais » n’ont pas pu être chargés.",
    );
  });

  it("« Recharger la page », assez grand pour le doigt (44 px), recharge la page", () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    render(
      <BlockLoadBoundary titles={["Conserver votre analyse"]}>
        <Failing />
      </BlockLoadBoundary>,
    );
    const button = screen.getByRole("button", { name: "Recharger la page" });
    expect(button.className).toContain("min-h-11");
    fireEvent.click(button);
    expect(reload).toHaveBeenCalledOnce();
  });

  it("le bloc chargé : rien d'autre que lui", async () => {
    render(
      <BlockLoadBoundary titles={["Conserver votre analyse"]}>
        <p>Exporter le rapport</p>
      </BlockLoadBoundary>,
    );
    expect(screen.getByText("Exporter le rapport")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

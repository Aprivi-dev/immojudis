// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { SaleDetailParcelSection } from "./SaleDetailParcelSection";
import { ClosedForSaleProvider } from "./UnlockCallToAction";

vi.mock("next/dynamic", () => ({
  default: () =>
    function Loaded({ enabled }: { enabled?: boolean }) {
      return <p>{enabled === undefined ? "Exemple chargé" : `Résumé chargé (${enabled})`}</p>;
    },
}));

/** Un lecteur qui n'a pas encore approché de la partie. */
class FarObserver {
  observe() {}
  disconnect() {}
}

function renderSection(props: Partial<React.ComponentProps<typeof SaleDetailParcelSection>> = {}) {
  return render(
    <ClosedForSaleProvider value={{ linked: true }}>
      <SaleDetailParcelSection
        sale={EXAMPLE_SALE}
        access="analysis"
        fullData
        publicDemo={false}
        userId="compte"
        enabled
        force={false}
        {...props}
      />
    </ClosedForSaleProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SaleDetailParcelSection", () => {
  it("compte gratuit : dit ce que contient la partie, avec un seul lien et rien de chargé", () => {
    renderSection({ access: "discovery", fullData: false, enabled: false });
    const part = screen.getByRole("region", { name: "La parcelle" });
    const links = within(part).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual(["#debloquer"]);
    expect(links[0]!.getAttribute("aria-describedby")).toBe("parcelle-title");
    expect(part.textContent).toContain("Quelle parcelle est vendue");
    expect(part.textContent).not.toContain("chargé");
    expect(within(part).queryByRole("button")).toBeNull();
  });

  it("vente ouverte : rien n'est chargé avant l'approche, sauf si une ancre le demande", () => {
    vi.stubGlobal("IntersectionObserver", FarObserver);
    const far = renderSection();
    expect(screen.getByRole("heading", { level: 2, name: "La parcelle" })).toBeTruthy();
    expect(screen.queryByText(/chargé/)).toBeNull();
    far.unmount();
    renderSection({ force: true });
    expect(screen.getByText("Résumé chargé (true)")).toBeTruthy();
  });

  it("annonce exemple : la parcelle fictive, pas la lecture d'une vente", () => {
    renderSection({ publicDemo: true, userId: undefined, enabled: false });
    expect(screen.getByText("Exemple chargé")).toBeTruthy();
  });
});

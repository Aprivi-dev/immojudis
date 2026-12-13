// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useLayoutEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MobileMapDialog } from "./MobileMapDialog";

const mounts = { count: 0 };

function FakeMap() {
  useEffect(() => {
    mounts.count += 1;
  }, []);
  return <div data-testid="fake-map" />;
}

function renderDialog(props: Partial<React.ComponentProps<typeof MobileMapDialog>> = {}) {
  const all = {
    open: false,
    desktop: false,
    onClose: vi.fn(),
    shownCount: 12,
    totalCount: 12,
    ...props,
  };
  const view = render(
    <MobileMapDialog {...all}>
      <FakeMap />
    </MobileMapDialog>,
  );
  return {
    ...all,
    rerender: (next: Partial<typeof all>) =>
      view.rerender(
        <MobileMapDialog {...all} {...next}>
          <FakeMap />
        </MobileMapDialog>,
      ),
  };
}

afterEach(() => {
  cleanup();
  mounts.count = 0;
});

describe("MobileMapDialog", () => {
  it("ne crée la carte qu'à la première ouverture", () => {
    const view = renderDialog();
    expect(screen.queryByTestId("fake-map")).toBeNull();
    view.rerender({ open: true });
    expect(screen.getByRole("dialog", { name: "Carte des annonces" })).toBeTruthy();
    expect(screen.getByTestId("fake-map")).toBeTruthy();
    expect(mounts.count).toBe(1);
  });

  it("garde la carte montée, masquée, quand la fenêtre se ferme puis se rouvre", () => {
    const view = renderDialog({ open: true });
    view.rerender({ open: false });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("fake-map")).toBeTruthy();
    view.rerender({ open: true });
    expect(mounts.count).toBe(1);
  });

  it("ne crée jamais la carte du mobile sur écran large", () => {
    renderDialog({ open: true, desktop: true });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByTestId("fake-map")).toBeNull();
  });

  // Rendu serveur et hydratation : `desktop` (useMediaQuery) vaut faux, puis vrai au premier rendu du
  // navigateur. Effet de mise en page du parent : avant l'effet de montage du composant ; effet du
  // parent : juste après lui.
  it.each([
    ["avant", useLayoutEffect],
    ["après", useEffect],
  ])(
    "ne crée pas la carte du mobile quand l'écran large est connu %s l'effet de montage",
    (_moment, useParentEffect) => {
      function Page() {
        const [desktop, setDesktop] = useState(false);
        useParentEffect(() => setDesktop(true), []);
        return (
          <MobileMapDialog open desktop={desktop} onClose={() => {}} shownCount={1} totalCount={1}>
            <FakeMap />
          </MobileMapDialog>
        );
      }
      render(<Page />);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByTestId("fake-map")).toBeNull();
      expect(mounts.count).toBe(0);
    },
  );

  it("rend le focus au bouton qui a ouvert la carte quand elle se referme", async () => {
    function Page({ open }: { open: boolean }) {
      return (
        <>
          <button type="button">Carte</button>
          <MobileMapDialog
            open={open}
            desktop={false}
            onClose={() => {}}
            shownCount={1}
            totalCount={1}
          >
            <FakeMap />
          </MobileMapDialog>
        </>
      );
    }
    const view = render(<Page open={false} />);
    const trigger = screen.getByRole("button", { name: "Carte" });
    trigger.focus();
    view.rerender(<Page open />);
    await waitFor(
      () => expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true),
      { timeout: 5000 },
    );
    view.rerender(<Page open={false} />);
    // Radix rend le focus après un délai nul, une fois la fenêtre démontée.
    await waitFor(() => expect(document.activeElement).toBe(trigger), { timeout: 5000 });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("dit les points dessinés, et le total quand la carte en dessine moins", () => {
    const view = renderDialog({ open: true, shownCount: 1200, totalCount: 1200 });
    expect(screen.getByText(/1\s200 biens sur la carte/u)).toBeTruthy();
    view.rerender({ shownCount: 500, totalCount: 1834 });
    expect(screen.getByText(/500 sur 1\s834 biens/u)).toBeTruthy();
  });

  it("referme par le bouton « Liste »", () => {
    const view = renderDialog({ open: true });
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Liste" }));
    });
    expect(view.onClose).toHaveBeenCalledTimes(1);
  });
});

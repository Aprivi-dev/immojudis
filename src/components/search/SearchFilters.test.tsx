// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { MobileFilterDrawer, MoreFiltersModal } from "./AdvancedFiltersPanel";
import { emptySearchDraft } from "./search-page-state";
afterEach(cleanup);

function Harness() {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(emptySearchDraft);
  return (
    <>
      <button onClick={() => setOpen(true)}>Ouvrir les filtres</button>
      <MoreFiltersModal
        open={open}
        draft={draft}
        setDraft={setDraft}
        activeFiltersCount={0}
        preview
        analysisLocked
        onClose={() => setOpen(false)}
        onReset={vi.fn()}
      />
    </>
  );
}
it.each([
  ["Date de vente maximum", "2026-12-31", "La date de début dépasse la date de fin"],
  ["Maximum (€)", "30", "La mise à prix minimum dépasse le maximum"],
])("« Afficher les résultats » reste sur une fourchette inversée (%s)", (label, value, message) => {
  const onClose = vi.fn();
  function Drawer() {
    const [draft, setDraft] = useState({
      ...emptySearchDraft(),
      minSaleDate: "2027-01-05",
      minPrice: "50000",
    });
    return (
      <MobileFilterDrawer
        draft={draft}
        setDraft={setDraft}
        activeFiltersCount={2}
        resultCount={12}
        onClose={onClose}
        onReset={vi.fn()}
      />
    );
  }
  render(<Drawer />);
  expect(screen.getByRole("button", { name: "Afficher 12 ventes" })).toBeTruthy();
  const input = screen.getByLabelText(label);
  input.focus();
  fireEvent.input(input, { target: { value } });
  // Le total serait celui de la recherche d'avant : il n'est pas annoncé.
  fireEvent.click(screen.getByRole("button", { name: "Afficher les résultats" }));
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toBe(message);
});

it("closes on Escape, restores focus and disables unavailable criteria", async () => {
  render(<Harness />);
  const trigger = screen.getByRole("button", { name: "Ouvrir les filtres" });
  trigger.focus();
  fireEvent.click(trigger);
  expect(screen.getByRole("dialog", { name: "Tous les filtres" })).toBeTruthy();
  expect(
    (screen.getByRole("combobox", { name: "Occupation" }) as HTMLSelectElement).closest("fieldset")
      ?.disabled,
  ).toBe(true);
  fireEvent.keyDown(screen.getByRole("button", { name: "Fermer" }), { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(document.activeElement).toBe(trigger);
});

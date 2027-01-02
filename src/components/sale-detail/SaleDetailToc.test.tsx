// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SaleDetailToc } from "@/components/sale-detail/SaleDetailToc";

/** jsdom ne place rien et n'anime rien : chaque lien est à 100 px du précédent. */
const cancel = vi.fn();
const animate = vi.fn();

beforeEach(() => {
  animate.mockReturnValue({ cancel });
  Object.defineProperty(HTMLElement.prototype, "animate", { value: animate, configurable: true });
  vi.spyOn(HTMLElement.prototype, "offsetLeft", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return screen.getAllByRole("link").indexOf(this) * 100;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  animate.mockReset();
  cancel.mockReset();
  Reflect.deleteProperty(HTMLElement.prototype, "animate");
});

it("fait glisser le point depuis la partie quittée, pas à l'ouverture de la fiche", () => {
  const { rerender } = render(<SaleDetailToc active="prix" venueType="tribunal" />);
  expect(animate).not.toHaveBeenCalled();

  rerender(<SaleDetailToc active="dossier" venueType="tribunal" />);
  expect(animate).toHaveBeenCalledTimes(1);
  expect(animate.mock.contexts[0]).toBe(screen.getByRole("link", { name: "Le dossier" }));
  expect(animate.mock.calls[0][0][0]).toEqual({ transform: "translateX(-200px)" });

  // Un défilement rapide : le point laissé derrière ne continue pas sa course.
  expect(cancel).not.toHaveBeenCalled();
  rerender(<SaleDetailToc active="bien" venueType="tribunal" />);
  expect(cancel).toHaveBeenCalledTimes(1);
});

it("ne bouge rien pour qui a demandé moins d'animations", () => {
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const { rerender } = render(<SaleDetailToc active="prix" venueType="tribunal" />);
  rerender(<SaleDetailToc active="dossier" venueType="tribunal" />);
  expect(animate).not.toHaveBeenCalled();
});

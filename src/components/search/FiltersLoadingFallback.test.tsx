// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FiltersLoadingFallback } from "./FiltersLoadingFallback";

afterEach(cleanup);

it("exposes the slow-loading filter state as a focused modal", async () => {
  render(<FiltersLoadingFallback />);

  const dialog = screen.getByRole("dialog", { name: "Tous les filtres" });
  expect(dialog.getAttribute("aria-modal")).toBe("true");
  expect(screen.getByRole("status", { name: "Chargement des filtres…" })).toBeTruthy();

  await waitFor(() => expect(document.activeElement).toBe(dialog));
  fireEvent.keyDown(dialog, { key: "Tab" });
  expect(document.activeElement).toBe(dialog);
});

it("a déjà le voile et le fond du panneau qu'elle remplace", () => {
  render(<FiltersLoadingFallback />);
  const veil = screen.getByRole("dialog");
  expect(veil.className).toContain("bg-ink-black/60");
  expect(veil.firstElementChild!.className).toContain("bg-surface");
  expect(veil.outerHTML).not.toMatch(/bg-white|bg-brand-navy|backdrop-blur|shadow/);
});

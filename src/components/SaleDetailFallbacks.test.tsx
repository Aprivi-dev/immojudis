// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SaleDetailSkeleton, SaleNotFoundComponent } from "./SaleDetailFallbacks";

afterEach(cleanup);

describe("SaleDetailSkeleton", () => {
  it("is announced as a loading status and keeps the main landmark of the page", () => {
    render(<SaleDetailSkeleton />);

    const status = screen.getByRole("status", { name: "Chargement de la fiche" });
    expect(status).toBeTruthy();
    // The status role sits inside <main>: it does not replace the landmark.
    expect(screen.getByRole("main").contains(status)).toBe(true);
  });
});

describe("SaleNotFoundComponent", () => {
  it("propose de chercher une autre vente, ou de repartir d'un tribunal", () => {
    render(<SaleNotFoundComponent />);

    const search = screen.getByRole("search");
    expect(search.getAttribute("action")).toBe("/sales");
    expect(search.querySelector("input")?.name).toBe("q");
    expect(screen.getByRole("link", { name: "Ventes par tribunal" }).getAttribute("href")).toBe(
      "/tribunaux",
    );
  });
});

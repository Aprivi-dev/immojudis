// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SaleNotFoundComponent } from "./SaleNotFound";

afterEach(cleanup);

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

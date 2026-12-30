// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RESOURCE_ARTICLES } from "@/lib/resource-articles";
import { ResourceLibrary } from "./ResourceLibrary";

afterEach(cleanup);

describe("ResourceLibrary", () => {
  it("montre dix guides et replie les autres, dont les liens restent dans la page", () => {
    const { container } = render(<ResourceLibrary articles={RESOURCE_ARTICLES} />);
    const folded = container.querySelector("details")!;
    expect(folded.open).toBe(false);
    expect(folded.querySelector("summary")!.textContent).toBe(
      `Voir les ${RESOURCE_ARTICLES.length - 10} autres guides`,
    );
    expect(container.querySelectorAll("li a")).toHaveLength(RESOURCE_ARTICLES.length);
    expect(folded.querySelectorAll("li a")).toHaveLength(RESOURCE_ARTICLES.length - 10);
  });

  it("filtre par thème et annonce le nombre de guides", () => {
    const { container } = render(<ResourceLibrary articles={RESOURCE_ARTICLES} />);
    fireEvent.click(screen.getByRole("button", { name: "Budget" }));
    const count = RESOURCE_ARTICLES.filter(({ category }) => category === "Budget").length;
    expect(container.querySelectorAll("li a")).toHaveLength(count);
    expect(screen.getByRole("status").textContent).toBe(`${count} guides`);
  });
});

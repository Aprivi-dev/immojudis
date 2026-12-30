// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { homeExample } from "./home-example";
import { bidVerdict, HomeBalance } from "./HomeBalance";

vi.mock("@/hooks/use-media-query", () => ({ usePrefersReducedMotion: () => true }));

afterEach(cleanup);

const example = homeExample();
const plain = (text: string | null | undefined) => (text ?? "").replace(/\s/g, " ");
const verdict = (bid: number) =>
  plain(
    bidVerdict(
      bid,
      example.totalCosts[(bid - example.startingPrice) / example.notch] ?? 0,
      example,
    ),
  );

describe("ce que la balance dit d'une enchère", () => {
  it("sous le plafond, au plafond, au-delà, puis au-delà de la valeur du bien", () => {
    expect(verdict(120_000)).toBe(
      "Vous restez sous votre plafond. Vous pouvez encore monter de 16 000 €.",
    );
    expect(verdict(136_000)).toBe(
      "C’est votre plafond. Au-delà, chaque enchère entame votre marge de sécurité.",
    );
    expect(verdict(137_000)).toMatch(
      /^Vous dépassez votre plafond\. Votre marge de sécurité perd \d+ €\.$/,
    );
    expect(verdict(180_000)).toMatch(
      /^Votre marge de sécurité a disparu\. Le bien vous coûte [\d ]+ € de plus que sa valeur estimée\.$/,
    );
  });
});

describe("le curseur", () => {
  it("part de la mise à prix, et tout suit l'enchère choisie", () => {
    render(<HomeBalance example={example} />);
    const slider = screen.getByRole("slider", { name: "Votre enchère" });
    expect(plain(slider.getAttribute("aria-valuetext"))).toBe("95 000 €");

    fireEvent.input(slider, { target: { value: "41" } });
    expect(plain(slider.getAttribute("aria-valuetext"))).toBe("136 000 €");
    expect(plain(screen.getByRole("status").textContent)).toBe("136 000 €");
    expect(plain(document.body.textContent)).toContain("C’est votre plafond.");
    expect(plain(document.body.textContent)).toContain("Coût total à ne pas dépasser207 000 €");
  });

  it("garde l'enchère choisie pendant le chargement de la page", () => {
    const container = document.body.appendChild(document.createElement("div"));
    container.innerHTML = renderToString(<HomeBalance example={example} />);
    const slider = screen.getByRole<HTMLInputElement>("slider", { name: "Votre enchère" });
    slider.value = slider.max;

    render(<HomeBalance example={example} />, { container, hydrate: true });
    expect(plain(slider.getAttribute("aria-valuetext"))).toBe("180 000 €");
    expect(plain(screen.getByRole("status").textContent)).toBe("180 000 €");

    fireEvent.input(slider, { target: { value: "0" } });
    expect(plain(screen.getByRole("status").textContent)).toBe("95 000 €");
  });
});

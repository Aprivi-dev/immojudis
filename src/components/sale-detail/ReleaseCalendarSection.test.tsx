// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ReleaseCalendarSection } from "./ReleaseCalendarSection";

afterEach(cleanup);

describe("coût mensuel de l'attente", () => {
  const setup = () => {
    const { container } = render(
      <ReleaseCalendarSection
        occupancyStatus="occupied"
        saleDate="2027-03-04"
        seizure
        access="analysis"
      />,
    );
    const field = screen.getByLabelText<HTMLInputElement>(/Votre coût mensuel/);
    const type = (value: string) => fireEvent.change(field, { target: { value } });
    return { field, type, figures: () => container.querySelector("div")!.textContent };
  };

  it("lit « 1.500 » comme 1 500 €", () => {
    const { type, figures } = setup();
    type("1500");
    const expected = figures();
    expect(expected).toMatch(/€/);
    type("");
    expect(figures()).not.toMatch(/€/);
    type("1.500");
    expect(figures()).toBe(expected);
  });

  it("dit une saisie refusée à la sortie du champ", () => {
    const { field, type } = setup();
    type("200000");
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.blur(field);
    expect(screen.getByRole("alert").textContent).toMatch(/^100\s000\s€ au maximum\.$/);
  });
});

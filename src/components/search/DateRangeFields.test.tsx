// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { DateFilter } from "./DateFilter";
import { emptySearchDraft } from "./search-page-state";

afterEach(cleanup);

function openDates(minSaleDate: string) {
  function Harness() {
    const [draft, setDraft] = useState({ ...emptySearchDraft(), minSaleDate });
    return <DateFilter draft={draft} setDraft={setDraft} />;
  }
  render(<Harness />);
  fireEvent.click(screen.getByRole("button", { name: /Date de vente/ }));
}
const from = () => screen.getByLabelText<HTMLInputElement>("Date de vente minimum");
const to = () => screen.getByLabelText<HTMLInputElement>("Date de vente maximum");
const pill = () => screen.getByRole("button", { name: /Date de vente|Dates/ }).textContent;
const type = (input: HTMLInputElement, value: string) =>
  fireEvent.input(input, { target: { value } });

describe("DateRangeFields", () => {
  it("une année en cours de frappe garde l'autre date, le texte tapé, et n'entre pas dans la pastille", () => {
    openDates("2027-01-05");
    for (const typed of ["0002-02-28", "0020-02-28", "0202-02-28"]) {
      type(to(), typed);
      expect(to().value).toBe(typed);
      expect(from().value).toBe("2027-01-05");
      expect(pill()).toBe("Date de vente : dès 05/01/2027");
      expect(screen.queryByRole("alert")).toBeNull();
    }
    type(to(), "2027-02-28");
    expect(pill()).toBe("Date de vente : 05/01/2027 à 28/02/2027");
  });

  it("dit une année laissée incomplète à la sortie du champ", () => {
    openDates("");
    type(to(), "0202-02-28");
    fireEvent.blur(to());
    expect(screen.getByRole("alert").textContent).toBe("Écrivez les quatre chiffres de l’année");
  });

  it("dit une plage inversée à la sortie du champ, sans effacer de date", () => {
    openDates("2027-01-05");
    type(to(), "2026-12-31");
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.blur(to());
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("La date de début dépasse la date de fin");
    expect(to().getAttribute("aria-describedby")).toBe(alert.id);
    expect([from().value, to().value]).toEqual(["2027-01-05", "2026-12-31"]);
    expect(pill()).toBe("Date de vente : Dates à corriger");
  });
});

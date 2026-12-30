// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock("@/lib/product-events", () => ({ trackProductEvent: mocks.track }));

import { departmentCode } from "@/lib/department-code";
import { computeAcquisitionCosts, DEFAULTS, EMOLUMENT_SCALE_DATE } from "@/lib/profitability";
import { FEES_SIMULATOR_DEPARTMENTS } from "./departments";
import { DEFAULT_SIMULATOR_PRICE, FeesSimulator } from "./FeesSimulator";
import { formatScaleDate } from "./scale-date";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const euro = new Intl.NumberFormat("fr-FR", {
  style: "currency",
  currency: "EUR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

// Le total s'affiche arrondi à l'euro (le calcul, lui, garde les centimes).
const euroWhole = new Intl.NumberFormat("fr-FR", {
  style: "currency",
  currency: "EUR",
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

function total() {
  return screen.getByText(/€/, { selector: "[aria-live='polite']" }).textContent;
}

function field(name: string) {
  return screen.getByLabelText(name) as HTMLInputElement;
}

/** Le montant d'un champ, sans ses espaces. */
const digits = (input: HTMLInputElement) => input.value.replace(/\s/g, "");

describe("FeesSimulator", () => {
  it("dit que le taux suit le département, et que la hausse à 5 % est temporaire", () => {
    render(<FeesSimulator />);
    const hint = (screen.getByLabelText("Département du bien") as HTMLSelectElement).getAttribute(
      "aria-describedby",
    )!;
    expect((document.getElementById(hint)?.textContent ?? "").replace(/[\u00a0\u202f]/g, " ")).toBe(
      "Le taux des droits de mutation suit le département choisi (6,32 % par défaut). La hausse à 5 % de la part départementale est temporaire (actes passés jusqu’au 31/03/2028) et ne s’applique pas aux primo-accédants d’une résidence principale : vérifiez le taux avec votre avocat.",
    );
  });

  it("mesure l'usage une seule fois, au premier changement d'un champ", () => {
    render(<FeesSimulator />);
    expect(mocks.track).not.toHaveBeenCalled();
    fireEvent.change(field("Prix d’adjudication"), { target: { value: "120000" } });
    fireEvent.change(field("Travaux"), { target: { value: "5000" } });
    expect(mocks.track).toHaveBeenCalledTimes(1);
    expect(mocks.track).toHaveBeenCalledWith("fees_simulator_used");
  });

  it("affiche par défaut le calcul de computeAcquisitionCosts avec les valeurs d'exemple", () => {
    render(<FeesSimulator />);
    const expected = computeAcquisitionCosts({
      price: DEFAULT_SIMULATOR_PRICE,
      fpt: DEFAULTS.fpt,
      lawyerFees: DEFAULTS.lawyerFees,
      works: 0,
    });
    expect(digits(field("Prix d’adjudication"))).toBe("100000");
    expect(field("Travaux").value).toBe("0");
    expect(total()).toBe(euroWhole.format(expected.totalCost));
    expect(screen.getAllByText(/Valeur d’exemple/)).toHaveLength(2);
  });

  it.each([
    ["75", 250_000],
    ["36", 250_000],
  ])("reproduit computeAcquisitionCosts pour le département %s", (code, price) => {
    render(<FeesSimulator />);
    fireEvent.change(field("Prix d’adjudication"), { target: { value: String(price) } });
    fireEvent.change(field("Frais préalables de la procédure"), { target: { value: "4200" } });
    fireEvent.change(field("Honoraires de l’avocat enchérisseur"), { target: { value: "1800" } });
    fireEvent.change(field("Travaux"), { target: { value: "30000" } });
    fireEvent.change(screen.getByLabelText("Département du bien"), { target: { value: code } });

    const expected = computeAcquisitionCosts({
      price,
      fpt: 4200,
      lawyerFees: 1800,
      works: 30_000,
      department: code,
    });
    expect(total()).toBe(euroWhole.format(expected.totalCost));
    for (const amount of [
      expected.emolumentsTTC,
      expected.registrationDuties,
      expected.csi,
      expected.fpt,
      expected.lawyerFees,
      expected.works,
    ]) {
      const shown = screen.getAllByRole("definition").map((node) => node.textContent);
      expect(shown).toContain(euro.format(amount));
    }
  });

  it("donne des droits de mutation différents selon le département", () => {
    render(<FeesSimulator />);
    fireEvent.change(screen.getByLabelText("Département du bien"), { target: { value: "75" } });
    const paris = total();
    fireEvent.change(screen.getByLabelText("Département du bien"), { target: { value: "36" } });
    expect(total()).not.toBe(paris);
  });

  it("laisse un champ vidé vide, sans réinjecter la valeur par défaut", () => {
    render(<FeesSimulator />);
    const withExample = total();
    fireEvent.change(field("Frais préalables de la procédure"), { target: { value: "" } });
    expect(field("Frais préalables de la procédure").value).toBe("");
    const expected = computeAcquisitionCosts({
      price: DEFAULT_SIMULATOR_PRICE,
      fpt: 0,
      lawyerFees: DEFAULTS.lawyerFees,
      works: 0,
    });
    expect(total()).toBe(euroWhole.format(expected.totalCost));
    expect(total()).not.toBe(withExample);
  });

  it("invite à saisir un prix quand le prix est vidé", () => {
    render(<FeesSimulator />);
    fireEvent.change(field("Prix d’adjudication"), { target: { value: "" } });
    expect(field("Prix d’adjudication").value).toBe("");
    expect(screen.getByText(/Saisissez un prix d’adjudication/)).toBeTruthy();
    const expected = computeAcquisitionCosts({
      price: 0,
      fpt: DEFAULTS.fpt,
      lawyerFees: DEFAULTS.lawyerFees,
      works: 0,
    });
    expect(total()).toBe(euroWhole.format(expected.totalCost));
  });

  it("arrondit le total à l'euro à l'affichage et garde les centimes dans le détail", () => {
    render(<FeesSimulator />);
    const expected = computeAcquisitionCosts({
      price: DEFAULT_SIMULATOR_PRICE,
      fpt: DEFAULTS.fpt,
      lawyerFees: DEFAULTS.lawyerFees,
      works: 0,
    });
    expect(Number.isInteger(expected.totalCost)).toBe(false);
    expect(total()).not.toContain(",");
    const shown = screen.getAllByRole("definition").map((node) => node.textContent);
    expect(shown).toContain(euro.format(expected.registrationDuties));
  });

  it("place le total avant le détail et le répète dans une barre collante sur mobile", () => {
    render(<FeesSimulator />);
    const live = screen.getByText(/€/, { selector: "[aria-live='polite']" });
    const firstLine = screen.getAllByRole("definition")[0];
    expect(live.compareDocumentPosition(firstLine) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const bar = screen.getByTestId("simulateur-total-collant");
    expect(bar.className).toContain("sticky");
    // Au-dessus du bandeau des cookies et de la barre d'onglets du site.
    expect(bar.className).toContain(
      "bottom-[calc(var(--cookie-banner-height,0px)+var(--site-tab-bar-height,0px))]",
    );
    expect(bar.className).toContain("lg:hidden");
    expect(bar.textContent).toContain(`Coût total ${live.textContent}`);
    expect(bar.textContent).toMatch(/dont \d+(,\d)? % de frais/);
    expect(bar.querySelector("[aria-live]")).toBeNull();
    // Le total principal reste annoncé ; la barre répétée est masquée aux lecteurs d'écran.
    expect(bar.getAttribute("aria-hidden")).toBe("true");

    fireEvent.change(field("Prix d’adjudication"), { target: { value: "" } });
    expect(screen.getByTestId("simulateur-total-collant").textContent).not.toContain("% de frais");
  });

  it("donne le barème, sa date et l'avertissement une seule fois, puis le lien vers les ventes", () => {
    render(<FeesSimulator />);
    const result = screen.getByRole("region", { name: "Détail du coût" });
    expect(screen.getAllByText(/Estimation indicative/)).toHaveLength(1);
    expect(result.textContent).toContain(`au barème du ${formatScaleDate(EMOLUMENT_SCALE_DATE)}`);
    expect(result.textContent).toContain("cahier des conditions de vente");
    expect(screen.getByRole("link", { name: "Voir les ventes" }).getAttribute("href")).toBe(
      "/sales",
    );
  });

  it("annonce le total dans une région aria-live polie", () => {
    render(<FeesSimulator />);
    const live = screen.getByText(/€/, { selector: "[aria-live]" });
    expect(live.getAttribute("aria-live")).toBe("polite");
  });

  it("règle le prix au curseur, qui efface une saisie refusée", () => {
    render(<FeesSimulator />);
    const before = total();
    const slider = field("Prix d’adjudication, curseur");
    expect(slider.value).toBe("100000");
    fireEvent.change(field("Prix d’adjudication"), { target: { value: "beaucoup" } });
    fireEvent.change(slider, { target: { value: "150000" } });
    expect(digits(field("Prix d’adjudication"))).toBe("150000");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(total()).not.toBe(before);
    // Le champ accepte plus que la course du curseur.
    fireEvent.change(field("Prix d’adjudication"), { target: { value: "900000" } });
    expect(slider.value).toBe(slider.getAttribute("max"));
    expect(slider.getAttribute("aria-valuetext")).toBe(euroWhole.format(900_000));
  });

  it("garde les centimes d'un montant à l'affichage", () => {
    render(<FeesSimulator />);
    const fees = field("Frais préalables de la procédure");
    fireEvent.change(fees, { target: { value: "4200,55" } });
    fireEvent.blur(fees);
    expect(fees.value).toMatch(/^4\s200,55$/);
  });
});

describe("liste des départements", () => {
  it("contient 101 départements dont chaque code est reconnu par departmentCode", () => {
    expect(FEES_SIMULATOR_DEPARTMENTS).toHaveLength(101);
    for (const { code } of FEES_SIMULATOR_DEPARTMENTS) {
      expect(departmentCode(code)).toBe(code);
    }
  });
});

describe("formatScaleDate", () => {
  it("formate une date jj/mm/aaaa", () => {
    expect(formatScaleDate("09/10/2026")).toBe("9 octobre 2026");
  });
  it("renvoie le texte d'origine s'il n'a pas le bon format", () => {
    expect(formatScaleDate("octobre 2026")).toBe("octobre 2026");
  });
});

describe("lecture d'un montant saisi", () => {
  const price = () => screen.getByLabelText<HTMLInputElement>("Prix d’adjudication");
  const total = () => screen.getByText("Coût total", { selector: "p" }).nextSibling?.textContent;

  it("lit « 150.000 », « 150 000 € » et « 150k » comme 150000", () => {
    render(<FeesSimulator />);
    fireEvent.change(price(), { target: { value: "150000" } });
    const expected = total();
    for (const value of ["150.000", "150\u202f000\u00a0€", "150k"]) {
      fireEvent.change(price(), { target: { value: "1" } });
      fireEvent.change(price(), { target: { value } });
      expect(price().value).toBe(value);
      expect(total()).toBe(expected);
    }
  });

  it("dit une saisie illisible et garde le montant d'avant la saisie", () => {
    render(<FeesSimulator />);
    const before = total();
    fireEvent.change(price(), { target: { value: "15" } });
    fireEvent.change(price(), { target: { value: "15 à 20" } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(total()).toBe(before);
    fireEvent.blur(price());
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toMatch(/^Montant illisible/);
    expect(price().getAttribute("aria-describedby")).toContain(alert.id);
    expect(total()).toBe(before);
    expect(digits(price())).toBe("100000");
    fireEvent.change(price(), { target: { value: "120000" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

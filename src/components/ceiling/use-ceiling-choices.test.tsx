// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CeilingUserChoices } from "@/lib/bid-ceiling-defaults";
import { summarizeWorksBreakdown, type WorksBreakdownItem } from "@/lib/works-breakdown";
import {
  ceilingStorageKey,
  choicesWithoutWorksBreakdown,
  choicesWithWorksBreakdown,
  parseCeilingChoices,
  useCeilingChoices,
} from "./use-ceiling-choices";

const breakdown: WorksBreakdownItem[] = [
  { id: "a", kind: "toiture", label: "", quantity: "1", unit: "forfait", unitCost: "8000" },
  { id: "b", kind: "autre", label: "Portail", quantity: "2", unit: "u", unitCost: "450,5" },
];

function installLocalStorage() {
  const values = new Map<string, string>();
  const storage: Storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
    key: (index) => [...values.keys()][index] ?? null,
    get length() {
      return values.size;
    },
  };
  Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
}

beforeEach(installLocalStorage);
afterEach(cleanup);

describe("parseCeilingChoices", () => {
  it("restores the notarial fees the user read in the conditions of the sale", () => {
    expect(
      parseCeilingChoices({
        consignation: 12_000,
        negotiationFeeRatePct: 4.5,
        advertisingFees: 1_200,
        // A negative or non-numeric stored value is dropped, like every other number field.
        lawyerFees: -1,
      }),
    ).toEqual({ consignation: 12_000, negotiationFeeRatePct: 4.5, advertisingFees: 1_200 });
    expect(parseCeilingChoices({ negotiationFeeRatePct: "4,5" })).toEqual({});
  });

  it("relit un montant comme son champ, sans toucher aux taux ni aux durées", () => {
    const rates = { financingRatePct: 4.125, registrationRatePct: 5.807, releaseMonths: 1.125 };
    expect(parseCeilingChoices({ fpt: 5.807, ...rates })).toEqual({ fpt: 5_807, ...rates });
    // Montants ordinaires, et une écriture que le champ refuse : inchangés.
    const amounts = {
      lawyerFees: 1234.5,
      monthlyRent: 0,
      monthlyCharges: 0.5,
      releaseCost: 5.80665,
    };
    expect(parseCeilingChoices(amounts)).toEqual(amounts);
  });

  it("restores the works breakdown next to the other choices", () => {
    const choices = parseCeilingChoices({
      project: "louer",
      works: { key: "devis", amount: 8_901 },
      worksBreakdown: breakdown,
    });

    expect(choices.project).toBe("louer");
    expect(choices.works).toEqual({ key: "devis", amount: 8_901, months: null });
    expect(choices.worksBreakdown).toEqual(breakdown);
  });

  it("ignores a stored breakdown that is not a list of postes", () => {
    expect(parseCeilingChoices({ worksBreakdown: "abc" })).toEqual({});
    expect(parseCeilingChoices({ worksBreakdown: [] })).toEqual({});
    expect(parseCeilingChoices({ worksBreakdown: [{ kind: "toiture", unitCost: 9 }] })).toEqual({
      worksBreakdown: [
        { id: "poste-0", kind: "toiture", label: "", quantity: "", unit: "", unitCost: "" },
      ],
    });
  });

  it("keeps a breakdown out of the choices sent with a saved report", () => {
    const withBreakdown = parseCeilingChoices({
      project: "habiter",
      works: { key: "devis", amount: 8_901 },
      worksBreakdown: breakdown,
    });

    const sent = choicesWithoutWorksBreakdown(withBreakdown);

    expect("worksBreakdown" in sent).toBe(false);
    expect(sent).toEqual({
      project: "habiter",
      works: { key: "devis", amount: 8_901, months: null },
    });
    // The caller's own choices are untouched.
    expect(withBreakdown.worksBreakdown).toHaveLength(2);
  });
});

describe("détail des travaux relu", () => {
  const poste = (quantity: string, unitCost: string) => ({
    id: "a",
    kind: "toiture",
    label: "",
    quantity,
    unit: "",
    unitCost,
  });
  const reopen = (works: unknown, ...worksBreakdown: unknown[]) =>
    parseCeilingChoices({ works, worksBreakdown });

  it("retient le total affiché, quel que soit le montant enregistré avec les postes", () => {
    const choices = reopen({ key: "devis", amount: 12 }, poste("1", "12.000"));
    expect(choices.works).toMatchObject({ key: "devis", amount: 12_000 });
    expect(summarizeWorksBreakdown(choices.worksBreakdown!).total).toBe(12_000);
    expect(reopen(undefined, poste("1", "12.000")).works).toEqual({ key: "devis", amount: 12_000 });
  });

  it("garde le compte d'une quantité « 1.500 »", () => {
    const choices = reopen({ key: "devis", amount: 150 }, poste("1.500", "100"));
    expect(choices.works?.amount).toBe(150);
    expect(summarizeWorksBreakdown(choices.worksBreakdown!).total).toBe(150);
  });

  it("ne remplace ni un scénario ni « Aucun travaux » choisis après le détail", () => {
    for (const works of [
      { key: "confort", amount: 72_000 },
      { key: "aucun", amount: 0 },
    ])
      expect(reopen(works, poste("1", "8000")).works).toMatchObject(works);
  });

  it("ne touche pas au montant quand aucun poste n'est complet", () => {
    expect(reopen({ key: "devis", amount: 9_000 }, poste("", "")).works?.amount).toBe(9_000);
  });
});

describe("budget travaux issu du détail", () => {
  const cost = (unitCost: string) => [{ ...breakdown[0], unitCost }];
  const typed = (choices: CeilingUserChoices, ...costs: string[]) =>
    costs.reduce((next, value) => choicesWithWorksBreakdown(next, cost(value)), choices);
  const none = { key: "aucun", amount: 0 };

  it("suit le total, et disparaît avec lui", () => {
    const choices = typed({}, "8000");
    expect(choices.works).toEqual({ key: "devis", amount: 8_000 });
    expect(typed(choices, "800", "80", "8", "").works).toEqual(none);
    expect(choicesWithWorksBreakdown(choices, [])).toEqual({ works: none });
  });

  it("garde un scénario au m², ou le montant du profil, tant qu'aucun poste n'est complet", () => {
    for (const works of [
      { key: "confort", amount: 72_000 },
      { key: "devis", amount: 30_000 },
    ] as const)
      expect(typed({ works }, "").works).toEqual(works);
    const chosen: CeilingUserChoices = {
      ...typed({}, "8000"),
      works: { key: "confort", amount: 72_000 },
    };
    expect(typed(chosen, "").works).toEqual({ key: "confort", amount: 72_000 });
  });

  it("rend le budget qu'il a remplacé quand le total disparaît, même après une réouverture", () => {
    for (const works of [
      { key: "confort", amount: 72_000, months: null },
      { key: "devis", amount: 30_000, months: null },
    ] as const) {
      const detailed = typed({ works }, "8", "80", "8000");
      expect(detailed.works).toEqual({ key: "devis", amount: 8_000 });
      const reopened = parseCeilingChoices(JSON.parse(JSON.stringify(detailed)));
      expect(typed(reopened, "").works).toEqual(works);
      expect(choicesWithWorksBreakdown(reopened, [])).toEqual({ works });
      expect(choicesWithoutWorksBreakdown(reopened)).toEqual({
        works: { key: "devis", amount: 8_000, months: null },
      });
    }
  });

  it("rend le dernier scénario choisi, pas le premier", () => {
    const first = typed({ works: { key: "confort", amount: 72_000 } }, "8000");
    const premium = { key: "premium", amount: 92_500 } as const;
    expect(typed({ ...first, works: premium }, "9000", "").works).toEqual(premium);
  });

  it("garde le scénario remplacé quand les hypothèses sont réinitialisées", () => {
    const works = { key: "confort", amount: 72_000 } as const;
    const hook = renderHook(() => useCeilingChoices("account-a", "sale-1"));
    act(() => hook.result.current.update(() => typed({ works }, "8000")));
    act(() => hook.result.current.reset());
    expect(typed(hook.result.current.choices, "").works).toEqual(works);
  });
});

describe("useCeilingChoices with a works breakdown", () => {
  it("saves the breakdown where the calculator saves its hypotheses, and restores it", () => {
    const first = renderHook(() => useCeilingChoices("account-a", "sale-1"));
    act(() =>
      first.result.current.update((choices) => ({ ...choices, worksBreakdown: breakdown })),
    );

    const stored = JSON.parse(
      window.localStorage.getItem(ceilingStorageKey("account-a", "sale-1")) ?? "null",
    );
    expect(stored.worksBreakdown).toEqual(breakdown);
    first.unmount();

    const second = renderHook(() => useCeilingChoices("account-a", "sale-1"));
    expect(second.result.current.choices.worksBreakdown).toEqual(breakdown);
  });

  it("does not share the breakdown between sales or between accounts", () => {
    const first = renderHook(() => useCeilingChoices("account-a", "sale-1"));
    act(() =>
      first.result.current.update((choices) => ({ ...choices, worksBreakdown: breakdown })),
    );
    first.unmount();

    expect(
      renderHook(() => useCeilingChoices("account-a", "sale-2")).result.current.choices,
    ).toEqual({});
    expect(
      renderHook(() => useCeilingChoices("account-b", "sale-1")).result.current.choices,
    ).toEqual({});
  });

  it("keeps the budget and its breakdown when the hypotheses are reset", () => {
    const hook = renderHook(() => useCeilingChoices("account-a", "sale-1"));
    act(() =>
      hook.result.current.update((choices) => ({
        ...choices,
        project: "revendre",
        works: { key: "devis", amount: 8_901 },
        worksBreakdown: breakdown,
      })),
    );

    act(() => hook.result.current.reset());

    expect(hook.result.current.choices).toEqual({
      works: { key: "devis", amount: 8_901 },
      worksBreakdown: breakdown,
    });
  });
});

describe("useCeilingChoices with defaults", () => {
  const defaults = { works: { key: "rafraichissement" as const, amount: 10_200 } };

  it("starts from the defaults when the visitor has chosen nothing", () => {
    window.localStorage.setItem(ceilingStorageKey("guest-demo", "sale-1"), "{}");
    const { result } = renderHook(() => useCeilingChoices("guest-demo", "sale-1", defaults));
    expect(result.current.choices.works).toEqual(defaults.works);
  });

  it("keeps the visitor's own choice over the defaults", () => {
    window.localStorage.setItem(
      ceilingStorageKey("guest-demo", "sale-1"),
      JSON.stringify({ works: { key: "aucun", amount: 0 } }),
    );
    const { result } = renderHook(() => useCeilingChoices("guest-demo", "sale-1", defaults));
    expect(result.current.choices.works).toEqual({ key: "aucun", amount: 0, months: null });
  });
});

describe("useCeilingChoices sur une page rendue par le serveur", () => {
  const key = ceilingStorageKey("guest-demo", "sale-1");
  const defaults: CeilingUserChoices = { project: "habiter" };
  function Project() {
    return <p>{useCeilingChoices("guest-demo", "sale-1", defaults).choices.project}</p>;
  }

  it("s'hydrate sans erreur, puis montre le choix enregistré, intact", async () => {
    const stored = JSON.stringify({ project: "louer" });
    window.localStorage.setItem(key, stored);
    const container = document.createElement("div");
    container.innerHTML = renderToString(<Project />);
    expect(container.textContent).toBe("habiter");

    const errors: unknown[] = [];
    const root = await act(async () =>
      hydrateRoot(container, <Project />, { onRecoverableError: (error) => errors.push(error) }),
    );
    expect(errors).toEqual([]);
    expect(container.textContent).toBe("louer");
    expect(window.localStorage.getItem(key)).toBe(stored);
    act(() => root.unmount());
  });

  it("lit le choix enregistré dès le premier rendu d'une fiche affichée par le navigateur", () => {
    window.localStorage.setItem(key, JSON.stringify({ project: "louer" }));
    const seen: unknown[] = [];
    renderHook(() => seen.push(useCeilingChoices("guest-demo", "sale-1").choices.project));
    expect(seen[0]).toBe("louer");
  });
});

describe("useCeilingChoices with an investor profile", () => {
  const profile: CeilingUserChoices = { project: "revendre", customMarginPct: 18 };
  const key = ceilingStorageKey("account-a", "sale-1");

  it("starts from the profile when the visitor has chosen nothing on this sale", () => {
    const { result } = renderHook(() => useCeilingChoices("account-a", "sale-1", {}, profile));
    expect(result.current.choices).toEqual(profile);
  });

  it("keeps the choices made on this sale over the profile, and lets the profile fill the gaps", () => {
    window.localStorage.setItem(key, JSON.stringify({ project: "louer" }));
    const { result } = renderHook(() => useCeilingChoices("account-a", "sale-1", {}, profile));
    expect(result.current.choices).toEqual({ project: "louer", customMarginPct: 18 });
  });

  it("ranks the profile under the page defaults", () => {
    const defaults = { customMarginPct: 9 };
    const { result } = renderHook(() =>
      useCeilingChoices("guest-demo", "sale-1", defaults, profile),
    );
    expect(result.current.choices).toEqual({ project: "revendre", customMarginPct: 9 });
  });

  it("applies a profile that arrives after the first render while nothing was touched", () => {
    const { result, rerender } = renderHook(
      ({ current }) => useCeilingChoices("account-a", "sale-1", {}, current),
      { initialProps: { current: {} as typeof profile | Record<string, never> } },
    );
    expect(result.current.choices).toEqual({});
    rerender({ current: profile });
    expect(result.current.choices).toEqual(profile);
  });

  it("does not write the profile to the browser just because the sale was looked at", () => {
    renderHook(() => useCeilingChoices("account-a", "sale-1", {}, profile));
    expect(window.localStorage.getItem(key)).toBeNull();
  });

  it("does not overwrite what the visitor changed when the profile changes later", () => {
    const { result, rerender } = renderHook(
      ({ current }: { current: CeilingUserChoices }) =>
        useCeilingChoices("account-a", "sale-1", {}, current),
      { initialProps: { current: profile } },
    );
    act(() => result.current.update((choices) => ({ ...choices, customMarginPct: 25 })));
    rerender({ current: { project: "louer", customMarginPct: 5 } });
    expect(result.current.choices).toEqual({ project: "revendre", customMarginPct: 25 });
    expect(JSON.parse(window.localStorage.getItem(key) ?? "null")).toEqual({
      project: "revendre",
      customMarginPct: 25,
    });
  });

  it("goes back to the profile when the hypotheses are reset, keeping the works budget", () => {
    const { result } = renderHook(() => useCeilingChoices("account-a", "sale-1", {}, profile));
    act(() =>
      result.current.update((choices) => ({
        ...choices,
        project: "habiter",
        customMarginPct: 3,
        works: { key: "devis", amount: 8_901 },
      })),
    );
    act(() => result.current.reset());
    expect(result.current.choices).toEqual({ ...profile, works: { key: "devis", amount: 8_901 } });
  });
});

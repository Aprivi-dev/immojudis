"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { CeilingUserChoices } from "@/lib/bid-ceiling-defaults";
import { CEILING_LIMITS, type CeilingWorksKey } from "@/lib/bid-ceiling-engine";
import {
  formatNumericInput,
  readNumericInput,
  type NumericKind,
  type NumericLimits,
} from "@/lib/parse-numeric-input";
import {
  parseWorksBreakdown,
  summarizeWorksBreakdown,
  type WorksBreakdownItem,
} from "@/lib/works-breakdown";

const STORAGE_PREFIX = "immojudis:ceiling:v2";
const PROJECTS = new Set(["habiter", "louer", "revendre"]);
const PROFILES = new Set(["prudent", "equilibre", "offensif"]);
const OCCUPATIONS = new Set(["libre", "occupe", "loue", "squat", "inconnu"]);
const WORKS_KEYS = new Set(["aucun", "rafraichissement", "confort", "premium", "devis"]);

export type NumberChoice = {
  [K in keyof CeilingUserChoices]-?: NonNullable<CeilingUserChoices[K]> extends number ? K : never;
}[keyof CeilingUserChoices];

export type NumberRule = NumericLimits & { kind: NumericKind };
const EUROS: NumberRule = { kind: "amount" };
const rate = (field: keyof typeof CEILING_LIMITS): NumberRule => ({
  kind: "rate",
  ...CEILING_LIMITS[field],
});
/** Les hypothèses chiffrées : leur lecture, au champ comme dans le navigateur, et leurs limites. */
export const NUMBER_RULES: Record<NumberChoice, NumberRule> = {
  customMarginPct: rate("customMarginPct"),
  manualPricePerM2: EUROS,
  releaseMonths: rate("releaseMonths"),
  releaseCost: EUROS,
  rentedDiscountPct: rate("rentedDiscountPct"),
  fpt: EUROS,
  lawyerFees: EUROS,
  consignation: EUROS,
  negotiationFeeRatePct: rate("negotiationFeeRatePct"),
  advertisingFees: EUROS,
  registrationRatePct: rate("registrationRatePct"),
  monthlyCharges: EUROS,
  annualPropertyTax: EUROS,
  financingRatePct: rate("financingRatePct"),
  monthlyRent: EUROS,
  recoverableCharges: EUROS,
  targetNetYieldPct: rate("targetNetYieldPct"),
  sellingCostsPct: rate("sellingCostsPct"),
};

export function ceilingStorageKey(ownerId: string, saleId: string) {
  return `${STORAGE_PREFIX}:${ownerId}:${saleId}`;
}

/**
 * Un montant enregistré, tel que son champ le relit : « 5,807 » y vaut 5 807 €. Une écriture que le
 * champ refuse garde sa valeur, et le champ le dit.
 */
function storedAmount(value: number): number {
  return readNumericInput(formatNumericInput(value), "amount") ?? value;
}

/** Keeps only the known fields with valid values: stored drafts are untrusted input. */
export function parseCeilingChoices(raw: unknown): CeilingUserChoices {
  if (!raw || typeof raw !== "object") return {};
  const value = raw as Record<string, unknown>;
  const choices: CeilingUserChoices = {};
  if (PROJECTS.has(value.project as string))
    choices.project = value.project as CeilingUserChoices["project"];
  if (PROFILES.has(value.profile as string))
    choices.profile = value.profile as CeilingUserChoices["profile"];
  if (OCCUPATIONS.has(value.occupation as string))
    choices.occupation = value.occupation as CeilingUserChoices["occupation"];
  if (value.taxRegime === "vat" || value.taxRegime === "registration")
    choices.taxRegime = value.taxRegime;
  for (const field of Object.keys(NUMBER_RULES) as NumberChoice[]) {
    const number = value[field];
    if (typeof number === "number" && Number.isFinite(number) && number >= 0)
      choices[field] = NUMBER_RULES[field].kind === "amount" ? storedAmount(number) : number;
  }
  for (const field of ["works", "replacedWorks"] as const) {
    const works = value[field] as Record<string, unknown> | null | undefined;
    if (
      works &&
      WORKS_KEYS.has(works.key as string) &&
      typeof works.amount === "number" &&
      Number.isFinite(works.amount) &&
      works.amount >= 0
    ) {
      choices[field] = {
        key: works.key as CeilingWorksKey,
        amount: works.amount,
        months: typeof works.months === "number" && works.months >= 0 ? works.months : null,
      };
    }
  }
  const worksBreakdown = parseWorksBreakdown(value.worksBreakdown);
  if (worksBreakdown.length) choices.worksBreakdown = worksBreakdown;
  // Le total des postes est le budget retenu, sauf scénario (ou « Aucun travaux ») choisi ensuite.
  const { total } = summarizeWorksBreakdown(worksBreakdown);
  if (total > 0 && (!choices.works || choices.works.key === "devis"))
    choices.works = { ...choices.works, key: "devis", amount: total };
  return choices;
}

/** Les choix sans le détail des postes : celui-ci reste dans le navigateur (jamais enregistré ailleurs). */
export function choicesWithoutWorksBreakdown(choices: CeilingUserChoices): CeilingUserChoices {
  const copy = { ...choices };
  delete copy.worksBreakdown;
  delete copy.replacedWorks;
  return copy;
}

/**
 * « Détail de vos travaux » modifié : le total des postes devient le budget travaux. Quand ce total
 * disparaît, le budget qu'il avait remplacé revient (« Aucun travaux » s'il n'y en avait pas).
 */
export function choicesWithWorksBreakdown(
  choices: CeilingUserChoices,
  items: WorksBreakdownItem[],
): CeilingUserChoices {
  const next = items.length
    ? { ...choices, worksBreakdown: items }
    : choicesWithoutWorksBreakdown(choices);
  const { total } = summarizeWorksBreakdown(items);
  const budgetFromItems =
    choices.works?.key === "devis" &&
    summarizeWorksBreakdown(choices.worksBreakdown ?? []).total > 0;
  if (total > 0) {
    if (!budgetFromItems) next.replacedWorks = choices.works;
    next.works = { key: "devis", amount: total };
  } else if (budgetFromItems) {
    next.works = choices.replacedWorks ?? { key: "aucun", amount: 0 };
    delete next.replacedWorks;
  }
  return next;
}

/**
 * Per user and per sale, the choices survive a reload; storage failures are ignored.
 *
 * Starting hypotheses, from the weakest to the strongest source:
 * 1. `profile`: the account's investor profile (n° 93), already turned into choices for this sale;
 * 2. `defaults`: the example page's works level;
 * 3. what the visitor chose on this sale, which always wins (« modifiable par vente »).
 *
 * Nothing is written to the browser until the visitor changes something (`update`, `reset`): looking
 * at a sale must not freeze the profile into it, so a profile edited later still reaches the sales
 * the visitor only looked at. The profile may arrive after the first render (it is read from the
 * account): while the visitor has touched nothing, it is applied as soon as it is there.
 *
 * The server cannot read the stored choices: a page it renders shows the starting hypotheses until
 * hydration, then the stored ones. A sale rendered in the browser reads them on its first render.
 */
export function useCeilingChoices(
  ownerId: string,
  saleId: string,
  defaults: CeilingUserChoices = NO_DEFAULTS,
  profile: CeilingUserChoices = NO_DEFAULTS,
) {
  const key = ceilingStorageKey(ownerId, saleId);
  const profileSignature = JSON.stringify(profile);
  const storageReadable = useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false,
  );
  const initialState = (): ChoicesState => {
    const start = { ...profile, ...defaults };
    return {
      key,
      storageReadable,
      profileSignature,
      start,
      touched: false,
      choices: storageReadable ? { ...start, ...readChoices(key) } : start,
    };
  };
  const [state, setState] = useState<ChoicesState>(initialState);
  if (
    state.key !== key ||
    state.storageReadable !== storageReadable ||
    (state.profileSignature !== profileSignature && !state.touched)
  ) {
    setState(initialState());
  }

  useEffect(() => {
    if (!state.touched) return;
    try {
      window.localStorage.setItem(state.key, JSON.stringify(state.choices));
    } catch {
      /* private window or quota: the choices stay in memory */
    }
  }, [state]);

  const update = useCallback(
    (change: (choices: CeilingUserChoices) => CeilingUserChoices) =>
      setState((current) => ({ ...current, touched: true, choices: change(current.choices) })),
    [],
  );
  const reset = useCallback(
    () =>
      setState((current) => ({
        ...current,
        touched: true,
        choices: choicesAfterReset(current),
      })),
    [],
  );
  const resetChoices = useMemo(() => choicesAfterReset(state), [state]);
  return { choices: state.choices, resetChoices, update, reset };
}

/**
 * Les hypothèses de départ, avec les travaux actuels : le budget et son détail sont des saisies de
 * l'utilisateur, que « réinitialiser » n'efface pas.
 */
function choicesAfterReset({ start, choices }: ChoicesState): CeilingUserChoices {
  return {
    ...start,
    works: choices.works,
    ...(choices.worksBreakdown
      ? { worksBreakdown: choices.worksBreakdown, replacedWorks: choices.replacedWorks }
      : {}),
  };
}

type ChoicesState = {
  key: string;
  /** Faux pour le serveur et l'hydratation : les choix enregistrés ne sont pas encore lus. */
  storageReadable: boolean;
  profileSignature: string;
  /** Le profil et les choix de départ de la page : « réinitialiser » y revient. */
  start: CeilingUserChoices;
  /** Vrai dès que le visiteur a changé quelque chose sur cette vente : seul cas où l'on écrit. */
  touched: boolean;
  choices: CeilingUserChoices;
};

const NO_DEFAULTS: CeilingUserChoices = {};

const subscribeToNothing = () => () => undefined;

function readChoices(key: string): CeilingUserChoices {
  try {
    return parseCeilingChoices(JSON.parse(window.localStorage.getItem(key) ?? "null"));
  } catch {
    return {};
  }
}

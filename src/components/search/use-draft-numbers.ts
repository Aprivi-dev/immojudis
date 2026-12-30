import type { ChangeEvent, Dispatch, SetStateAction } from "react";
import { useTypingField } from "@/hooks/use-typing-field";
import {
  draftNumberError,
  draftRangeError,
  inSameRange,
  typeDraftNumber,
  type DraftNumberField,
  type SearchDraft,
} from "./search-page-state";

/** Dans `panel`, le premier champ modifiable dont le critère chiffré est refusé. */
export function firstRefusedNumber(panel: HTMLElement, draft: SearchDraft) {
  const inputs = panel.querySelectorAll<HTMLInputElement>("input[data-draft-number]:enabled");
  return [...inputs].find((input) => {
    const field = input.dataset.draftNumber as DraftNumberField;
    return draftNumberError(draft, field) ?? draftRangeError(draft, field);
  });
}

/**
 * Champs des critères chiffrés : leur saisie, et l'erreur de chacun sauf pendant sa frappe. Une fourchette
 * inversée se dit une fois la frappe finie dans ses deux champs.
 */
export function useDraftNumbers(
  draft: SearchDraft,
  setDraft: Dispatch<SetStateAction<SearchDraft>>,
) {
  const { typing, track, settle } = useTypingField<DraftNumberField>();
  const errorOf = (field: DraftNumberField) => {
    if (field === typing) return null;
    const rangeInTyping = typing != null && inSameRange(typing, field);
    return draftNumberError(draft, field) ?? (rangeInTyping ? null : draftRangeError(draft, field));
  };
  return {
    errorOf,
    settle,
    /** Attributs d'un champ, reliés au message `errorId` quand il y a une erreur. */
    field: (field: DraftNumberField, errorId: string) => {
      const invalid = errorOf(field) != null;
      return {
        ...track(field),
        "data-draft-number": field,
        inputMode: "decimal",
        value: draft[field],
        onChange: (event: ChangeEvent<HTMLInputElement>) => {
          const text = event.target.value;
          setDraft((current) => typeDraftNumber(current, field, text, typing !== field));
        },
        "aria-invalid": invalid || undefined,
        "aria-describedby": invalid ? errorId : undefined,
      } as const;
    },
  };
}

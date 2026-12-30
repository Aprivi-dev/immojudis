"use client";

import type * as React from "react";
import { useId } from "react";
import { FieldError } from "@/components/ui/field-error";
import { useTypingField } from "@/hooks/use-typing-field";
import { validCalendarDay } from "@/lib/calendar-day";
import { saleDatesError, type SearchDraft } from "./search-page-state";

/**
 * Les deux dates de vente. Le champ d'une date donne un jour dès le premier chiffre de l'année
 * (« 0002-02-28 ») : le texte est gardé tel quel, et l'erreur attend la fin de la frappe.
 */
export function DateRangeFields({
  draft,
  setDraft,
}: {
  draft: SearchDraft;
  setDraft: React.Dispatch<React.SetStateAction<SearchDraft>>;
}) {
  const errorId = useId();
  const { typing, track } = useTypingField<"minSaleDate" | "maxSaleDate">();
  const error = typing ? null : saleDatesError(draft);
  const field = (name: "minSaleDate" | "maxSaleDate") => ({
    ...track(name),
    type: "date",
    value: draft[name],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      const day = event.target.value;
      setDraft((current) => ({ ...current, [name]: day }));
    },
    "aria-invalid": error ? true : undefined,
    "aria-describedby": error ? errorId : undefined,
    className: "field-line",
  });
  return (
    <div className="grid justify-items-start gap-5">
      <label className="grid w-full font-medium">
        À partir du
        <input
          {...field("minSaleDate")}
          aria-label="Date de vente minimum"
          max={validCalendarDay(draft.maxSaleDate)}
        />
      </label>
      <label className="grid w-full font-medium">
        Jusqu’au
        <input
          {...field("maxSaleDate")}
          aria-label="Date de vente maximum"
          min={validCalendarDay(draft.minSaleDate)}
        />
      </label>
      <FieldError id={errorId} message={error} />
      <button
        type="button"
        className="text-action"
        onClick={() => setDraft((c) => ({ ...c, minSaleDate: "", maxSaleDate: "" }))}
      >
        Effacer les dates
      </button>
    </div>
  );
}

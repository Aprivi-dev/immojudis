"use client";

import type * as React from "react";
import type { SearchDraft } from "./search-page-state";

export function DateRangeFields({
  draft,
  setDraft,
}: {
  draft: SearchDraft;
  setDraft: React.Dispatch<React.SetStateAction<SearchDraft>>;
}) {
  return (
    <div className="grid justify-items-start gap-5">
      <label className="grid w-full font-medium">
        À partir du
        <input
          type="date"
          aria-label="Date de vente minimum"
          value={draft.minSaleDate}
          max={draft.maxSaleDate || undefined}
          onChange={(e) =>
            setDraft((c) => ({
              ...c,
              minSaleDate: e.target.value,
              maxSaleDate: c.maxSaleDate && e.target.value > c.maxSaleDate ? "" : c.maxSaleDate,
            }))
          }
          className="field-line"
        />
      </label>
      <label className="grid w-full font-medium">
        Jusqu’au
        <input
          type="date"
          aria-label="Date de vente maximum"
          value={draft.maxSaleDate}
          min={draft.minSaleDate || undefined}
          onChange={(e) =>
            setDraft((c) => ({
              ...c,
              maxSaleDate: e.target.value,
              minSaleDate: c.minSaleDate && e.target.value < c.minSaleDate ? "" : c.minSaleDate,
            }))
          }
          className="field-line"
        />
      </label>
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

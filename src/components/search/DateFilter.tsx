"use client";

import ChevronDown from "lucide-react/dist/esm/icons/chevron-down.js";
import type * as React from "react";
import { useEffect, useId, useRef, useState } from "react";
import type { SearchDraft } from "./search-page-state";
import { saleDateRangeLabel } from "./active-filter-chips";
import { DateRangeFields } from "./DateRangeFields";

export function DateFilter({
  draft,
  setDraft,
}: {
  draft: SearchDraft;
  setDraft: React.Dispatch<React.SetStateAction<SearchDraft>>;
}) {
  const dates = saleDateRangeLabel(draft.minSaleDate, draft.maxSaleDate);
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const wasOpenRef = useRef(false);
  const contentId = useId();

  useEffect(() => {
    if (open) {
      wasOpenRef.current = true;
      contentRef.current?.querySelector<HTMLInputElement>("input")?.focus();
      return;
    }
    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      triggerRef.current?.focus();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;

    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !containerRef.current?.contains(event.target)) {
        setOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative inline-flex">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? contentId : undefined}
        onClick={() => setOpen((current) => !current)}
        // La case de la rangée de recherche (`SEARCH_CELL_CLASSES` de `SearchHeader`).
        className="flex min-h-14 cursor-pointer items-center gap-2 whitespace-nowrap border-l border-rule px-4 font-medium text-brand-navy hover:text-gold-text focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-gold-soft xl:px-5"
      >
        {dates ? <span className="sr-only">Date de vente : </span> : null}
        {dates ?? "Date de vente"}
        <ChevronDown className="h-4 w-4" />
      </button>
      {open ? (
        <div
          ref={contentRef}
          id={contentId}
          role="dialog"
          aria-label="Date de vente"
          className="absolute right-0 top-full z-50 w-64 border border-rule bg-surface p-4 shadow-lg"
        >
          <DateRangeFields draft={draft} setDraft={setDraft} />
        </div>
      ) : null}
    </div>
  );
}

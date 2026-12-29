"use client";

import { useMemo } from "react";
import { onRadioGroupKeyDown } from "@/components/ceiling/radio-group-keys";
import type { CeilingUserChoices } from "@/lib/bid-ceiling-defaults";
import {
  CEILING_PROFILES,
  computeCeilingPlan,
  type CeilingHypotheses,
} from "@/lib/bid-ceiling-engine";
import { formatPrice } from "@/lib/format";

export type ChoicesUpdate = (change: (choices: CeilingUserChoices) => CeilingUserChoices) => void;

/** Les trois niveaux de prudence du plafond ; aucun n'est coché avec une marge personnalisée. */
export function ProfilePicker({
  hypotheses,
  onChoicesChange,
}: {
  hypotheses: CeilingHypotheses;
  onChoicesChange: ChoicesUpdate;
}) {
  const selected = hypotheses.customMarginPct != null ? null : hypotheses.profile;
  const profiles = useMemo(
    () =>
      CEILING_PROFILES.map((profile) => ({
        ...profile,
        plan: computeCeilingPlan({ ...hypotheses, profile: profile.key, customMarginPct: null }),
      })),
    [hypotheses],
  );
  return (
    <div
      role="radiogroup"
      aria-label="Niveau de prudence"
      onKeyDown={onRadioGroupKeyDown}
      className="flex flex-wrap gap-x-7"
    >
      {profiles.map((profile, index) => {
        const active = profile.key === selected;
        // Un seul arrêt de Tab : le profil coché, ou le premier quand la marge est personnalisée.
        const stop = selected == null ? index === 0 : active;
        return (
          <button
            key={profile.key}
            type="button"
            role="radio"
            aria-checked={active}
            tabIndex={stop ? 0 : -1}
            onClick={() =>
              onChoicesChange((choices) => ({
                ...choices,
                profile: profile.key,
                customMarginPct: null,
              }))
            }
            className="point-tab"
          >
            {profile.label}
            <span className="sr-only">
              {" : "}
              {profile.plan.available && profile.plan.reachable
                ? formatPrice(profile.plan.maxBid)
                : "aucun plafond"}
            </span>
          </button>
        );
      })}
    </div>
  );
}

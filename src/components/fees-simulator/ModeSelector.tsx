"use client";

import { useId } from "react";

export type SimulatorMode = "cost" | "budget" | "surenchere";

const SIMULATOR_MODES: ReadonlyArray<{
  value: SimulatorMode;
  label: string;
  hint: string;
}> = [
  { value: "cost", label: "Prix vers coût total", hint: "Je connais le prix d’adjudication" },
  { value: "budget", label: "Budget vers prix maximal", hint: "J’ai un budget total" },
  { value: "surenchere", label: "Surenchère du dixième", hint: "Après une adjudication" },
];

/**
 * Choix du calcul : un groupe de boutons radio natifs (flèches du clavier, un seul arrêt de tabulation,
 * annonce « 1 sur 3 » par les lecteurs d'écran), une ligne par calcul, un point plein devant celui en
 * cours. Seul le mode actif est dans la page.
 */
export function ModeSelector({
  mode,
  onChange,
}: {
  mode: SimulatorMode;
  onChange: (mode: SimulatorMode) => void;
}) {
  const name = useId();
  return (
    <fieldset className="mt-10 min-w-0 lg:mt-12">
      <legend className="mb-3 font-semibold">Que voulez-vous calculer&nbsp;?</legend>
      <div className="border-t-2 border-brand-navy">
        {SIMULATOR_MODES.map((item) => (
          <label
            key={item.value}
            className="grid min-h-14 cursor-pointer grid-cols-[1.375rem_minmax(0,1fr)] items-center gap-x-2 border-b border-rule py-2 font-medium hover:text-gold-text has-checked:font-semibold has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-gold-soft sm:grid-cols-[1.375rem_minmax(0,1fr)_auto]"
          >
            <input
              type="radio"
              name={name}
              value={item.value}
              checked={mode === item.value}
              onChange={() => onChange(item.value)}
              className="peer sr-only"
            />
            <span
              aria-hidden
              className="size-2.5 border-[1.5px] border-current peer-checked:border-gold peer-checked:bg-gold"
            />
            <span>{item.label}</span>
            <span className="text-sm text-ink-soft max-sm:col-start-2">{item.hint}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

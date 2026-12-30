"use client";

import type { ReactNode } from "react";

export type AdminTab<Id extends string> = { readonly id: Id; readonly label: string };

/**
 * Barre d'onglets de toutes les vues admin : rôles ARIA, un seul onglet dans l'ordre de tabulation,
 * flèches, Début et Fin. L'onglet actif est souligné, jamais plein : l'or plein est réservé à l'action
 * principale. Le panneau associé est `AdminTabPanel` ; l'onglet tenu dans l'adresse, `useAdminTabParam`.
 */
export function AdminTabs<Id extends string>({
  label,
  tabs,
  active,
  onSelect,
  counts,
  disabled = false,
}: {
  /** Nom accessible de la barre. */
  label: string;
  tabs: readonly AdminTab<Id>[];
  /** `null` tant que l'onglet demandé dans l'adresse n'est pas lu (`useAdminTabParam`). */
  active: Id | null;
  onSelect: (id: Id) => void;
  /** Nombre d'éléments à traiter, entre parenthèses ; absent tant qu'il n'est pas connu. */
  counts?: Partial<Record<Id, number | null>>;
  /** Bloque les autres onglets (saisie non enregistrée dans l'onglet ouvert). */
  disabled?: boolean;
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className="flex gap-1 overflow-x-auto border-b border-brand-navy/14"
    >
      {tabs.map((item, index) => {
        const selected = active === item.id;
        const count = counts?.[item.id];
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            id={`tab-${item.id}`}
            aria-selected={selected}
            // Le panneau d'un autre onglet peut ne pas exister : seul l'onglet actif pointe vers le sien.
            aria-controls={selected ? `panel-${item.id}` : undefined}
            tabIndex={selected || (active === null && index === 0) ? 0 : -1}
            disabled={disabled && !selected}
            className={`min-h-11 shrink-0 border-b-2 px-4 py-2.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-gold-soft disabled:cursor-not-allowed disabled:opacity-55 ${
              selected
                ? "border-gold-soft text-gold-text"
                : "border-transparent text-ink-soft enabled:hover:text-brand-navy"
            }`}
            onClick={() => onSelect(item.id)}
            onKeyDown={(event) => {
              const target =
                event.key === "ArrowRight"
                  ? (index + 1) % tabs.length
                  : event.key === "ArrowLeft"
                    ? (index - 1 + tabs.length) % tabs.length
                    : event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? tabs.length - 1
                        : null;
              if (target === null) return;
              event.preventDefault();
              if (disabled) return;
              const next = tabs[target];
              onSelect(next.id);
              document.getElementById(`tab-${next.id}`)?.focus();
            }}
          >
            {item.label}
            {count != null ? ` (${count})` : ""}
          </button>
        );
      })}
    </div>
  );
}

export function AdminTabPanel({
  tab,
  hidden,
  className,
  children,
}: {
  tab: string;
  hidden?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      role="tabpanel"
      id={`panel-${tab}`}
      aria-labelledby={`tab-${tab}`}
      hidden={hidden}
      className={className}
    >
      {children}
    </div>
  );
}

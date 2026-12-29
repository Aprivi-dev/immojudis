"use client";

import Plus from "lucide-react/dist/esm/icons/plus.js";
import Trash2 from "lucide-react/dist/esm/icons/trash-2.js";
import { useEffect, useId, useRef, useState } from "react";
import { onWorksBreakdownOpenRequest } from "@/components/sale-detail/works-breakdown-open";
import { useNumericDraft } from "@/hooks/use-numeric-draft";
import { formatPrice } from "@/lib/format";
import {
  emptyWorksBreakdownItem,
  MAX_WORKS_BREAKDOWN_ITEMS,
  summarizeWorksBreakdown,
  WORKS_BREAKDOWN_KINDS,
  WORKS_BREAKDOWN_LIMITS,
  WORKS_BREAKDOWN_NUMBERS,
  worksBreakdownKindLabel,
  worksBreakdownLineTotal,
  type WorksBreakdownItem,
} from "@/lib/works-breakdown";

type EditableField = "kind" | "label" | "quantity" | "unit" | "unitCost";

const INPUT_CLASS =
  "min-h-11 w-full border-b border-field-border bg-transparent text-lg tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft";

/**
 * « Détail de vos travaux » (point 74) : panneau facultatif où l'utilisateur chiffre lui-même ses
 * postes. Aucun prix, aucune valeur par défaut, aucun montant suggéré : il saisit quantité, unité et
 * coût unitaire, et le total (renvoyé par `onChange`) alimente le budget travaux du calcul. Les
 * montants sont les siens, sans valeur de devis ; aucune notion fiscale.
 */
export function WorksBreakdownPanel({
  items,
  onChange,
  replacedScenario,
}: {
  items: readonly WorksBreakdownItem[];
  onChange: (items: WorksBreakdownItem[]) => void;
  /** Nom du scénario que ce total remplace dans le calcul. */
  replacedScenario?: string;
}) {
  const componentId = useId();
  const panelId = `${componentId}-panel`;
  const titleId = `${componentId}-title`;
  const [open, setOpen] = useState(items.length > 0);
  // « Ouvrir le détail des travaux » de « Ma liste pour la visite » : le panneau monté s'ouvre.
  useEffect(() => onWorksBreakdownOpenRequest(() => setOpen(true)), []);
  const nextId = useRef(0);
  const addButton = useRef<HTMLButtonElement>(null);
  // Poste qui vient d'être ajouté : son champ « Poste » prend le focus.
  const [focusId, setFocusId] = useState<string | null>(null);
  const summary = summarizeWorksBreakdown(items);
  const atLimit = items.length >= MAX_WORKS_BREAKDOWN_ITEMS;

  const addItem = () => {
    if (atLimit) return;
    nextId.current += 1;
    const id = `poste-${Date.now().toString(36)}-${nextId.current}`;
    setFocusId(id);
    onChange([...items, emptyWorksBreakdownItem(id)]);
  };

  const updateItem = (id: string, field: EditableField, value: string) =>
    onChange(items.map((item) => (item.id === id ? { ...item, [field]: value } : item)));

  const removeItem = (id: string) => {
    onChange(items.filter((item) => item.id !== id));
    addButton.current?.focus();
  };

  return (
    <div className="mt-6">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((current) => !current)}
        className="ruled-link w-full text-left aria-expanded:after:rotate-90"
      >
        Détailler les travaux
      </button>

      {open ? (
        <div id={panelId} role="group" aria-labelledby={titleId} className="grid gap-6 pb-8 pt-2">
          <div>
            <h4 id={titleId} className="title-row">
              Détail de vos travaux
            </h4>
            <p className="mt-2 max-w-[78ch] leading-relaxed text-ink-soft">
              Montants saisis par vous, sans valeur de devis. Immojudis ne propose aucun prix :
              chaque quantité et chaque coût viennent de vous. Le total est reporté dans votre
              budget travaux.
            </p>
          </div>

          {items.length === 0 ? (
            <p className="text-ink-soft">
              Aucun poste pour l’instant. Ajoutez les postes de travaux que vous envisagez.
            </p>
          ) : (
            <ul className="border-b border-rule" aria-label="Postes de vos travaux">
              {items.map((item, index) => (
                <WorksBreakdownRow
                  key={item.id}
                  item={item}
                  position={index + 1}
                  autoFocus={focusId === item.id}
                  onFocused={() => setFocusId(null)}
                  onChange={(field, value) => updateItem(item.id, field, value)}
                  onRemove={() => removeItem(item.id)}
                />
              ))}
            </ul>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <button
              ref={addButton}
              type="button"
              onClick={addItem}
              disabled={atLimit}
              className="text-action disabled:cursor-not-allowed disabled:opacity-60"
            >
              <Plus className="h-4 w-4" aria-hidden />
              Ajouter un poste
            </button>
            {atLimit ? (
              <span className="text-[15px] text-ink-soft">
                {MAX_WORKS_BREAKDOWN_ITEMS} postes au maximum.
              </span>
            ) : null}
          </div>

          <div className="border-t border-rule pt-4">
            <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
              <div>
                <p className="font-semibold">Total de vos postes</p>
                {summary.incomplete > 0 ? (
                  <p className="text-[15px] text-ink-soft">
                    {summary.incomplete} poste{summary.incomplete > 1 ? "s" : ""} à compléter
                    (poste, quantité et coût) :{" "}
                    {summary.incomplete > 1 ? "ils ne comptent" : "il ne compte"} pas dans le total.
                  </p>
                ) : null}
              </div>
              <p role="status" aria-label="Total de vos postes" className="figure text-[2.25rem]">
                {summary.complete > 0 ? formatPrice(summary.total) : "—"}
              </p>
            </div>
            <p aria-live="polite" className="text-ink-soft">
              {replacedScenario
                ? `Ce total remplace votre scénario « ${replacedScenario} ».`
                : null}
            </p>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function WorksBreakdownRow({
  item,
  position,
  autoFocus,
  onFocused,
  onChange,
  onRemove,
}: {
  item: WorksBreakdownItem;
  position: number;
  autoFocus: boolean;
  onFocused: () => void;
  onChange: (field: EditableField, value: string) => void;
  onRemove: () => void;
}) {
  const name = `poste ${position}${item.kind ? ` (${worksBreakdownKindLabel(item.kind)})` : ""}`;
  const total = worksBreakdownLineTotal(item);
  const selectRef = useRef<HTMLSelectElement>(null);

  useEffect(() => {
    if (!autoFocus) return;
    selectRef.current?.focus();
    onFocused();
  }, [autoFocus, onFocused]);

  return (
    <li className="grid gap-5 border-t border-rule py-5">
      <div className="flex items-end gap-2">
        <label className="grid min-w-0 flex-1 gap-1">
          <span className="font-medium">Poste {position}</span>
          <select
            ref={selectRef}
            value={item.kind}
            onChange={(event) => onChange("kind", event.target.value)}
            aria-label={`Type, ${name}`}
            className={INPUT_CLASS}
          >
            <option value="" disabled>
              Choisir un poste
            </option>
            {WORKS_BREAKDOWN_KINDS.map((kind) => (
              <option key={kind.key} value={kind.key}>
                {kind.label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Retirer le ${name} du détail`}
          className="grid size-11 shrink-0 cursor-pointer place-items-center hover:text-gold-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold-soft"
        >
          <Trash2 className="h-4 w-4" aria-hidden />
        </button>
      </div>

      {item.kind === "autre" ? (
        <label className="grid gap-1">
          <span className="font-medium">Précision (facultatif)</span>
          <input
            value={item.label}
            maxLength={WORKS_BREAKDOWN_LIMITS.label}
            onChange={(event) => onChange("label", event.target.value)}
            aria-label={`Précision, ${name}`}
            className={INPUT_CLASS}
          />
        </label>
      ) : null}

      <div className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
        <WorksNumberField
          label="Quantité"
          name={`Quantité, ${name}`}
          field="quantity"
          value={item.quantity}
          onChange={(value) => onChange("quantity", value)}
        />
        <label className="grid content-start gap-1">
          <span className="font-medium">Unité</span>
          <input
            value={item.unit}
            maxLength={WORKS_BREAKDOWN_LIMITS.unit}
            onChange={(event) => onChange("unit", event.target.value)}
            aria-label={`Unité, ${name}`}
            className={INPUT_CLASS}
          />
        </label>
        <WorksNumberField
          label="Coût unitaire (€)"
          name={`Coût unitaire, ${name}`}
          field="unitCost"
          value={item.unitCost}
          onChange={(value) => onChange("unitCost", value)}
        />
        <div className="grid content-start gap-1">
          <span className="font-medium">Total du poste</span>
          <output
            aria-label={`Total, ${name}`}
            className="flex min-h-11 items-center font-semibold tabular-nums"
          >
            {total != null ? formatPrice(total) : "À compléter"}
          </output>
        </div>
      </div>
    </li>
  );
}

function WorksNumberField({
  label,
  name,
  field,
  value,
  onChange,
}: {
  label: string;
  name: string;
  field: keyof typeof WORKS_BREAKDOWN_NUMBERS;
  value: string;
  onChange: (value: string) => void;
}) {
  const { kind, ...limits } = WORKS_BREAKDOWN_NUMBERS[field];
  const { input, error } = useNumericDraft({ kind, limits, value, onChange });
  return (
    <div className="grid content-start gap-1">
      <label className="grid gap-1">
        <span className="font-medium">{label}</span>
        <input
          {...input}
          maxLength={WORKS_BREAKDOWN_LIMITS.number}
          aria-label={name}
          className={INPUT_CLASS}
        />
      </label>
      {error}
    </div>
  );
}

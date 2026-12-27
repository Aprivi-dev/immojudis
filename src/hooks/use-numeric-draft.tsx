import { useId, useState, type ChangeEvent, type KeyboardEvent } from "react";
import { FieldError } from "@/components/ui/field-error";
import { numericInputError, type NumericKind, type NumericLimits } from "@/lib/parse-numeric-input";

/**
 * Saisie d'un nombre dont la valeur retenue vit chez l'appelant. Le texte tapé reste affiché tel quel
 * jusqu'à la sortie du champ. Une saisie illisible ou hors limites n'est pas transmise : la valeur
 * d'avant la saisie est rendue, et l'erreur se dit à la sortie du champ, jamais pendant la frappe.
 */
export function useNumericDraft({
  kind,
  limits,
  value,
  shown = value,
  hintId,
  onChange,
}: {
  kind: NumericKind;
  limits?: NumericLimits;
  /** Écriture de la valeur retenue : refusée aujourd'hui, elle se dit dès l'affichage. */
  value: string;
  /** Ce que montre le champ hors de la frappe, quand ce n'est pas `value` (valeur par défaut). */
  shown?: string;
  hintId?: string;
  /** Un texte valable, vide compris. */
  onChange: (value: string) => void;
}) {
  const errorId = useId();
  const [draft, setDraft] = useState<{ text: string; before: string } | null>(null);
  const [problem, setProblem] = useState<{ message: string; kept: string } | null>(null);
  const refused = problem?.kept === value ? problem.message : null;
  const error = draft ? null : (refused ?? numericInputError(value, kind, limits));
  const leave = () => setDraft(null);
  return {
    /** Attributs du champ. */
    input: {
      type: "text",
      inputMode: "decimal",
      autoComplete: "off",
      value: draft?.text ?? shown,
      "aria-invalid": error ? true : undefined,
      "aria-describedby": [hintId, error && errorId].filter(Boolean).join(" ") || undefined,
      onChange: (event: ChangeEvent<HTMLInputElement>) => {
        const text = event.target.value;
        const before = draft ? draft.before : value;
        const message = numericInputError(text, kind, limits);
        const next = message ? before : text;
        setDraft({ text, before });
        setProblem(message ? { message, kept: before } : null);
        if (next !== value) onChange(next);
      },
      onBlur: leave,
      onKeyDown: (event: KeyboardEvent) => {
        if (event.key === "Enter") leave();
      },
    } as const,
    /** Message à placer sous le champ, `null` sans erreur. */
    error: error ? <FieldError id={errorId} message={error} /> : null,
    /** Un bouton pose une valeur : plus rien ne reste de la saisie, même si la valeur est la même. */
    clear: () => {
      setDraft(null);
      setProblem(null);
    },
  };
}

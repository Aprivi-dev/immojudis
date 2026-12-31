"use client";

import type { ReactNode } from "react";
import {
  QUICK_QUESTIONS,
  type QuickAnswerField,
  type QuickAnswerValues,
} from "@/lib/information-agent-quick-answers";
import type { InformationAgentAskableQuestionKey } from "@/lib/information-agent-questions";

/** Les questions de la demande, avec des choix fermés : aucune n'est obligatoire, aucune n'est cochée d'avance. */
export function QuickAnswers({
  questions,
  answers,
  onChange,
  documentsUpload,
}: {
  questions: readonly InformationAgentAskableQuestionKey[];
  answers: QuickAnswerValues;
  onChange: (answers: QuickAnswerValues) => void;
  /** Dépôt de fichiers, placé sous la question des pièces. */
  documentsUpload: ReactNode;
}) {
  return (
    <div className="grid gap-9">
      {questions.map((key) => (
        <fieldset key={key} className="min-w-0">
          <legend className="title-row">{QUICK_QUESTIONS[key].legend}</legend>
          <div className="mt-4 grid gap-5">
            {QUICK_QUESTIONS[key].fields.map((field) => (
              <AnswerField
                key={field.name}
                id={`quick-${key}-${field.name}`}
                field={field}
                value={answers[key]?.[field.name] ?? ""}
                onChange={(value) =>
                  onChange({ ...answers, [key]: { ...answers[key], [field.name]: value } })
                }
              />
            ))}
            {key === "documents" ? documentsUpload : null}
          </div>
        </fieldset>
      ))}
    </div>
  );
}

function AnswerField({
  id,
  field,
  value,
  onChange,
}: {
  id: string;
  field: QuickAnswerField;
  value: string;
  onChange: (value: string) => void;
}) {
  if (field.kind === "choice") {
    return (
      <div role="radiogroup" aria-label={field.label} className="flex flex-wrap gap-x-7">
        {field.options.map((option) => (
          <label key={option} className="flex min-h-11 cursor-pointer items-center gap-2.5">
            <input
              type="radio"
              name={id}
              value={option}
              checked={value === option}
              onChange={() => onChange(option)}
              className="size-5 shrink-0 accent-brand-navy"
            />
            {option}
          </label>
        ))}
      </div>
    );
  }
  const numeric = field.kind === "number";
  return (
    <div>
      <label htmlFor={id} className="block font-semibold">
        {field.label}
      </label>
      <input
        id={id}
        // Virgule décimale française : le clavier numérique, sans le contrôle anglais de `type="number"`.
        type={numeric ? "text" : field.kind}
        inputMode={numeric ? "decimal" : undefined}
        maxLength={numeric ? 12 : 500}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="field-line mt-2 block"
      />
    </div>
  );
}

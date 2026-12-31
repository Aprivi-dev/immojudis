import type { InformationAgentAskableQuestionKey } from "@/lib/information-agent-questions";

/**
 * Réponses à choix fermés du formulaire `/contribuer`, pour les demandes « question en tête ». Module partagé avec
 * le navigateur, sans import serveur.
 *
 * Les choix deviennent des lignes étiquetées (« Occupation : libre ») dans la réponse transmise : elles suivent la
 * lecture, les contrôles et la relecture de toute réponse déposée. RÈGLE LIÉE : les étiquettes sont celles que
 * reconnaît `information-agent-inbound/fact-extraction.ts` (test de concordance).
 */
export type QuickAnswerField = { name: string; label: string } & (
  | { kind: "choice"; options: readonly string[] }
  | { kind: "number" | "date" | "time" | "text" }
);

type FieldValues = Readonly<Record<string, string | undefined>>;
type QuickQuestion = {
  legend: string;
  fields: readonly QuickAnswerField[];
  /** Ligne de la réponse ; `null` : rien n'a été répondu. */
  line: (values: FieldValues) => string | null;
};

export type QuickAnswerValues = Partial<Record<InformationAgentAskableQuestionKey, FieldValues>>;

const UNKNOWN = "je ne sais pas";
const DATE_FIELD = { name: "date", label: "Date", kind: "date" } as const;
const TIME_FIELD = { name: "time", label: "Heure (facultatif)", kind: "time" } as const;

/** « Visite : 12/01/2027 à 10:00 ». Une heure sans date ne dit rien. */
function dateLine(label: string, { date, time }: FieldValues): string | null {
  if (!date) return null;
  return `${label} : ${date.split("-").reverse().join("/")}${time ? ` à ${time}` : ""}`;
}

export const QUICK_QUESTIONS: Record<InformationAgentAskableQuestionKey, QuickQuestion> = {
  surface: {
    legend: "Quelle est la surface du bien ?",
    fields: [
      { name: "area", label: "Surface en m²", kind: "number" },
      {
        name: "type",
        label: "Type de surface",
        kind: "choice",
        options: ["habitable", "Carrez", "du terrain", UNKNOWN],
      },
    ],
    line: ({ area, type }) => {
      if (area) return `Surface${type && type !== UNKNOWN ? ` ${type}` : ""} : ${area} m²`;
      return type === UNKNOWN ? `Surface : ${UNKNOWN}` : null;
    },
  },
  occupancy: {
    legend: "Selon le cahier des conditions de vente, le bien est-il libre, occupé ou loué ?",
    fields: [
      {
        name: "status",
        label: "Occupation",
        kind: "choice",
        options: ["libre", "occupé", "loué", UNKNOWN],
      },
    ],
    line: ({ status }) => (status ? `Occupation : ${status}` : null),
  },
  documents: {
    legend: "Où le cahier des conditions de vente et ses annexes peuvent-ils être consultés ?",
    fields: [
      { name: "link", label: "Lien du cahier", kind: "text" },
      { name: "where", label: "Ou lieu et horaires de consultation", kind: "text" },
    ],
    line: ({ link, where }) =>
      [
        link ? `Lien du cahier des conditions de vente : ${link}` : null,
        where ? `Où consulter le cahier : ${where}` : null,
      ]
        .filter(Boolean)
        .join("\n") || null,
  },
  visit: {
    legend: "Quelle est la prochaine date de visite ?",
    fields: [DATE_FIELD, TIME_FIELD],
    line: (values) => dateLine("Visite", values),
  },
  diagnostics: {
    legend: "Quelle est la classe du DPE ?",
    fields: [
      {
        name: "class",
        label: "Classe du DPE",
        kind: "choice",
        options: ["A", "B", "C", "D", "E", "F", "G", UNKNOWN],
      },
    ],
    line: ({ class: value }) => (value ? `DPE : ${value}` : null),
  },
  starting_price_eur: {
    legend: "Quelle est la mise à prix ?",
    fields: [{ name: "price", label: "Mise à prix en euros", kind: "number" }],
    line: ({ price }) => (price ? `Mise à prix : ${price} €` : null),
  },
  sale_date: {
    legend: "Quelle est la date de la vente ?",
    fields: [DATE_FIELD, TIME_FIELD],
    line: (values) => dateLine("Date de la vente", values),
  },
  composition: {
    legend: "Combien de pièces le bien compte-t-il ?",
    fields: [{ name: "rooms", label: "Nombre de pièces", kind: "number" }],
    line: ({ rooms }) =>
      rooms ? `Composition : ${rooms} ${rooms === "1" ? "pièce" : "pièces"}` : null,
  },
};

/** Réponse transmise : une ligne par question répondue, puis le texte libre. */
export function quickAnswersNote(
  keys: readonly InformationAgentAskableQuestionKey[],
  answers: QuickAnswerValues,
  freeText: string,
): string {
  const lines = keys.flatMap((key) => {
    const values = Object.fromEntries(
      Object.entries(answers[key] ?? {}).map(([name, value]) => [name, value?.trim()]),
    );
    return QUICK_QUESTIONS[key].line(values) ?? [];
  });
  return [lines.join("\n"), freeText].filter(Boolean).join("\n\n");
}

/** Clés reçues du serveur ; une clé inconnue de cette version du formulaire est ignorée. */
export function quickQuestionKeys(value: unknown): InformationAgentAskableQuestionKey[] {
  return Array.isArray(value)
    ? value.filter(
        (key): key is InformationAgentAskableQuestionKey =>
          typeof key === "string" && Object.hasOwn(QUICK_QUESTIONS, key),
      )
    : [];
}

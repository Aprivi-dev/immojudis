/** « AC1 », « PM1 », « EL7 » : la catégorie d'une servitude, en tête de certains libellés. */
const SERVITUDE_CODE = /^(?:A|AC|AR|AS|EL|I|INT|JS|PM|PT|T)\d{1,2}[a-z]?(?:\s*[:·–-])?\s+(?=\S)/;
/** « AC1_Palais-Rohan_act.pdf » : un nom de fichier, ou un identifiant qui en est tiré. */
const FILE_NAME = /_|\.(?:pdf|zip|html?|docx?)\b/i;

/** Le texte d'une contrainte du Géoportail tel qu'un acheteur peut le lire ; `null` s'il n'y en a pas. */
export function readableConstraintText(value: string | null): string | null {
  const readable = value?.trim().replace(SERVITUDE_CODE, "") ?? "";
  return /[a-zà-ÿ]{3}/i.test(readable) && !FILE_NAME.test(readable) ? readable : null;
}

/** Le premier texte lisible donne le nom, les suivants le complètent. */
export function constraintTexts(values: (string | null)[]): {
  label: string | null;
  detail: string | null;
} {
  const [label = null, ...others] = [
    ...new Set(values.map(readableConstraintText).filter((value) => value != null)),
  ];
  return { label, detail: others.join(" · ") || null };
}

/** Avertissement d'une collecte DVF à laquelle il manque des millésimes. */
export function missingYearsWarning(years: number[]): string {
  return `collecte incomplète : ${years.length > 1 ? "millésimes" : "millésime"} ${years.join(", ")}`;
}

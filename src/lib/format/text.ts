/** Le texte avec sa première lettre en minuscule : « Barreau de Bordeaux » → « barreau de Bordeaux ». */
export function lowerFirst(text: string): string {
  return text ? text[0].toLocaleLowerCase("fr-FR") + text.slice(1) : text;
}

/** Le même texte, première lettre en majuscule. */
export function upperFirst(text: string): string {
  return text.charAt(0).toLocaleUpperCase("fr-FR") + text.slice(1);
}

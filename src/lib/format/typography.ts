/**
 * Espaces insécables d'un titre français : une ligne ne commence ni par « : » ni par « % ». Les contenus
 * éditoriaux sont saisis avec des espaces simples.
 */
export function keepPunctuation(text: string): string {
  return text.replace(/ (?=[:;?!»%€])/g, "\u00a0").replace(/« /g, "«\u00a0");
}

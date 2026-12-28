/** « 1 bien actif », « 3 biens actifs » : le nombre et ses mots, accordés avec un « s » à partir de 2. */
export function counted(count: number, words: string): string {
  return `${count} ${count > 1 ? words.replace(/\S+/g, "$&s") : words}`;
}

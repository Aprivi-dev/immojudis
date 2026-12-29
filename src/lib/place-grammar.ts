/** « à Bobigny », « au Puy-en-Velay », « aux Sables-d’Olonne », « à La Rochelle ». */
export function atPlace(place: string): string {
  if (/^Le\s/i.test(place)) return `au ${place.slice(3)}`;
  if (/^Les\s/i.test(place)) return `aux ${place.slice(4)}`;
  return `à ${place}`;
}

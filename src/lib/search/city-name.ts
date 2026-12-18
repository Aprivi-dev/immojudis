/**
 * Petits mots qu'un nom de commune lie par un trait d'union et écrit en minuscules : « Aix-en-Provence »,
 * « Boulogne-sur-Mer », « Bourg-la-Reine », « Villeneuve-lès-Avignon », « Saint-Pierre-des-Corps ».
 */
const LINKED_PARTICLE = /^(?:au|aux|de|des|du|en|et|la|le|les|lès|lez|sous|sur)$/i;

/** « D'Olonne », « L'Isle » après un trait d'union : l'élision s'écrit en minuscule. */
const LINKED_ELISION = /^[DL](?=['’])/;

/**
 * Nom de commune tel qu'il s'affiche dans le catalogue : les petits mots liés par un trait d'union
 * passent en minuscules (« Aix-En-Provence » devient « Aix-en-Provence », « Les Sables-D'Olonne »
 * devient « Les Sables-d'Olonne »), pour qu'une même ville ne s'écrive pas de deux façons d'une carte
 * à l'autre. Le premier mot n'est jamais touché (« Le Havre », « La Rochelle »), ni un nom écrit
 * tout en capitales (« AIX-EN-PROVENCE » resterait illisible à moitié corrigé).
 *
 * Affichage seulement : la donnée, l'adresse de la recherche et les filtres gardent la valeur reçue.
 */
export function displayCityName(city: string): string;
export function displayCityName(city: string | null | undefined): string | null | undefined;
export function displayCityName(city: string | null | undefined): string | null | undefined {
  if (!city || !city.includes("-") || city === city.toUpperCase()) return city;
  return city
    .split("-")
    .map((part, index) => {
      if (index === 0) return part;
      if (LINKED_PARTICLE.test(part)) return part.toLowerCase();
      return part.replace(LINKED_ELISION, (letter) => letter.toLowerCase());
    })
    .join("-");
}

/**
 * Nom de la commune d'une vente, le même partout où il s'affiche (titres, lignes, bulle de la carte,
 * fil d'Ariane, fiche publique et ses données structurées) : mis en forme par `displayCityName`,
 * espaces resserrés. Une commune vide, faite d'espaces ou valant « - » est absente (`null`).
 */
export function saleCityName(city: string | null | undefined): string | null {
  const name = city?.replace(/\s+/g, " ").trim();
  return name && name !== "-" ? displayCityName(name) : null;
}

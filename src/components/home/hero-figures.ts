import type { HomeExample } from "./home-example";
import { BORDEAUX, FRANCE_OUTLINE, FRANCE_SIZE, SCREEN_DOTS } from "./hero-outlines";

/*
 * Les figures que dessinent les points de l'écran de la Justice, l'une après l'autre : la carte de
 * France, une page du dossier, la valeur du bien, ce qu'il en reste. Géométrie seule, sans
 * navigateur : `hero-scene.ts` les place dans la page et anime le passage de l'une à l'autre.
 */

/** Couleur de chaque sorte de point (variable CSS) ; la légende du texte reprend les mêmes. */
export const DOT_COLORS = {
  screen: "--surface",
  ink: "--brand-navy",
  works: "--gold-soft",
  holding: "--gold",
  fees: "--home-ochre",
  /** Dessinée en contour : ce que l'on garde, sans le dépenser. */
  margin: "--brand-navy",
} as const;

export type DotTone = keyof typeof DOT_COLORS;
export type Dot = { x: number; y: number; size: number; tone: DotTone };
/** La place de chaque point, dans l'ordre ; `null` : il reste sur l'écran de l'ordinateur. */
export type Figure = ReadonlyArray<Dot | null>;

/** Chaque point de l'écran est doublé : l'un peut partir pendant que l'autre reste. */
export const DOT_COUNT = SCREEN_DOTS.length * 2;

/** La place laissée à une figure par le texte et la peinture (px, dans la scène). */
export type Zone = { left: number; top: number; right: number; bottom: number; narrow: boolean };

/** Écran large : contre la peinture, à mi-hauteur. Écran étroit : sous le texte, au milieu. */
function place(zone: Zone, width: number, height: number): { left: number; top: number } {
  return zone.narrow
    ? { left: (zone.left + zone.right - width) / 2, top: zone.top }
    : { left: zone.right - width, top: (zone.top + zone.bottom - height) / 2 };
}

/** Tous les points, répartis dans l'ordre sur `dots` (moins nombreux : plusieurs se superposent). */
export function spread(dots: readonly Dot[]): Figure {
  return Array.from(
    { length: DOT_COUNT },
    (_, index) => dots[Math.floor((index * dots.length) / DOT_COUNT)] ?? null,
  );
}

function insideFrance(x: number, y: number): boolean {
  return FRANCE_OUTLINE.some((land) => {
    let inside = false;
    let [previousX, previousY] = land[land.length - 1] ?? [0, 0];
    for (const [pointX, pointY] of land) {
      const crosses = pointY > y !== previousY > y;
      if (crosses && x < ((previousX - pointX) * (y - pointY)) / (previousY - pointY) + pointX)
        inside = !inside;
      [previousX, previousY] = [pointX, pointY];
    }
    return inside;
  });
}

/** La carte de France, et la place de Bordeaux sur elle. */
export function franceFigure(zone: Zone): { figure: Figure; city: { x: number; y: number } } {
  const scale = Math.min(
    (zone.right - zone.left) / FRANCE_SIZE.width,
    (zone.bottom - zone.top) / FRANCE_SIZE.height,
  );
  const { left, top } = place(zone, FRANCE_SIZE.width * scale, FRANCE_SIZE.height * scale);
  // La trame la plus serrée qui ne demande pas plus de points qu'il n'y en a.
  for (let step = 24; ; step += 0.5) {
    const dots: Dot[] = [];
    for (let y = step / 2; y < FRANCE_SIZE.height; y += step)
      for (let x = step / 2; x < FRANCE_SIZE.width; x += step)
        if (insideFrance(x, y))
          dots.push({
            x: left + x * scale,
            y: top + y * scale,
            size: Math.max(2.4, step * scale * 0.42),
            tone: "ink",
          });
    if (dots.length <= DOT_COUNT)
      return {
        figure: spread(dots),
        city: { x: left + BORDEAUX.x * scale, y: top + BORDEAUX.y * scale },
      };
  }
}

/** Les lignes de la page relevées par l'analyse, en couleur : autant que d'informations citées. */
const READ_LINES = [14, 24, 36];

/** Une page du dossier, coin plié, avec trois lignes relevées. */
export function pageFigure(zone: Zone): Figure {
  const COLUMNS = 36;
  const ROWS = 47;
  const FOLD = 6;
  const width = Math.min(
    zone.right - zone.left,
    (zone.bottom - zone.top) * (COLUMNS / ROWS),
    zone.narrow ? 250 : 470,
  );
  const unit = width / COLUMNS;
  const { left, top } = place(zone, width, ROWS * unit);
  const size = Math.max(2, unit * 0.4);
  const dots: Dot[] = [];
  const add = (column: number, row: number, scale = 1, tone: DotTone = "ink") =>
    dots.push({ x: left + column * unit, y: top + row * unit, size: size * scale, tone });

  for (let column = 0; column <= COLUMNS; column += 1) {
    if (column <= COLUMNS - FOLD) add(column, 0);
    add(column, ROWS);
  }
  for (let row = 1; row < ROWS; row += 1) {
    add(0, row);
    if (row > FOLD) add(COLUMNS, row);
  }
  for (let step = 0; step <= FOLD; step += 1) {
    add(COLUMNS - FOLD + step, step);
    add(COLUMNS - FOLD, step);
    add(COLUMNS - FOLD + step, FOLD);
  }
  for (let column = 4; column < 20; column += 1) add(column, 5, 1.6);
  let letter = 0;
  for (let row = 10; row < 44; row += 2) {
    const read = READ_LINES.includes(row);
    // Fin de paragraphe : la ligne s'arrête à mi-page.
    const end = row % 10 === 8 ? 18 : 32;
    for (let column = 4; column < end; column += 1) {
      letter += 1;
      if (read) add(column, row, 1.9, "holding");
      // Des blancs irréguliers entre les mots.
      else if ((letter * 7 + row) % 9 > 1) add(column, row, 0.85);
    }
  }
  return spread(dots.sort((a, b) => a.y - b.y));
}

/** Les montants de l'exemple en points : un point pour `BID_NOTCH` euros. */
export type HeroAmounts = Pick<
  HomeExample,
  "marketValue" | "ceiling" | "works" | "holding" | "fees"
>;

/**
 * La couleur de chaque point de la valeur, dans l'ordre : ce qui reste pour enchérir, puis les
 * travaux, la libération et les charges, les frais, et la marge pour finir. Les limites sont
 * arrondies sur le cumul : le total fait toujours la valeur.
 */
export function valueTones(amounts: HeroAmounts, notch: number): DotTone[] {
  const { ceiling, works, holding, fees, marketValue } = amounts;
  const upTo = (euros: number) => Math.round(euros / notch);
  const limits: Array<[tone: DotTone, end: number]> = [
    ["ink", upTo(ceiling)],
    ["works", upTo(ceiling + works)],
    ["holding", upTo(ceiling + works + holding)],
    ["fees", upTo(ceiling + works + holding + fees)],
    ["margin", upTo(marketValue)],
  ];
  return Array.from(
    { length: upTo(marketValue) },
    (_, index) => limits.find(([, end]) => index < end)?.[0] ?? "margin",
  );
}

/** Des points rangés en colonnes de `rows`, chacun dans une case de `unit` pixels. */
function columns(
  tones: readonly DotTone[],
  rows: number,
  unit: number,
  origin: { left: number; top: number },
): Dot[] {
  return tones.map((tone, index) => ({
    x: origin.left + (Math.floor(index / rows) + 0.5) * unit,
    y: origin.top + ((index % rows) + 0.5) * unit,
    size: unit * 0.66,
    tone,
  }));
}

/** Toute la valeur du bien, chaque dépense à sa couleur. */
export function valueFigure(zone: Zone, tones: readonly DotTone[]): Figure {
  const ROWS = 10;
  const width = Math.ceil(tones.length / ROWS);
  const unit = Math.min((zone.right - zone.left) / width, (zone.bottom - zone.top) / ROWS, 30);
  return spread(columns(tones, ROWS, unit, place(zone, width * unit, ROWS * unit)));
}

/**
 * Ce qu'il en reste : le plafond. Les points des dépenses repartent vers l'écran de l'ordinateur,
 * les autres se resserrent.
 */
export function ceilingFigure(zone: Zone, tones: readonly DotTone[]): Figure {
  const ROWS = 8;
  const kept = tones.filter((tone) => tone === "ink");
  const width = Math.ceil(kept.length / ROWS);
  const room = zone.right - zone.left;
  // Un peu plus gros que dans la figure précédente sur écran large, à la même taille sur téléphone.
  const unit = Math.min(
    zone.narrow ? room / 23 : room / 19.5,
    (zone.bottom - zone.top) / ROWS,
    zone.narrow ? 30 : 35,
  );
  const { left, top } = place(zone, width * unit, ROWS * unit);
  const dots = columns(kept, ROWS, unit, { left: zone.narrow ? zone.left : left, top });
  return Array.from({ length: DOT_COUNT }, (_, index) => {
    const point = Math.floor((index * tones.length) / DOT_COUNT);
    return tones[point] === "ink" ? (dots[point] ?? null) : null;
  });
}

import { describe, expect, it } from "vitest";
import {
  ceilingFigure,
  DOT_COUNT,
  franceFigure,
  pageFigure,
  valueFigure,
  valueTones,
  type Dot,
  type Figure,
  type Zone,
} from "./hero-figures";
import { BORDEAUX } from "./hero-outlines";
import { BID_NOTCH, homeExample } from "./home-example";

const example = homeExample();
const tones = valueTones(example, BID_NOTCH);
const count = (tone: string) => tones.filter((entry) => entry === tone).length;

const ZONES: Array<[string, Zone]> = [
  ["ordinateur", { left: 540, right: 980, top: 100, bottom: 854, narrow: false }],
  ["téléphone", { left: 20, right: 370, top: 260, bottom: 680, narrow: true }],
  ["petit téléphone", { left: 20, right: 300, top: 445, bottom: 535, narrow: true }],
];

/** Les places distinctes d'une figure : plusieurs points s'y superposent. */
function places(figure: Figure): Dot[] {
  const seen = new Map<string, Dot>();
  for (const dot of figure) if (dot) seen.set(`${dot.x}/${dot.y}`, dot);
  return [...seen.values()];
}

describe("un point vaut 1 000 €", () => {
  it("la valeur du bien fait 230 points : 136 pour enchérir, 94 pour le reste", () => {
    expect(tones).toHaveLength(example.marketValue / BID_NOTCH);
    expect(tones).toHaveLength(230);
    expect(count("ink")).toBe(example.ceiling / BID_NOTCH);
    expect(count("ink")).toBe(136);
  });

  it("chaque dépense a, au point près, le nombre de points de son montant", () => {
    for (const [tone, amount] of [
      ["works", example.works],
      ["holding", example.holding],
      ["fees", example.fees],
      ["margin", example.safetyMargin],
    ] as const)
      expect(Math.abs(count(tone) - amount / BID_NOTCH), tone).toBeLessThanOrEqual(1);
  });
});

describe.each(ZONES)("figures des points, %s", (_name, zone) => {
  const figures: Array<[string, Figure]> = [
    ["la carte de France", franceFigure(zone).figure],
    ["la page du dossier", pageFigure(zone)],
    ["la valeur du bien", valueFigure(zone, tones)],
    ["le plafond", ceilingFigure(zone, tones)],
  ];

  it.each(figures)("%s place tous les points dans la zone", (_figure, figure) => {
    expect(figure).toHaveLength(DOT_COUNT);
    for (const { x, y } of places(figure)) {
      expect(x).toBeGreaterThanOrEqual(zone.left - 1);
      expect(x).toBeLessThanOrEqual(zone.right + 1);
      expect(y).toBeGreaterThanOrEqual(zone.top - 1);
      expect(y).toBeLessThanOrEqual(zone.bottom + 1);
    }
  });

  it("montre 230 points pour la valeur, puis les 136 du plafond", () => {
    expect(places(valueFigure(zone, tones))).toHaveLength(230);
    const ceiling = places(ceilingFigure(zone, tones));
    expect(ceiling).toHaveLength(136);
    expect(ceiling.every((dot) => dot.tone === "ink")).toBe(true);
  });
});

it("la ville marquée sur la carte est celle de l'exemple", () => {
  expect(example.city).toBe(BORDEAUX.name);
});

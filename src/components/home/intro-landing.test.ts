import { describe, expect, it } from "vitest";
import { landingVariables, type Box } from "./intro-landing";

/** Format de la peinture du premier écran (`01-hero.webp`, 2 000 × 1 501). */
const RATIO = 2000 / 1501;

/**
 * Ce que peignent `.introLanding`, sa découpe et son image (`HomeScenes.module.css`) quand il reste
 * la part `k` du mouvement (1 au départ, 0 à l'arrivée) : chaque `transform` part de sa valeur de
 * départ et va vers `none`, l'image est mise à l'échelle depuis son coin haut gauche. `visible` est
 * la part du cadre que la découpe laisse voir.
 */
function paint(start: Box, landing: Box, ratio: number, position: string, k: number) {
  const variables = landingVariables(start, landing, ratio, position);
  if (!variables) throw new Error("aucune variable");
  const v = variables.lengths;
  const frame = {
    left: v["--intro-landing-x"] + v["--intro-landing-from-x"] * k,
    top: v["--intro-landing-y"] + v["--intro-landing-from-y"] * k,
  };
  const cut = {
    left: frame.left + v["--intro-landing-cut-x"] * k,
    top: frame.top + v["--intro-landing-cut-y"] * k,
  };
  const right = Math.min(frame.left, cut.left) + v["--intro-landing-w"];
  const bottom = Math.min(frame.top, cut.top) + v["--intro-landing-h"];
  const visibleLeft = Math.max(frame.left, cut.left);
  const visibleTop = Math.max(frame.top, cut.top);
  const scale = variables.scale * k + (1 - k);
  return {
    visible: {
      left: visibleLeft,
      top: visibleTop,
      width: right - visibleLeft,
      height: bottom - visibleTop,
    },
    image: {
      left: cut.left + v["--intro-image-x"] + v["--intro-image-from-x"] * k,
      top: cut.top + v["--intro-image-y"] + v["--intro-image-from-y"] * k,
      width: v["--intro-image-w"] * scale,
      height: v["--intro-image-h"] * scale,
    },
  };
}

function expectBox(actual: Box, expected: Box) {
  for (const side of ["left", "top", "width", "height"] as const) {
    expect(actual[side], side).toBeCloseTo(expected[side], 6);
  }
}

// Chaque cas donne, calculées à la main, la place de l'image (`object-fit: cover`) dans la fenêtre
// et dans la peinture.
const CASES = {
  "format simple (image deux fois plus large que haute, 74% 0%)": {
    ratio: 2,
    position: "74% 0%",
    start: { left: 150, top: 120, width: 100, height: 80 },
    startImage: { left: 150 - 60 * 0.74, top: 120, width: 160, height: 80 },
    landing: { left: 10, top: 20, width: 400, height: 300 },
    landingImage: { left: 10 - 200 * 0.74, top: 20, width: 600, height: 300 },
  },
  // Peinture en 4:3 (cadrage du 25/11/2026), fenêtre de 190 × 140 au centre.
  "bureau 1 440 × 900": {
    ratio: RATIO,
    position: "50% 50%",
    start: { left: 625, top: 380, width: 190, height: 140 },
    startImage: { left: 625, top: 380 + (140 - 190 / RATIO) / 2, width: 190, height: 190 / RATIO },
    landing: { left: -59.04, top: -42.24, width: 1402.56, height: 1051.92 },
    landingImage: {
      left: -59.04,
      top: -42.24 + (1051.92 - 1402.56 / RATIO) / 2,
      width: 1402.56,
      height: 1402.56 / RATIO,
    },
  },
  // Peinture en 2:3 sous le texte, fenêtre de 34 vw × 25 vw au centre.
  "téléphone 390 × 844 (74% 0%)": {
    ratio: RATIO,
    position: "74% 0%",
    start: { left: 128.7, top: 373.25, width: 132.6, height: 97.5 },
    startImage: { left: 128.7, top: 373.25, width: 132.6, height: 132.6 / RATIO },
    landing: { left: 0, top: 420, width: 390, height: 585 },
    landingImage: {
      left: (390 - 585 * RATIO) * 0.74,
      top: 420,
      width: 585 * RATIO,
      height: 585,
    },
  },
};

describe("accueil : la dernière vue de l'ouverture va de la fenêtre à la peinture", () => {
  describe.each(Object.entries(CASES))("%s", (_name, c) => {
    it("au départ, la découpe laisse voir la fenêtre, et l'image y est cadrée comme la peinture", () => {
      const { visible, image } = paint(c.start, c.landing, c.ratio, c.position, 1);
      expectBox(visible, c.start);
      expectBox(image, c.startImage);
    });

    it("à l'arrivée, rien n'est découpé et l'image est à la place de celle de la peinture", () => {
      const { visible, image } = paint(c.start, c.landing, c.ratio, c.position, 0);
      expectBox(visible, c.landing);
      expectBox(image, c.landingImage);
    });

    it("à mi-chemin, la part visible est à mi-chemin de la fenêtre et de la peinture", () => {
      const { visible } = paint(c.start, c.landing, c.ratio, c.position, 0.5);
      expectBox(visible, {
        left: (c.start.left + c.landing.left) / 2,
        top: (c.start.top + c.landing.top) / 2,
        width: (c.start.width + c.landing.width) / 2,
        height: (c.start.height + c.landing.height) / 2,
      });
    });

    it("une fenêtre déjà à la place de la peinture ne demande aucun déplacement", () => {
      const variables = landingVariables(c.landing, c.landing, c.ratio, c.position);
      expect(variables?.scale).toBeCloseTo(1, 9);
      for (const name of [
        "--intro-landing-from-x",
        "--intro-landing-from-y",
        "--intro-landing-cut-x",
        "--intro-landing-cut-y",
        "--intro-image-from-x",
        "--intro-image-from-y",
      ]) {
        expect(variables?.lengths[name], name).toBeCloseTo(0, 9);
      }
    });
  });

  const { start, landing } = CASES["bureau 1 440 × 900"];
  const empty = { left: 0, top: 0, width: 0, height: 0 };
  const undisplayed = { left: NaN, top: NaN, width: NaN, height: NaN };

  // Rien n'est alors écrit : les replis CSS restent en place.
  it.each([
    ["une fenêtre sans taille", empty, landing, RATIO, "50% 50%"],
    ["une fenêtre non affichée (taille « auto »)", undisplayed, landing, RATIO, "50% 50%"],
    ["une peinture sans taille", start, empty, RATIO, "50% 50%"],
    ["une image non chargée dans une peinture sans taille", start, empty, NaN, "50% 50%"],
    ["une image de format nul", start, landing, 0, "50% 50%"],
    ["une image de hauteur nulle", start, landing, Infinity, "50% 50%"],
    ["une position en calc()", start, landing, RATIO, "calc(100% - 10px) 0%"],
    ["une position en pixels", start, landing, RATIO, "12px 0%"],
  ])("ne calcule rien pour %s", (_case, start, landing, ratio, position) => {
    expect(landingVariables(start, landing, ratio, position)).toBeNull();
  });
});

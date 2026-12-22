// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { imageConfigDefault } from "next/dist/shared/lib/image-config";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import nextConfig from "../../../next.config";
import { SiteFooterFrieze } from "../SiteFooterFrieze";
import { HOME_PAINTING_QUALITY, homePaintingUrl, type HomePaintingName } from "./home-paintings";
import { HOME_SHEETS, HomeSheet, showView, type HomeSheetName } from "./HomeSheet";

/** Largeur et hauteur d'un fichier WebP, avec perte (« VP8 ») ou étendu (« VP8X »). */
function webpSize(name: HomePaintingName): { width: number; height: number } {
  const bytes = readFileSync(join("public", homePaintingUrl(name)));
  const format = bytes.toString("ascii", 12, 16);
  if (format === "VP8 ")
    return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  if (format === "VP8X")
    return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
  throw new Error(`${name} : format inattendu (${format})`);
}

describe("peintures de l'accueil", () => {
  it("sert la frise du pied de page par l'optimiseur, à sa taille d'origine", () => {
    const template = document.createElement("template");
    template.innerHTML = renderToStaticMarkup(<SiteFooterFrieze />);
    const url = template.content.querySelector("img")?.getAttribute("src") ?? "";
    expect(url).toMatch(/^\/_next\/image\?/);
    // Configuration d'images par défaut de Next (Vitest ne lit pas `next.config.ts`) : la
    // configuration réelle est gardée par le test suivant.
    expect(Number(new URL(url, "https://x.test").searchParams.get("w"))).toBeGreaterThanOrEqual(
      webpSize("09-frise").width,
    );
  });

  it("l'optimiseur de next.config.ts sert les peintures à leur qualité et à leur pleine largeur", () => {
    const { deviceSizes = imageConfigDefault.deviceSizes, qualities } = nextConfig.images ?? {};
    expect(qualities).toContain(HOME_PAINTING_QUALITY);
    for (const name of ["09-frise", "justice", "06-bougies", "08-cle"] as const)
      expect(Math.max(...deviceSizes), name).toBeGreaterThanOrEqual(webpSize(name).width);
  });
});

describe("planches de vues", () => {
  const names = Object.keys(HOME_SHEETS) as HomeSheetName[];

  it.each(names)("%s : la taille et les vues déclarées sont celles du fichier", (name) => {
    const { columns, views, width, height } = HOME_SHEETS[name];
    expect(webpSize(name)).toEqual({ width, height });
    expect(width % columns).toBe(0);
    expect(height % Math.ceil(views / columns)).toBe(0);
  });

  it("montre la vue demandée, et s'arrête à la première et à la dernière", () => {
    const sheet = document.createElement("img");
    const shown = (view: number) => {
      showView(sheet, "balance", view);
      return sheet.style.transform;
    };
    expect(shown(0)).toBe("translate(0%, 0%)");
    // Cinq vues par ligne, quatre lignes : la vue 7 est la troisième de la deuxième ligne.
    expect(shown(7.4)).toBe("translate(-40%, -25%)");
    expect(shown(19)).toBe("translate(-80%, -75%)");
    expect(shown(40)).toBe(shown(19));
    expect(shown(-3)).toBe(shown(0));
  });

  it("sans script, la planche est rendue sur la vue choisie", () => {
    const markup = renderToStaticMarkup(<HomeSheet name="cle" view={13} />);
    expect(markup).toContain("width:400%");
    expect(markup).toContain("translate(-25%, -75%)");
  });
});

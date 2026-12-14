// @vitest-environment jsdom
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { imageConfigDefault } from "next/dist/shared/lib/image-config";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import nextConfig from "../../../next.config";

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: null, loading: false }) }));
vi.mock("@/hooks/use-launch-offer", () => ({
  useLaunchOffer: () => ({ active: false, pending: false }),
}));

import { SiteFooterFrieze } from "../SiteFooterFrieze";
import { HOME_PAINTING_QUALITY } from "./home-paintings";
import { HomeHero } from "./HomeHero";
import { HomeIntro } from "./HomeIntro";
import { HomeDossier } from "./HomeScenes";

const PAINTINGS = "public/media/landing/accueil";

/** Largeur du fichier d'origine le plus large (WebP avec perte, chunk « VP8 »). */
const widestPainting = Math.max(
  ...readdirSync(PAINTINGS)
    .filter((file) => file.endsWith(".webp"))
    .map((file) => {
      const bytes = readFileSync(join(PAINTINGS, file));
      if (bytes.toString("ascii", 12, 16) !== "VP8 ") throw new Error(`${file} : format inattendu`);
      return bytes.readUInt16LE(26) & 0x3fff;
    }),
);

function parse(element: ReactElement): DocumentFragment {
  const template = document.createElement("template");
  template.innerHTML = renderToStaticMarkup(element);
  return template.content;
}

function backgrounds(root: DocumentFragment): Array<{ painting: string; url: string }> {
  return [...root.querySelectorAll("[style*='background-image']")].map((element) => {
    const url = /url\("([^"]+)"\)/.exec(element.getAttribute("style") ?? "")?.[1] ?? "";
    const painting = /\/accueil\/([\w-]+)\.webp/.exec(decodeURIComponent(url))?.[1] ?? "";
    return { painting, url };
  });
}

describe("home paintings", () => {
  it("gives the opening's landing view the src, srcset, sizes, loading and fetch priority of the first-screen painting", () => {
    const hero = parse(<HomeHero />).querySelector("img[alt^='Peinture : la Justice']");
    const landing = parse(<HomeIntro />).querySelector("img");
    expect(hero).not.toBeNull();
    expect(landing).not.toBeNull();
    for (const attribute of ["src", "srcset", "sizes", "loading", "fetchpriority"]) {
      expect(landing?.getAttribute(attribute), attribute).toBe(hero?.getAttribute(attribute));
    }
  });

  it("serves every painting laid without sizes through the optimizer, at full size, one address each", () => {
    const crops = backgrounds(parse(<HomeDossier />));
    const opening = backgrounds(parse(<HomeIntro />));
    const frieze =
      parse(<SiteFooterFrieze />)
        .querySelector("img")
        ?.getAttribute("src") ?? "";
    expect(crops).toHaveLength(9);
    expect(opening.map(({ painting }) => painting)).toEqual(["06-bougies", "07-audience"]);

    for (const { url } of [...crops, ...opening, { url: frieze }]) {
      expect(url).toMatch(/^\/_next\/image\?/);
      // Configuration d'images par défaut de Next (Vitest ne lit pas `next.config.ts`) : la
      // configuration réelle est gardée par le test suivant.
      expect(Number(new URL(url, "https://x.test").searchParams.get("w"))).toBeGreaterThanOrEqual(
        widestPainting,
      );
    }
    const cropUrl = (painting: string) => crops.find((crop) => crop.painting === painting)?.url;
    for (const { painting, url } of opening) expect(url).toBe(cropUrl(painting));
    expect(frieze).toBe(cropUrl("09-frise"));
  });

  it("lets the optimizer of next.config.ts serve the paintings at their quality and full width", () => {
    const { deviceSizes = imageConfigDefault.deviceSizes, qualities } = nextConfig.images ?? {};
    expect(qualities).toContain(HOME_PAINTING_QUALITY);
    expect(Math.max(...deviceSizes)).toBeGreaterThanOrEqual(widestPainting);
  });
});

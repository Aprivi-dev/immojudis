// @vitest-environment jsdom
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: null, loading: false }) }));
vi.mock("@/hooks/use-launch-offer", () => ({
  useLaunchOffer: () => ({ active: false, pending: false }),
}));

import { SiteFooterFrieze } from "../SiteFooterFrieze";
import { HomeHero } from "./HomeHero";
import { HomeIntro } from "./HomeIntro";
import { HomeDossier } from "./HomeScenes";

function parse(element: ReactElement): DocumentFragment {
  const template = document.createElement("template");
  template.innerHTML = renderToStaticMarkup(element);
  return template.content;
}

/** Adresses des fonds peints, avec le nom de la peinture que chacune sert. */
function backgrounds(root: DocumentFragment): Array<{ painting: string; url: string }> {
  return [...root.querySelectorAll("[style*='background-image']")].map((element) => {
    const url = /url\(([^)]+)\)/.exec(element.getAttribute("style") ?? "")?.[1] ?? "";
    return { painting: paintingOf(url), url };
  });
}

function paintingOf(url: string): string {
  return /\/accueil\/([\w-]+)\.webp/.exec(decodeURIComponent(url))?.[1] ?? "";
}

describe("home paintings", () => {
  it("lands the opening on the very image of the first screen, so it is downloaded once", () => {
    const hero = parse(<HomeHero />).querySelector("img[alt^='Peinture : la Justice']");
    const landing = parse(<HomeIntro />).querySelector("img");
    expect(hero).not.toBeNull();
    expect(landing).not.toBeNull();
    for (const attribute of ["src", "srcset", "sizes"]) {
      expect(landing?.getAttribute(attribute)).toBe(hero?.getAttribute(attribute));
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
      // Les peintures font au plus 2 000 px de large : l'optimiseur les rend sans les réduire.
      expect(Number(new URL(url, "https://x.test").searchParams.get("w"))).toBeGreaterThanOrEqual(
        2000,
      );
    }
    // Les vues de l'ouverture et la frise reprennent l'adresse du recadrage de la même peinture.
    const cropUrl = (painting: string) => crops.find((crop) => crop.painting === painting)?.url;
    for (const { painting, url } of opening) expect(url).toBe(cropUrl(painting));
    expect(frieze).toBe(cropUrl("09-frise"));
  });
});

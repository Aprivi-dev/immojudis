import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const fonts = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));

vi.mock("next/font/local", () => ({
  default: (options: Record<string, unknown>) => {
    fonts.calls.push(options);
    return { variable: String(options.variable) };
  },
}));
vi.mock("next/server", () => ({ connection: vi.fn() }));
vi.mock("@vercel/analytics/next", () => ({ Analytics: () => null }));
vi.mock("@vercel/speed-insights/next", () => ({ SpeedInsights: () => null }));
vi.mock("./providers", () => ({ AppProviders: () => null }));
vi.mock("@/components/SkipLink", () => ({ SkipLink: () => null }));
vi.mock("./../styles.css", () => ({}));

import RootLayout, { metadata } from "./layout";
import { AppProviders } from "./providers";
import { SiteFooter } from "@/components/SiteFooter";
import { SiteFooterSaleTypes } from "@/components/SiteFooterSaleTypes";

type FontCall = Record<string, unknown> & {
  src: Array<{ path: string; weight: string; style: string }>;
};

function fontCall(variable: string): FontCall {
  const call = fonts.calls.find((candidate) => candidate.variable === variable);
  if (!call) throw new Error(`Police ${variable} non déclarée`);
  return call as FontCall;
}

function faces(variable: string): string[] {
  return fontCall(variable).src.map((source) => `${source.style} ${source.weight}`);
}

describe("root layout metadata", () => {
  it("does not give every page the home page as its Open Graph address", () => {
    // The object is inherited by every page that does not declare its own `openGraph`.
    expect(metadata.openGraph).toBeDefined();
    expect(metadata.openGraph).not.toHaveProperty("url");
    expect(metadata.openGraph).toMatchObject({ siteName: "Immojudis", locale: "fr_FR" });
  });

  it("loads Manrope, preloaded, in the weights the stylesheet uses, and Cormorant for titles, its French characters preloaded", () => {
    // Deux polices depuis la refonte du 24/11/2026 : Manrope (texte) et Cormorant Garamond (titres).
    expect(fonts.calls.map((call) => call.variable)).toEqual([
      "--font-manrope",
      "--font-cormorant",
      "--font-cormorant-others",
    ]);
    expect(fontCall("--font-cormorant")).toMatchObject({ preload: true, display: "swap" });
    expect(fontCall("--font-cormorant-others")).toMatchObject({
      preload: false,
      display: "swap",
      adjustFontFallback: "Times New Roman",
    });
    expect(faces("--font-cormorant")).toEqual(["normal 300 700"]);
    expect(faces("--font-cormorant-others")).toEqual(["normal 300 700"]);
    expect(fontCall("--font-manrope")).toMatchObject({
      preload: true,
      display: "swap",
      adjustFontFallback: "Arial",
    });
    expect(faces("--font-manrope")).toEqual([
      "normal 400",
      "normal 500",
      "normal 600",
      "normal 700",
      "normal 800",
    ]);
  });

  it("splits the title font without overlap, French letters in the preloaded file", () => {
    const codePoints = (variable: string) => {
      const [{ value }] = fontCall(variable).declarations as Array<{ value: string }>;
      return value.split(", ").flatMap((range) => {
        const [first, last = first] = range.slice(2).split("-");
        const start = Number.parseInt(first!, 16);
        return Array.from({ length: Number.parseInt(last!, 16) - start + 1 }, (_, i) => start + i);
      });
    };
    const french = new Set(codePoints("--font-cormorant"));
    // Un caractère dans les deux plages ferait télécharger les deux fichiers sur chaque page.
    expect(codePoints("--font-cormorant-others").filter((code) => french.has(code))).toEqual([]);
    const letters = "abcdefghijklmnopqrstuvwxyzàâäæçèéêëîïôöœùûü";
    for (const character of `${letters}${letters.toUpperCase()}0123456789 .,;:!?'’«»()–—-€²°%\u00a0`) {
      expect(french.has(character.codePointAt(0)!), character).toBe(true);
    }
  });

  it("declares no italic and no other font face", () => {
    for (const call of fonts.calls as FontCall[]) {
      expect(call.src.map((source) => source.style)).not.toContain("italic");
    }
    const css = readFileSync(join(process.cwd(), "src", "styles.css"), "utf8");
    expect(css).not.toMatch(/@font-face/);
    expect(css).not.toMatch(/font-style:\s*italic/);
    for (const removed of ["cormorant-garamond-latin-italic.woff2", "ibm-plex-sans-latin.woff2"]) {
      expect(existsSync(join(process.cwd(), "src", "fonts", removed)), removed).toBe(false);
    }
    expect(existsSync(join(process.cwd(), "src", "components", "PreloadCormorantItalic.tsx"))).toBe(
      false,
    );
  });

  it("self-hosts the font file with its licence, without Google Fonts", () => {
    const layoutDir = join(process.cwd(), "src", "app");
    // Les chemins sont relatifs au layout, qui déclare la police `next/font`.
    for (const call of fonts.calls) {
      for (const source of (call as FontCall).src) {
        const file = join(layoutDir, source.path);
        expect(existsSync(file), source.path).toBe(true);
        expect(readFileSync(file).subarray(0, 4).toString("latin1"), source.path).toBe("wOF2");
      }
    }
    expect(existsSync(join(process.cwd(), "src", "fonts", "OFL-manrope.txt"))).toBe(true);
    expect(existsSync(join(process.cwd(), "src", "fonts", "OFL-cormorant-garamond.txt"))).toBe(
      true,
    );
    expect(readFileSync(join(layoutDir, "layout.tsx"), "utf8")).not.toMatch(
      /from\s+["']next\/font\/google["']/,
    );
  });
});

describe("root layout frame", () => {
  it("gives the providers the footer, with its « Ventes par type » group rendered on the server", async () => {
    // The group is a Server Component passed as a prop: its links stay out of every page's
    // client JavaScript (scripts/check-build-budgets.mjs).
    const html = await RootLayout({ children: null });
    const providers = [html.props.children.props.children]
      .flat()
      .find((node) => node?.type === AppProviders);
    expect(providers?.props.footer.type).toBe(SiteFooter);
    expect(providers?.props.footer.props.saleTypes.type).toBe(SiteFooterSaleTypes);
  });
});

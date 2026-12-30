import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(process.cwd(), "src/styles.css"), "utf8");

function token(name: string): string {
  const match = css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`));
  if (!match) throw new Error(`Jeton --${name} introuvable`);
  return match[1];
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((index) => parseInt(hex.slice(index, index + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(foreground: string, background: string): number {
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

describe("contraste des jetons dorés (WCAG AA)", () => {
  const backgrounds = {
    blanc: "#ffffff",
    papier: token("background"),
    crème: token("surface"),
    sable: token("secondary"),
  };

  it.each(Object.entries(backgrounds))("le texte doré tient 4,5:1 sur %s", (_name, background) => {
    expect(contrastRatio(token("gold-text"), background)).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    ["blanc", "#ffffff"],
    ["crème", token("surface")],
    ["gris clair", token("surface-muted")],
    ["teinte chaude", token("surface-tint")],
  ])("le texte secondaire (12 px) tient 4,5:1 sur %s", (_name, background) => {
    expect(contrastRatio(token("ink-soft"), background)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(token("gold-text"), background)).toBeGreaterThanOrEqual(4.5);
  });

  it("le texte marine sur l'or des boutons tient 4,5:1", () => {
    expect(contrastRatio(token("brand-navy"), token("gold"))).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(token("brand-navy"), "#d9a35f")).toBeGreaterThanOrEqual(4.5);
  });

  it("le texte blanc sur l'or foncé tient 4,5:1", () => {
    expect(contrastRatio("#ffffff", token("gold-soft"))).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#ffffff", "#a96126")).toBeGreaterThanOrEqual(4.5);
  });

  it("le texte d'erreur (--destructive, repris de --danger) tient 4,5:1 sur les fonds clairs", () => {
    expect(css).toMatch(/--destructive:\s*var\(--danger\);/);
    for (const background of [...Object.values(backgrounds), token("surface-muted")]) {
      expect(contrastRatio(token("danger"), background), background).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("le bouton inactif gris reste lisible", () => {
    expect(contrastRatio("#4a5565", "#e6e9ee")).toBeGreaterThanOrEqual(4.5);
  });

  it("les boutons dorés n'utilisent plus un texte blanc ou ciel sur l'or clair", () => {
    expect(css).toMatch(/\.liquid-button \{[^}]*color: (#132238|var\(--brand-navy\))/);
  });
});

describe("carte : plusieurs ventes au même point", () => {
  // Même couple de couleurs : le nombre sur la pastille (texte, 4,5:1) et la pastille sur le disque.
  it("le nombre marine sur la pastille blanche tient 4,5:1, et la pastille sur le disque", () => {
    expect(contrastRatio(token("brand-navy"), "#ffffff")).toBeGreaterThanOrEqual(4.5);
  });

  it("les lignes de la liste restent lisibles au survol (fond teinte chaude)", () => {
    expect(contrastRatio(token("brand-navy"), token("surface-tint"))).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(token("ink-soft"), token("surface-tint"))).toBeGreaterThanOrEqual(4.5);
  });
});

describe("indicateur de focus", () => {
  it("le contour doré foncé tient 3:1 sur le blanc, le fond du site, la crème et le sable (WCAG 1.4.11)", () => {
    for (const background of [
      "#ffffff",
      token("background"),
      token("surface"),
      token("secondary"),
    ]) {
      expect(contrastRatio(token("gold-soft"), background), background).toBeGreaterThanOrEqual(3);
    }
  });

  it("l'or clair de l'anneau (ring-gold) ne tient pas 3:1 sur le blanc : il ne peut pas servir de focus", () => {
    expect(contrastRatio(token("gold"), "#ffffff")).toBeLessThan(3);
  });

  it("aucun composant ne marque le focus avec ring-gold (2,85:1) : outline-gold-soft à la place", () => {
    const forbidden =
      /(?<![\w-])(?:has-\[:focus-visible\]|focus|focus-visible|focus-within):ring-gold(?![-\w])/;
    const offenders: string[] = [];
    const walk = (directory: string) => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (/\.(tsx?|css)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
          readFileSync(path, "utf8")
            .split("\n")
            .forEach((line, index) => {
              if (forbidden.test(line)) offenders.push(`${path}:${index + 1}`);
            });
        }
      }
    };
    walk(join(process.cwd(), "src"));
    expect(offenders).toEqual([]);
  });

  it("le motif interdit attrape les formes connues et laisse ring-gold-soft", () => {
    const forbidden =
      /(?<![\w-])(?:has-\[:focus-visible\]|focus|focus-visible|focus-within):ring-gold(?![-\w])/;
    for (const bad of [
      "focus-visible:ring-gold",
      "focus-visible:ring-gold/40",
      "focus-within:ring-gold",
      "focus:ring-gold/20",
      'class="a focus-visible:ring-2 focus-visible:ring-gold"',
      "has-[:focus-visible]:ring-gold",
      "has-[:focus-visible]:ring-gold/60",
    ]) {
      expect(forbidden.test(bad), bad).toBe(true);
    }
    for (const good of [
      "focus:ring-gold-soft",
      "focus-visible:outline-gold-soft",
      "ring-gold",
      "hover:ring-gold",
    ]) {
      expect(forbidden.test(good), good).toBe(false);
    }
  });

  /** Contour de focus en or clair (2,85:1) : classe Tailwind `focus(-visible):outline-gold`. */
  const OUTLINE_GOLD_CLASS = /(?<![\w-])(?:focus|focus-visible):outline-gold(?![-\w])/;
  /** Même contour dans une feuille de style : règle `:focus…` dont le contour prend `var(--gold)`. */
  const cssGoldFocusOutlines = (source: string): string[] =>
    [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter(
        ([, selector, body]) =>
          /:focus/.test(selector) && /outline(?:-color)?:[^;]*var\(--gold\)/.test(body),
      )
      .map(([, selector]) => selector.trim());

  it("aucun composant ni feuille de style ne marque le focus avec outline-gold (2,85:1)", () => {
    const offenders: string[] = [];
    const walk = (directory: string) => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
          readFileSync(path, "utf8")
            .split("\n")
            .forEach((line, index) => {
              if (OUTLINE_GOLD_CLASS.test(line)) offenders.push(`${path}:${index + 1}`);
            });
        } else if (entry.name.endsWith(".css")) {
          for (const selector of cssGoldFocusOutlines(readFileSync(path, "utf8"))) {
            offenders.push(`${path} ${selector}`);
          }
        }
      }
    };
    walk(join(process.cwd(), "src"));
    expect(offenders).toEqual([]);
  });

  it("les motifs interdits attrapent les formes connues et laissent outline-gold-soft", () => {
    for (const bad of [
      "focus-visible:outline-gold",
      "focus:outline-gold",
      "focus-visible:outline-gold/60",
      'className="focus-visible:outline-2 focus-visible:outline-gold"',
    ]) {
      expect(OUTLINE_GOLD_CLASS.test(bad), bad).toBe(true);
    }
    for (const good of [
      "focus-visible:outline-gold-soft",
      "focus:outline-gold-soft",
      "outline-gold",
      "hover:outline-gold",
    ]) {
      expect(OUTLINE_GOLD_CLASS.test(good), good).toBe(false);
    }
    expect(
      cssGoldFocusOutlines(
        ".a:focus-visible {\n  outline: 3px solid var(--gold);\n}\n@media (min-width: 1px) {\n  .b:focus { outline-color: var(--gold); }\n}",
      ),
    ).toEqual([".a:focus-visible", ".b:focus"]);
    expect(
      cssGoldFocusOutlines(
        ".a:focus-visible { outline: 3px solid var(--gold-soft); }\n.b:hover { outline: 1px solid var(--gold); }",
      ),
    ).toEqual([]);
  });
});

/** Un `rgb(r g b / a%)` posé sur un fond opaque : la couleur rendue, en hexadécimal. */
function blend(rgba: [number, number, number, number], background: string): string {
  const channels = [1, 3, 5].map((index) => parseInt(background.slice(index, index + 2), 16));
  const [r, g, b] = rgba
    .slice(0, 3)
    .map((value, i) => Math.round(value * rgba[3] + channels[i] * (1 - rgba[3])));
  return `#${[r, g, b].map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

describe("anneau de focus (ring-ring, --ring)", () => {
  it("--ring est l'or foncé (gold-soft), pas l'or clair de 2,85:1", () => {
    expect(css).toMatch(/--ring:\s*var\(--gold-soft\);/);
    expect(css).not.toMatch(/--ring:\s*var\(--gold\);/);
  });

  it("l'anneau tient 3:1 sur le blanc, le fond du site, la crème et le sable (WCAG 1.4.11)", () => {
    for (const background of [
      "#ffffff",
      token("background"),
      token("surface"),
      token("secondary"),
    ]) {
      expect(contrastRatio(token("gold-soft"), background), background).toBeGreaterThanOrEqual(3);
    }
  });

  it("la fenêtre partagée le tire de ce jeton (ring-ring)", () => {
    const dialog = readFileSync(join(process.cwd(), "src/components/ui/dialog.tsx"), "utf8");
    expect(dialog).toContain("ring-ring");
  });
});

describe("bordure des champs hors .form-input (border-field-border)", () => {
  const formInputBorder = () => {
    const base = css.match(/\.form-input \{([^}]*)\}/)![1];
    return /border: 1px solid (rgb\(\d+ \d+ \d+ \/ \d+%\))/.exec(base)![1];
  };

  it("reprend exactement la bordure de .form-input (3:1 sur fond clair)", () => {
    // La classe lit le jeton sur l'élément : `.on-dark` peut le changer.
    expect(css).toMatch(/--color-field-border:\s*var\(--field-border\);/);
    const token = /--field-border:\s*(rgb\(\d+ \d+ \d+ \/ \d+%\));/.exec(css);
    expect(token, "jeton --field-border").not.toBeNull();
    expect(token![1]).toBe(formInputBorder());
  });

  it("est posée sur les champs de la recherche, et par .field-line sur l'activité des tribunaux", () => {
    const source = (file: string) =>
      readFileSync(join(process.cwd(), "src/components", file), "utf8");
    expect(source("search/SearchHeader.tsx")).toContain("border-field-border");
    expect(source("TribunalJudicialActivityExplorer.tsx")).toContain("field-line");
  });

  it("cède la place à un trait plein, plus marqué, sous les champs du simulateur", () => {
    for (const file of ["fields.tsx", "hypotheses.tsx"]) {
      expect(
        readFileSync(join(process.cwd(), "src/components/fees-simulator", file), "utf8"),
        file,
      ).toContain("border-b-2 border-brand-navy");
    }
    expect(contrastRatio(token("brand-navy"), token("background"))).toBeGreaterThanOrEqual(3);
  });

  it("souligne les champs sans cadre (.field-line), avec le focus en or foncé et l'erreur en rouge", () => {
    expect(css).toMatch(/\.field-line \{[^}]*border-bottom: 1px solid var\(--field-border\);/);
    expect(css).toMatch(
      /\.field-line:focus-visible,[^{}]*\{\s*outline: 2px solid var\(--gold-soft\);/,
    );
    expect(css).toMatch(/\.field-line\[aria-invalid="true"\] \{\s*border-color: var\(--danger\);/);
  });

  it("ne garde aucun champ au trait par défaut dans les filtres du catalogue (P14)", () => {
    for (const file of ["AdvancedFiltersPanel", "DateRangeFields", "SearchHeader"]) {
      const source = readFileSync(join(process.cwd(), `src/components/search/${file}.tsx`), "utf8");
      expect(source, file).toContain("field-line");
      expect(source, file).not.toMatch(/"[^"]*\bborder px-\d[^"]*"/);
    }
  });
});

describe("champs de formulaire (.form-input)", () => {
  const rule = (selector: string) => {
    const match = css.match(
      new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\:]/g, "\\$&")}[^{}]*\\{([^}]*)\\}`),
    );
    if (!match) throw new Error(`Règle ${selector} introuvable`);
    return match[1];
  };

  it("a une bordure d'au moins 3:1 sur le blanc, le fond du site et la crème (WCAG 1.4.11)", () => {
    const base = css.match(/\.form-input \{([^}]*)\}/)![1];
    const border = /border: 1px solid rgb\((\d+) (\d+) (\d+) \/ (\d+)%\)/.exec(base);
    expect(border, "bordure en rgb(r g b / a%)").not.toBeNull();
    const rgba: [number, number, number, number] = [
      Number(border![1]),
      Number(border![2]),
      Number(border![3]),
      Number(border![4]) / 100,
    ];
    for (const background of ["#ffffff", token("background"), token("surface")]) {
      expect(contrastRatio(blend(rgba, background), background), background).toBeGreaterThanOrEqual(
        3,
      );
    }
  });

  it("garde cette bordure au focus et ajoute un contour doré foncé de 2 px, décalé de 2 px", () => {
    const focus = rule(".form-input:focus");
    expect(focus).toMatch(/outline: 2px solid var\(--gold-soft\)/);
    expect(focus).toMatch(/outline-offset: 2px/);
    // Le contour ne repose pas sur le halo de 14 % (invisible) ni sur un changement de bordure.
    expect(focus).not.toMatch(/border-color/);
    expect(focus).not.toMatch(/0 0 0 3px/);
    expect(contrastRatio(token("gold-soft"), "#ffffff")).toBeGreaterThanOrEqual(3);
  });
});

describe("aplats sombres (.on-dark)", () => {
  const onDark = /\n\.on-dark \{([^}]*)\}/.exec(css)![1];
  const grounds = ["ink-black", "brand-navy", "brand-navy-soft"].map(token);

  it("l'anneau de focus ivoire tient 3:1, sur l'olive aussi", () => {
    expect(onDark).toMatch(/--gold-soft:\s*var\(--band-dark-fg\);/);
    for (const background of [...grounds, token("olive")]) {
      expect(contrastRatio(token("band-dark-fg"), background), background).toBeGreaterThanOrEqual(
        3,
      );
    }
  });

  it("la bordure des champs tient 3:1", () => {
    const [, ...channels] = /--field-border:\s*rgb\((\d+) (\d+) (\d+) \/ (\d+)%\)/.exec(onDark)!;
    const [r, g, b, alpha] = channels.map(Number);
    for (const background of grounds) {
      expect(
        contrastRatio(blend([r, g, b, alpha / 100], background), background),
        background,
      ).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("olive des illustrations", () => {
  it("porte un petit texte noir à 4,5:1 et un grand titre ivoire à 3:1", () => {
    expect(contrastRatio(token("ink-black"), token("olive"))).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(token("band-dark-fg"), token("olive"))).toBeGreaterThanOrEqual(3);
  });
});

describe("notifications (couleurs d'état sur les teintes de sonner)", () => {
  it.each([
    ["success", "#ecfdf3"],
    ["danger", "#fff0f0"],
    ["warning", "#fffcf0"],
    ["info", "#f0f8ff"],
  ])("le texte --%s tient 4,5:1", (name, background) => {
    expect(contrastRatio(token(name), background)).toBeGreaterThanOrEqual(4.5);
  });
});

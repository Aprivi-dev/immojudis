import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { feesRules } from "./audience-outlook";
import { buildReleaseCalendar } from "./release-calendar";
import { buildSaleDeadlinesCalendarFile } from "./sale-calendar";
import { DEADLINES_CONFIRM_NOTICE, saleDeadlines, saleDeadlinesApply } from "./sale-deadlines";
import { surenchereLines } from "./sale-result-emails";
import { surenchereWindow } from "./surenchere-window";

const base = {
  saleDate: "2026-10-14T12:00:00.000Z",
  venueType: "tribunal",
  legalFramework: "judicial_seizure",
};

/** Les phrases validées, écrites ici en clair : les rendus doivent les contenir mot pour mot. */
const POSTPONEMENT =
  "Si la fin du délai tombe un samedi, un dimanche ou un jour férié ou chômé, le délai est prorogé jusqu’au premier jour ouvrable suivant (art. 642 du Code de procédure civile) ; ce report n’est pas calculé ici.";
const PAYMENT_RULE =
  "Le prix doit être versé au séquestre ou consigné, et le paiement des frais taxés et des droits de mutation justifié au greffe, dans les deux mois de l’adjudication définitive";
const PAYMENT_LATE =
  "Passé ce délai, le prix porte intérêts au taux légal et la remise en vente du bien (réitération des enchères) peut être demandée.";

/** Le `.ics` déplié et sans échappements (`\,` `\;`), lisible comme du texte. */
function icsText(deadlines: ReturnType<typeof saleDeadlines>): string | null {
  const file = buildSaleDeadlinesCalendarFile(
    { saleId: "A1B2C3D4-0000", deadlines, propertyType: "house", city: "Bordeaux" },
    { origin: "https://www.immojudis.example", now: new Date("2026-12-10T10:00:00Z") },
  );
  return file
    ? file.body
        .replace(/\r\n /g, "")
        .replace(/\\n/g, "\n")
        .replace(/\\([,;\\])/g, "$1")
    : null;
}

/** Les deux jours d'échéance de l'échéancier et de la fiche, pour une même audience. */
function days(saleDate: string) {
  const deadlines = saleDeadlines({ ...base, saleDate });
  const calendar = buildReleaseCalendar({ occupancyStatus: "owner_occupied", saleDate });
  return {
    echeancier: deadlines?.map((deadline) => deadline.isoDay) ?? null,
    fiche: calendar ? calendar.steps.slice(1, 3).map((step) => step.date) : null,
  };
}

describe("saleDeadlinesApply", () => {
  it("ne vise que les saisies immobilières au tribunal", () => {
    expect(saleDeadlinesApply({ venueType: "tribunal", legalFramework: "judicial_seizure" })).toBe(
      true,
    );
    for (const legalFramework of ["insolvency", "judicial_partition", "voluntary_notarial", null]) {
      expect(saleDeadlinesApply({ venueType: "tribunal", legalFramework })).toBe(false);
    }
    expect(saleDeadlinesApply({ venueType: "notary", legalFramework: "judicial_seizure" })).toBe(
      false,
    );
  });
});

describe("saleDeadlines", () => {
  it("date la fin du délai de surenchère (10 jours) et le paiement (2 mois plus tard)", () => {
    expect(saleDeadlines(base)!.map((deadline) => [deadline.key, deadline.isoDay])).toEqual([
      ["surenchere", "2026-10-24"],
      ["paiement", "2026-12-24"],
    ]);
  });

  it("donne les textes validés, mot pour mot", () => {
    const [surenchere, paiement] = saleDeadlines(base)!;
    expect(surenchere).toEqual({
      key: "surenchere",
      isoDay: "2026-10-24",
      label: "Fin du délai de surenchère (date indicative)",
      source:
        "Dix jours après l’audience, sans compter le jour de l’audience (art. R. 322-51 du CPCE ; art. 641 du Code de procédure civile).",
      caveat: `${POSTPONEMENT} Une surenchère entraîne une nouvelle audience.`,
    });
    expect(paiement).toEqual({
      key: "paiement",
      isoDay: "2026-12-24",
      label: "Paiement du prix et justificatif des frais, au plus tard (date indicative)",
      source: `${PAYMENT_RULE} (art. R. 322-56 et R. 322-58 du CPCE). Nous retenons comme point de départ la fin du délai de surenchère ; ce point de départ reste à confirmer.`,
      caveat: `Si le délai de surenchère est prorogé, l’échéance se décale d’autant. Si une surenchère est formée, le bien est remis aux enchères et cette échéance ne vaut plus. Le report éventuel d’une échéance qui tombe un samedi, un dimanche ou un jour férié ou chômé n’est pas calculé ici. ${PAYMENT_LATE} Le cahier des conditions de vente précise les modalités de paiement.`,
    });
  });

  it("ne présente jamais le paiement du prix comme « au plus tôt », ni dans l'échéancier, ni sur la fiche, ni dans le .ics", () => {
    const paiement = saleDeadlines(base)!.find((deadline) => deadline.key === "paiement")!;
    const step = buildReleaseCalendar({
      occupancyStatus: "owner_occupied",
      saleDate: base.saleDate,
    })!.steps.find((candidate) => candidate.title === "Prix et frais payés")!;
    const paymentEvent = icsText(saleDeadlines(base))!.split("BEGIN:VEVENT")[2];
    for (const text of [JSON.stringify(paiement), JSON.stringify(step), paymentEvent]) {
      expect(text).not.toMatch(/au plus t[ôo]t/i);
      expect(text).toMatch(/au plus tard/i);
    }
    // Un seul renvoi à l'avocat dans l'échéancier : la ligne générale, pas dans chaque texte.
    expect(JSON.stringify(paiement)).not.toMatch(/avocat/);
  });

  it("compte les dix jours depuis le jour civil de Paris de l'audience", () => {
    // 23 h 30 à Paris le 14 octobre (21 h 30 UTC) : toujours le 14.
    expect(days("2026-10-14T21:30:00.000Z").echeancier).toEqual(["2026-10-24", "2026-12-24"]);
    // 0 h 30 à Paris le 15 octobre (22 h 30 UTC la veille) : le 15.
    expect(days("2026-10-14T22:30:00.000Z").echeancier).toEqual(["2026-10-25", "2026-12-25"]);
  });

  it("lit le bon jour autour des changements d'heure de mars et d'octobre 2026", () => {
    const cases: Array<[saleDate: string, surenchere: string, paiement: string]> = [
      // Nuit du 28 au 29 mars (passage à l'heure d'été à 2 h) : 0 h 30 à Paris le 29.
      ["2026-03-28T23:30:00.000Z", "2026-04-08", "2026-06-08"],
      // Le 29 mars, déjà en heure d'été : 23 h 30 à Paris, puis 0 h 30 le 30.
      ["2026-03-29T21:30:00.000Z", "2026-04-08", "2026-06-08"],
      ["2026-03-29T22:30:00.000Z", "2026-04-09", "2026-06-09"],
      // Nuit du 24 au 25 octobre (retour à l'heure d'hiver à 3 h) : 0 h 30 à Paris le 25.
      ["2026-10-24T22:30:00.000Z", "2026-11-04", "2027-01-04"],
      // Le 25 octobre, en heure d'hiver : 23 h 30 à Paris, puis 0 h 30 le 26.
      ["2026-10-25T22:30:00.000Z", "2026-11-04", "2027-01-04"],
      ["2026-10-25T23:30:00.000Z", "2026-11-05", "2027-01-05"],
    ];
    for (const [saleDate, surenchere, paiement] of cases) {
      expect(days(saleDate), saleDate).toEqual({
        echeancier: [surenchere, paiement],
        fiche: [surenchere, paiement],
      });
    }
  });

  it("passe d'une année à l'autre et suit les fins de mois, années bissextiles comprises", () => {
    const cases: Array<[saleDate: string, surenchere: string, paiement: string]> = [
      // Audience le 31 décembre : on change d'année.
      ["2026-12-31T09:30:00.000Z", "2027-01-10", "2027-03-10"],
      // 23 h 30 à Paris le 31 décembre : toujours le 31.
      ["2026-12-31T22:30:00.000Z", "2027-01-10", "2027-03-10"],
      // Fin février d'une année commune : le 28, puis le 1er mars.
      ["2027-02-18T09:30:00.000Z", "2027-02-28", "2027-04-28"],
      ["2027-02-19T09:30:00.000Z", "2027-03-01", "2027-05-01"],
      // Année bissextile : le 29 février existe.
      ["2028-02-19T09:30:00.000Z", "2028-02-29", "2028-04-29"],
      ["2028-02-20T09:30:00.000Z", "2028-03-01", "2028-05-01"],
      // Paiement « le 31 février » : dernier jour du mois, le 28 (2027) ou le 29 (2028).
      ["2026-12-21T12:00:00.000Z", "2026-12-31", "2027-02-28"],
      ["2027-12-21T09:30:00.000Z", "2027-12-31", "2028-02-29"],
      // Paiement « le 31 septembre » : le 30, dernier jour d'un mois de 30 jours.
      ["2026-07-21T09:30:00.000Z", "2026-07-31", "2026-09-30"],
    ];
    for (const [saleDate, surenchere, paiement] of cases) {
      expect(days(saleDate), saleDate).toEqual({
        echeancier: [surenchere, paiement],
        fiche: [surenchere, paiement],
      });
    }
  });

  it("ne calcule rien d'un jour d'audience qui n'existe pas, sans erreur à l'export .ics", () => {
    // Année à deux ou six chiffres, heure illisible : aucune échéance, ni en 1999 ni en exception.
    for (const saleDate of ["0099-06-01", "+012026-06-01", "2026-12-24T09h30"]) {
      expect(days(saleDate), saleDate).toEqual({ echeancier: null, fiche: null });
      expect(icsText(saleDeadlines({ ...base, saleDate })), saleDate).toBeNull();
      expect(
        surenchereWindow({ saleDate, venueType: "tribunal", adjudicationConfirmed: true }),
        saleDate,
      ).toEqual({ kind: "no_date" });
    }
  });

  it("ne produit rien hors saisie immobilière ou sans date d'audience", () => {
    expect(saleDeadlines({ ...base, legalFramework: "insolvency" })).toBeNull();
    expect(saleDeadlines({ ...base, venueType: "notary" })).toBeNull();
    expect(saleDeadlines({ ...base, saleDate: null })).toBeNull();
    expect(saleDeadlines({ ...base, saleDate: "pas une date" })).toBeNull();
  });
});

describe("buildSaleDeadlinesCalendarFile", () => {
  const origin = "https://www.immojudis.example";
  const saleId = "A1B2C3D4-0000-4000-8000-1234567890AB";
  const file = buildSaleDeadlinesCalendarFile(
    { saleId, deadlines: saleDeadlines(base), propertyType: "house", city: "Bordeaux" },
    { origin, now: new Date("2026-10-16T09:00:00.000Z") },
  )!;
  const ics = file.body.replace(/\r\n /g, "");

  it("écrit deux événements sur la journée, à confirmer, avec leurs sources", () => {
    expect(file.filename).toBe("immojudis-echeancier-a1b2c3d4.ics");
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(2);
    expect(ics).toContain("DTSTART;VALUE=DATE:20261024");
    expect(ics).toContain("DTSTART;VALUE=DATE:20261224");
    expect(ics).toContain("STATUS:TENTATIVE");
    expect(ics).toContain(
      "SUMMARY:Fin du délai de surenchère (date indicative) – Maison à Bordeaux",
    );
    expect(ics).toContain(
      "SUMMARY:Paiement du prix et justificatif des frais\\, au plus tard (date indicative) – Maison à Bordeaux",
    );
    expect(ics).toContain("art. R. 322-51 du CPCE");
    expect(ics).toContain("art. R. 322-56 et R. 322-58 du CPCE");
    expect(ics).not.toMatch(/au plus tôt/i);
    expect(ics).toContain(DEADLINES_CONFIRM_NOTICE);
    expect(ics).toContain(`UID:deadline-surenchere-${saleId.toLowerCase()}@www.immojudis.example`);
  });

  it("n'écrit ni rappel, ni prix, ni adresse, ni lien", () => {
    expect(ics).not.toContain("VALARM");
    expect(ics).not.toMatch(/€|euros?/i);
    expect(ics).not.toContain("LOCATION");
    expect(ics).not.toContain("URL:");
  });

  it("rend null sans échéance", () => {
    expect(
      buildSaleDeadlinesCalendarFile(
        { saleId, deadlines: null, propertyType: null, city: null },
        { origin },
      ),
    ).toBeNull();
    expect(
      buildSaleDeadlinesCalendarFile(
        { saleId, deadlines: [], propertyType: null, city: null },
        { origin },
      ),
    ).toBeNull();
  });
});

describe("un seul module pour les textes des deux échéances", () => {
  it("la fiche, l'échéancier, l'email et le .ics rendent la même phrase du report et la même règle de paiement", () => {
    const calendar = buildReleaseCalendar({
      occupancyStatus: "owner_occupied",
      saleDate: base.saleDate,
    })!;
    const fiche = calendar.steps.map((step) => `${step.dateLabel} ${step.detail}`).join("\n");
    const [surenchere, paiement] = saleDeadlines(base)!;
    const email = (
      surenchereLines(
        surenchereWindow({
          saleDate: base.saleDate,
          venueType: "tribunal",
          adjudicationConfirmed: true,
          now: new Date("2026-10-16T09:00:00.000Z"),
        }),
      ) ?? []
    ).join("\n");
    const ics = icsText(saleDeadlines(base))!;
    // La page des ventes suivies est rendue dans `PastFollowedSales.test.tsx` avec les mêmes phrases.

    for (const [name, text] of Object.entries({
      fiche,
      echeancier: surenchere.caveat,
      email,
      ics,
    })) {
      expect(text, name).toContain(POSTPONEMENT);
    }
    for (const [name, text] of Object.entries({
      fiche,
      echeancier: paiement.source,
      ics,
      frais: feesRules("judicial_seizure")
        .map((rule) => rule.text)
        .join("\n"),
    })) {
      expect(text, name).toContain(PAYMENT_RULE);
    }
    for (const [name, text] of Object.entries({
      fiche,
      echeancier: paiement.caveat,
      frais: feesRules("judicial_seizure")
        .map((rule) => rule.text)
        .join("\n"),
    })) {
      expect(text, name).toContain(PAYMENT_LATE);
      expect(text, name).not.toContain("faute de quoi le bien est remis en vente");
    }
  });
});

/**
 * Aucun autre fichier ne recopie ces délais. Le contrôle lit tout `src/` (hors ce module, hors
 * `src/content/**`, hors tests), commentaires retirés, espaces et apostrophes ramenés à une seule
 * forme : une copie repliée par Prettier ou écrite avec une apostrophe droite est donc vue.
 */
const COPY_PATTERNS: Record<string, RegExp> = {
  "art. 642": /\bart\.?\s*642\b/i,
  "R. 322-50, 51 ou 56": /R\.\s*322-5[016]\b/,
  "premier jour ouvrable": /premier jour ouvrable/i,
  // « deux mois de l’adjudication », « 2 mois suivant l’adjudication définitive »…
  "deux mois … adjudication": /\b(deux|2)\s+mois\b[^.]{0,40}\badjudication/i,
  "au plus tôt": /au plus t[ôo]t/i,
};

/**
 * Fichiers autorisés à citer ces motifs. Toute autre occurrence fait échouer le test ; une entrée
 * qui ne correspond plus à rien aussi (la liste reste exacte).
 */
const ALLOWED: Record<string, { patterns: string[]; reason: string }> = {
  // Pour une autre raison que ces deux échéances.
  "src/lib/release-calendar.ts": {
    patterns: ["au plus tôt"],
    reason: "« Au plus tôt le » : premières dates possibles d'une expulsion, pas le paiement.",
  },
  "src/components/admin/AdminPipelinePanel.tsx": {
    patterns: ["au plus tôt"],
    reason: "Reprise au plus tôt d'une source de collecte suspendue (administration).",
  },
  "src/routes/privacy.tsx": {
    patterns: ["au plus tôt"],
    reason: "Durée de conservation d'une fiche sans date de vente, pas une échéance de paiement.",
  },
  // Copies connues, hors du périmètre de ce lot : textes éditoriaux ou zone d'un autre lot. Elles
  // gardent leurs propres mots ; les reprendre du module est une décision à part.
  "src/app/comment-ca-marche/page.tsx": {
    patterns: ["R. 322-50, 51 ou 56", "deux mois … adjudication"],
    reason: "Page éditoriale « Comment ça marche » (hors périmètre).",
  },
  "src/app/ventes-immobilieres-judiciaires/resources-guide.tsx": {
    patterns: [
      "art. 642",
      "R. 322-50, 51 ou 56",
      "premier jour ouvrable",
      "deux mois … adjudication",
    ],
    reason: "Guide éditorial des ventes judiciaires (hors périmètre).",
  },
  "src/components/home/HomeRules.tsx": {
    patterns: ["R. 322-50, 51 ou 56", "deux mois … adjudication"],
    reason: "Page d'accueil (hors périmètre).",
  },
  "src/components/home/HomeSections.tsx": {
    patterns: ["R. 322-50, 51 ou 56", "deux mois … adjudication"],
    reason: "Page d'accueil, questions fréquentes (hors périmètre).",
  },
  "src/components/sale-landing/BuyingSteps.tsx": {
    patterns: ["deux mois … adjudication"],
    reason:
      "Étape « Après la vente » des pages d'atterrissage (signalée, non reprise dans ce lot).",
  },
  "src/lib/property-report/financing-dossier.ts": {
    patterns: ["R. 322-50, 51 ou 56", "deux mois … adjudication"],
    reason: "Dossier de financement (lot d'un autre développeur, inchangé).",
  },
};

function normalized(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/^\s*\/\/.*$/gm, " ")
    .replace(/\{" "\}/g, " ")
    .replace(/['‘ʼ´]/g, "’")
    .replace(/\s+/g, " ");
}

function copiesIn(source: string): string[] {
  const text = normalized(source);
  return Object.entries(COPY_PATTERNS)
    .filter(([, pattern]) => pattern.test(text))
    .map(([name]) => name);
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("aucun autre fichier ne recopie les textes des délais", () => {
  it("attrape les copies déguisées (apostrophe droite, repli de Prettier, paraphrase, ligne suivante)", () => {
    const decoys = {
      apostrophe:
        'import type { SaleDeadline } from "@/lib/sale-deadlines";\nconst t = "le délai est prorogé jusqu\'au premier jour ouvrable suivant";',
      repli:
        'import { DEADLINES_CONFIRM_NOTICE } from "@/lib/sale-deadlines";\n<p>le délai est prorogé jusqu’au premier\n jour ouvrable suivant</p>',
      paraphrase:
        'import { saleDeadlines } from "@/lib/sale-deadlines";\nconst t = "dans les 2 mois suivant l’adjudication définitive";',
      ligneSuivante:
        'import { saleDeadlines } from "@/lib/sale-deadlines";\nconst label = "Paiement du prix,\\n" +\n  "au plus tôt";',
      article: 'const source = "art. R. 322-51 du CPCE";',
    };
    for (const [name, source] of Object.entries(decoys)) {
      expect(copiesIn(source), name).not.toEqual([]);
    }
  });

  it("ne trouve ces motifs que dans le module et dans les fichiers autorisés, listés un par un", () => {
    const root = process.cwd();
    const found: Record<string, string[]> = {};
    for (const path of sourceFiles(join(root, "src"))) {
      const file = relative(root, path).replaceAll("\\", "/");
      if (file === "src/lib/sale-deadlines.ts" || file.startsWith("src/content/")) continue;
      const hits = copiesIn(readFileSync(path, "utf8"));
      if (hits.length) found[file] = hits;
    }
    const allowed = Object.fromEntries(
      Object.entries(ALLOWED).map(([file, entry]) => [file, entry.patterns]),
    );
    expect(found).toEqual(allowed);
  });
});

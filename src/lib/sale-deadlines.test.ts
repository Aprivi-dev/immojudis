import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildReleaseCalendar } from "./release-calendar";
import { buildSaleDeadlinesCalendarFile } from "./sale-calendar";
import {
  DEADLINES_CONFIRM_NOTICE,
  PAYMENT_DEADLINE_TEXTS,
  SURENCHERE_DEADLINE_TEXTS,
  adjudicationDeadlineDays,
  saleDeadlines,
  saleDeadlinesApply,
} from "./sale-deadlines";
import { surenchereLines } from "./sale-result-emails";
import { surenchereWindow } from "./surenchere-window";

const base = {
  saleDate: "2026-10-14T12:00:00.000Z",
  venueType: "tribunal",
  legalFramework: "judicial_seizure",
  now: new Date("2026-10-16T09:00:00.000Z"),
};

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
  it("date la fin du délai de surenchère (10 jours) et le paiement (2 mois plus tard), sources citées", () => {
    const deadlines = saleDeadlines(base)!;
    expect(deadlines.map((deadline) => [deadline.key, deadline.isoDay])).toEqual([
      ["surenchere", "2026-10-24"],
      ["paiement", "2026-12-24"],
    ]);
    expect(deadlines[0].source).toContain("art. R. 322-51 du CPCE");
    expect(deadlines[0].source).toContain("art. 641 du Code de procédure civile");
    expect(deadlines[1].source).toContain("art. R. 322-56 et R. 322-58 du CPCE");
    // Dates indicatives, jamais des échéances fermes.
    expect(deadlines.every((deadline) => /\(date indicative\)/.test(deadline.label))).toBe(true);
    expect(deadlines[0].caveat).toContain("art. 642 du Code de procédure civile");
    expect(deadlines[0].caveat).toContain("ce report n’est pas calculé ici");
  });

  it("donne les textes validés, mot pour mot", () => {
    const [surenchere, paiement] = saleDeadlines(base)!;
    expect(surenchere).toMatchObject({
      label: "Fin du délai de surenchère (date indicative)",
      source:
        "Dix jours après l’audience, sans compter le jour de l’audience (art. R. 322-51 du CPCE ; art. 641 du Code de procédure civile).",
      caveat:
        "Si ce jour est un samedi, un dimanche ou un jour férié ou chômé, le délai est prorogé jusqu’au premier jour ouvrable suivant (art. 642 du Code de procédure civile) ; ce report n’est pas calculé ici. Une surenchère entraîne une nouvelle audience.",
    });
    expect(paiement).toMatchObject({
      label: "Paiement du prix et justificatif des frais : au plus tard (date indicative)",
      source:
        "Le prix doit être versé au séquestre ou consigné, et le paiement des frais taxés et des droits de mutation justifié au greffe, dans les deux mois de l’adjudication définitive (art. R. 322-56 et R. 322-58 du CPCE). Nous retenons comme point de départ la fin du délai de surenchère.",
      caveat:
        "Le point de départ est à confirmer avec votre avocat. L’échéance se décale si le délai de surenchère est prorogé, si une surenchère est formée, ou si elle tombe un samedi, un dimanche ou un jour férié. Passé ce délai, le prix porte intérêts au taux légal et la remise en vente du bien (réitération des enchères) peut être demandée. Le cahier des conditions de vente précise les modalités de paiement.",
    });
    expect(PAYMENT_DEADLINE_TEXTS.step.detail).toBe(
      "Le prix doit être versé au séquestre ou consigné, et le paiement des frais taxés et des droits de mutation justifié au greffe, dans les deux mois de l’adjudication définitive. Passé ce délai, le prix porte intérêts au taux légal et la remise en vente du bien (réitération des enchères) peut être demandée. Le titre d’expulsion ne s’exécute qu’une fois le prix versé ou consigné et les frais taxés payés.",
    );
    expect(SURENCHERE_DEADLINE_TEXTS.step.detail).toBe(
      "Pendant dix jours après l’audience, sans compter le jour de l’audience, toute personne peut former par acte d’avocat une surenchère d’au moins un dixième du prix principal ; une nouvelle audience remet alors le bien aux enchères. Si le dixième jour est un samedi, un dimanche ou un jour férié ou chômé, le délai est prorogé jusqu’au premier jour ouvrable suivant.",
    );
    expect(SURENCHERE_DEADLINE_TEXTS.postponement).toBe(
      "Si ce jour tombe un samedi, un dimanche ou un jour férié ou chômé, le délai est prorogé jusqu’au premier jour ouvrable suivant (art. 642 du Code de procédure civile) ; ce report n’est pas calculé ici. Faites confirmer la date par un avocat.",
    );
  });

  it("ne présente jamais le paiement du prix comme « au plus tôt »", () => {
    const paiement = saleDeadlines(base)!.find((deadline) => deadline.key === "paiement")!;
    const texts = [
      paiement.label,
      paiement.source,
      paiement.caveat,
      ...Object.values(PAYMENT_DEADLINE_TEXTS.step),
    ];
    for (const text of texts) expect(text, text).not.toMatch(/au plus t[ôo]t/i);
    expect(paiement.label).toContain("au plus tard");
    expect(PAYMENT_DEADLINE_TEXTS.step.dateLabel).toBe("Au plus tard le");
  });

  it("compte les dix jours depuis le jour civil de Paris de l'audience", () => {
    // 23 h 30 à Paris le 14 octobre (21 h 30 UTC) : toujours le 14.
    expect(saleDeadlines({ ...base, saleDate: "2026-10-14T21:30:00.000Z" })![0].isoDay).toBe(
      "2026-10-24",
    );
    // 0 h 30 à Paris le 15 octobre (22 h 30 UTC la veille) : le 15.
    expect(saleDeadlines({ ...base, saleDate: "2026-10-14T22:30:00.000Z" })![0].isoDay).toBe(
      "2026-10-25",
    );
  });

  it("ramène le paiement au dernier jour d'un mois plus court", () => {
    // Audience le 21 décembre : surenchère le 31 décembre, paiement « le 31 février » -> 28 février.
    const deadlines = saleDeadlines({ ...base, saleDate: "2026-12-21T12:00:00.000Z" })!;
    expect(deadlines[0].isoDay).toBe("2026-12-31");
    expect(deadlines[1].isoDay).toBe("2027-02-28");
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
      // Paiement « le 31 février » 2028 : dernier jour du mois, le 29.
      ["2027-12-21T09:30:00.000Z", "2027-12-31", "2028-02-29"],
    ];
    for (const [saleDate, surenchere, paiement] of cases) {
      const deadlines = saleDeadlines({ ...base, saleDate })!;
      expect(
        deadlines.map((deadline) => deadline.isoDay),
        saleDate,
      ).toEqual([surenchere, paiement]);
      // La fiche (calendrier de libération) donne les mêmes dates.
      const calendar = buildReleaseCalendar({ occupancyStatus: "owner_occupied", saleDate });
      expect(
        calendar?.steps.slice(1, 3).map((step) => step.date),
        saleDate,
      ).toEqual([surenchere, paiement]);
    }
    expect(adjudicationDeadlineDays("2026-12-31")).toEqual({
      surenchere: "2027-01-10",
      paiement: "2027-03-10",
    });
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
    { origin, now: base.now },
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
      "SUMMARY:Paiement du prix et justificatif des frais : au plus tard (date indicative) – Maison à Bordeaux",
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
  const unfold = (ics: string) => ics.replace(/\r\n /g, "").replace(/\\([,;\\])/g, "$1");

  it("la fiche, la page des ventes suivies, l'email et le .ics reprennent les mêmes textes", () => {
    // Fiche : le calendrier de libération.
    const calendar = buildReleaseCalendar({
      occupancyStatus: "owner_occupied",
      saleDate: base.saleDate,
    });
    const [, surenchereStep, paymentStep] = calendar!.steps;
    expect(surenchereStep).toMatchObject({
      detail: SURENCHERE_DEADLINE_TEXTS.step.detail,
      dateLabel: SURENCHERE_DEADLINE_TEXTS.step.dateLabel,
      source: { label: SURENCHERE_DEADLINE_TEXTS.step.reference },
    });
    expect(paymentStep).toMatchObject({
      detail: PAYMENT_DEADLINE_TEXTS.step.detail,
      dateLabel: PAYMENT_DEADLINE_TEXTS.step.dateLabel,
      dateNote: PAYMENT_DEADLINE_TEXTS.step.dateNote,
      source: { label: PAYMENT_DEADLINE_TEXTS.step.reference },
    });

    // Email de résultat : la phrase du report.
    const window = surenchereWindow({
      saleDate: base.saleDate,
      venueType: "tribunal",
      adjudicationConfirmed: true,
      now: base.now,
    });
    expect((surenchereLines(window) ?? []).join(" ")).toContain(
      SURENCHERE_DEADLINE_TEXTS.postponement,
    );

    // Fichier .ics : intitulé, source et réserve de chaque échéance.
    const ics = unfold(
      buildSaleDeadlinesCalendarFile(
        { saleId: "a1b2c3d4", deadlines: saleDeadlines(base), propertyType: "house", city: null },
        { origin: "https://www.immojudis.example", now: base.now },
      )!.body,
    );
    for (const texts of [SURENCHERE_DEADLINE_TEXTS, PAYMENT_DEADLINE_TEXTS]) {
      expect(ics).toContain(`SUMMARY:${texts.label}`);
      expect(ics).toContain(texts.source);
      expect(ics).toContain(texts.caveat);
    }
  });

  it("aucun écran ne recopie ces textes : chacun les importe du module des délais", () => {
    // La page des ventes suivies est vérifiée au rendu dans `PastFollowedSales.test.tsx`.
    for (const file of [
      "src/lib/release-calendar.ts",
      "src/lib/sale-result-emails.ts",
      "src/lib/sale-calendar.ts",
      "src/components/PastFollowedSales.tsx",
    ]) {
      const source = readFileSync(join(process.cwd(), file), "utf8");
      expect(source, file).toContain('from "@/lib/sale-deadlines"');
      expect(source, file).not.toContain("jusqu’au premier jour ouvrable");
      expect(source, file).not.toContain("deux mois de l’adjudication");
      expect(source, file).not.toMatch(/(paiement|prix)[^\n]*au plus tôt/i);
    }
  });
});

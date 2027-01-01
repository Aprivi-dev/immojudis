import { describe, expect, it } from "vitest";
import {
  clay,
  constraint,
  finding,
  flood,
  landContext,
  landReport,
  OUTSIDE,
  parcel,
  rectangle,
  zone,
} from "@/test/land-report-cases";
import { buildLandSummary, type LandSummaryContext } from "./land-report-summary";

type ReportCase = Parameters<typeof landReport>[0];

/** Espaces insécables des surfaces ramenées à des espaces, pour lire les phrases attendues. */
function summary(report: ReportCase = {}, context: Partial<LandSummaryContext> = {}) {
  const built = buildLandSummary(landReport(report), landContext(context));
  return JSON.parse(JSON.stringify(built).replace(/[\u00a0\u202f]/g, " ")) as typeof built;
}
const titles = (report: ReportCase, context?: Partial<LandSummaryContext>) =>
  summary(report, context).points.map(({ title }) => title);

const atAddress = parcel(0, { match: "address_point" });
const two = [parcel(0), parcel(1)];

describe("niveau, identité et preuve", () => {
  it("confirmée : citée dans l'annonce", () => {
    expect(summary()).toMatchObject({
      level: "confirmed",
      identity: "Parcelle AB 12 · 640 m² au cadastre",
      proof: { text: "Citée dans l’annonce et retrouvée au cadastre.", documentUrl: null },
      parcels: [{ id: parcel().id }],
    });
  });

  it.each([
    [4, "Citée dans le cahier des conditions de vente, page 4, et retrouvée au cadastre."],
    [null, "Citée dans le cahier des conditions de vente et retrouvée au cadastre."],
  ])("confirmée : citée dans une pièce (page %s)", (page, text) => {
    const url = "https://exemple.test/cahier.pdf";
    expect(
      summary(
        { parcels: [parcel(0, { match: "document_reference" })] },
        {
          citingDocument: { label: "le cahier des conditions de vente", page, url },
        },
      ).proof,
    ).toEqual({ text, documentUrl: url });
  });

  it("confirmée : référence enregistrée avec la vente", () => {
    expect(summary({ parcels: [parcel(0, { match: "stored_reference" })] }).proof.text).toBe(
      "Référence cadastrale du dossier de vente, retrouvée au cadastre.",
    );
  });

  it("deux parcelles citées et retrouvées : confirmées, pas « plusieurs possibles »", () => {
    expect(summary({ parcels: two })).toMatchObject({
      level: "confirmed",
      identity: "2 parcelles : AB 12, AB 13 · 1 280 m² au total",
      proof: { text: "Citées dans l’annonce et retrouvées au cadastre." },
    });
  });

  it("au-delà de quatre parcelles, compte les autres ; sans une surface, aucun total", () => {
    const five = [0, 1, 2, 3, 4].map((index) =>
      parcel(index, index === 4 ? { surfaceM2: null } : {}),
    );
    expect(summary({ parcels: five }).identity).toBe(
      "5 parcelles : AB 12, AB 13, AB 14 et 2 autres",
    );
  });

  it("une partie des références retrouvée : le dit, sans parler d'écart de surface", () => {
    const partial = summary({ parcels: two, cited: 3 }, { landSurfaceM2: 5_000 });
    expect(partial.notes).toEqual([
      "2 parcelles retrouvées sur 3 citées. Ce qui suit ne porte que sur ces 2 parcelles.",
    ]);
    expect(partial.points).toEqual([]);
  });

  it("probable : à l'adresse, à confirmer dans le cahier", () => {
    const probable = summary({ parcels: [atAddress], findings: [flood()] });
    expect(probable).toMatchObject({
      level: "probable",
      identity: "Parcelle probable : AB 12 · 640 m² au cadastre",
      pointsHeading: "À regarder de près, si c’est bien cette parcelle",
      proof: {
        text: "Trouvée à partir de l’adresse. À confirmer dans le cahier des conditions de vente avant d’enchérir.",
      },
    });
    expect(probable.parcels).toHaveLength(1);
  });

  it("douteuse : ni urbanisme ni contour, seuls les constats au point de l'adresse", () => {
    const doubtful = summary(
      {
        parcels: [atAddress],
        findings: [flood()],
        constraints: [constraint("servitude", "PM1"), constraint("servitude", "AC1")],
      },
      { landSurfaceM2: 1_200, venue: "notary" },
    );
    expect(doubtful).toMatchObject({
      level: "doubtful",
      identity: "Parcelle à confirmer",
      proof: {
        text: "L’adresse mène à la parcelle AB 12 (640 m²), mais l’annonce indique 1 200 m² de terrain. Demandez la référence cadastrale au notaire.",
      },
      planning: null,
      parcels: [],
    });
    expect(doubtful.points.map(({ title }) => title)).toEqual([
      "Dans une zone inondable cartographiée (crue de probabilité forte), au point de l’adresse",
    ]);
    expect(doubtful.unverified).toContain("servitudes (parcelle à confirmer)");
  });

  it("plusieurs parcelles à l'adresse : n'en choisit ni n'en nomme aucune", () => {
    const overlapping = [atAddress, { ...atAddress, id: "99999000AB0013", number: "0013" }];
    const several = summary({ parcels: overlapping });
    expect(several).toMatchObject({
      level: "several",
      identity: "Plusieurs parcelles possibles",
      planning: null,
      parcels: [],
    });
    expect(JSON.stringify(several)).not.toMatch(/AB 1[23]/);
    const ids = overlapping.map(({ id }) => id);
    expect(
      summary({ parcels: overlapping, zones: [zone("UB", "U", { parcelIds: ids })] }).planning,
    ).toBe("Zone UB, urbaine : secteur déjà bâti ou équipé.");
  });

  it("inconnue : dit quoi demander, rien d'autre", () => {
    expect(summary({ parcels: [], zones: [] }, { venue: "state" })).toMatchObject({
      level: "unknown",
      identity: "Parcelle non identifiée",
      proof: {
        text: "Aucune référence cadastrale trouvée dans l’annonce, et l’adresse n’est pas assez précise. À demander au service qui vend : la section et le numéro de la parcelle.",
      },
      planning: null,
      points: [],
      nothingFound: null,
    });
    // Cadastre en panne : l'adresse n'y est pour rien.
    expect(
      summary({ parcels: [], statuses: { "cadastre.parcels": "unavailable" } }).proof.text,
    ).toContain("une source n’a pas répondu");
  });

  it("citée mais introuvable : ne se rabat pas sur la parcelle de l'adresse", () => {
    const missing = {
      cited: 1,
      notFound: [{ section: "AB", number: "12", source: "listing" }],
    } satisfies ReportCase;
    for (const parcels of [[], [atAddress]]) {
      expect(summary({ parcels, ...missing, findings: [flood()] })).toMatchObject({
        level: "unknown",
        identity: "Parcelle AB 12, non retrouvée au cadastre",
        proof: {
          text: "Citée dans l’annonce. Section et numéro à vérifier auprès de l’avocat poursuivant.",
        },
        points: [],
        parcels: [],
      });
    }
    for (const status of ["unavailable", "not_checked"] as const) {
      expect(
        summary({ parcels: [], ...missing, statuses: { "cadastre.parcels": status } }),
      ).toMatchObject({
        identity: "Parcelle AB 12",
        proof: { text: "Citée dans l’annonce. Cadastre non consulté pour le moment." },
      });
    }
    // Dossier sans le détail des références : dit sans nommer.
    expect(summary({ parcels: [], cited: 1 })).toMatchObject({
      identity: "Parcelle citée, non retrouvée au cadastre",
      proof: {
        text: "Référence cadastrale de la vente. Section et numéro à vérifier auprès de l’avocat poursuivant.",
      },
    });
  });

  it("vente passée : identité et preuve, sans démarche à faire", () => {
    expect(summary({ parcels: [atAddress], findings: [flood()] }, { closed: true })).toMatchObject({
      identity: "Parcelle probable : AB 12 · 640 m² au cadastre",
      proof: { text: "Trouvée à partir de l’adresse." },
      planning: null,
      points: [],
      unverified: null,
    });
  });
});

describe("type de bien", () => {
  it("appartement : la parcelle de l'immeuble, sans écart de surface ni urbanisme", () => {
    const apartment = summary(
      {
        constraints: [constraint("servitude", "PM1"), constraint("prescription", "05")],
        findings: [clay()],
      },
      { propertyFamily: "apartment", landSurfaceM2: 50 },
    );
    expect(apartment).toMatchObject({
      level: "confirmed",
      identity: "Parcelle AB 12 · 640 m² pour tout l’immeuble",
      notes: ["Cette parcelle est celle de l’immeuble, pas celle de votre lot."],
      planning: null,
    });
    expect(apartment.points.map(({ title }) => title)).toEqual([
      "L’immeuble est dans le périmètre d’un plan de prévention des risques naturels",
    ]);
  });

  it("parking ou bien inconnu : quel lot est vendu", () => {
    for (const propertyFamily of ["parking", "other", "unknown"] as const) {
      expect(summary({}, { propertyFamily, venue: "notary" }).notes).toEqual([
        "La parcelle peut porter plusieurs lots : vérifiez lequel est vendu dans le cahier des charges.",
      ]);
    }
  });

  it("terrain sans zone : constructibilité non vérifiée, jamais « rien de particulier »", () => {
    const land = summary({ zones: [] }, { propertyFamily: "land" });
    expect(land.planning).toBe(
      "Constructibilité non vérifiée : demandez un certificat d’urbanisme à la mairie.",
    );
    expect(land.nothingFound?.title).toBe("Vérification incomplète.");
  });
});

describe("ligne Urbanisme", () => {
  it("zone en clair, zone de l'annonce qui diffère, droit de préemption", () => {
    expect(
      summary({ constraints: [constraint("information", "04-00")] }, { listingZone: "UB" })
        .planning,
    ).toBe(
      "Zone UCa2, urbaine : secteur déjà bâti ou équipé. L’annonce cite la zone UB : à vérifier en mairie. La commune a un droit de préemption dans ce secteur.",
    );
  });

  it("le code 04 d'une prescription est du stationnement, le 33 un droit sur les commerces", () => {
    expect(
      summary({
        constraints: [constraint("prescription", "04-00"), constraint("information", "33-00")],
      }).planning,
    ).not.toContain("préemption");
  });

  it("zone absente : non vérifié", () => {
    expect(summary({ zones: [] }).planning).toBe("Zonage non vérifié.");
  });
});

describe("à regarder de près", () => {
  it.each<[string, ReportCase, Partial<LandSummaryContext>, string[]]>([
    [
      "écart de surface",
      {},
      { landSurfaceM2: 1_200 },
      ["Surface : 640 m² au cadastre, 1 200 m² dans l’annonce"],
    ],
    [
      "zone agricole",
      { zones: [zone("Ap", "A")] },
      { propertyFamily: "land" },
      ["Classée en zone agricole (A) : construire y est en principe très limité"],
    ],
    [
      "zone à urbaniser plus tard",
      { zones: [zone("2AU", "AUs")] },
      { propertyFamily: "land" },
      [
        "Classée en zone à urbaniser plus tard (AUs) : construire y suppose en général une évolution du PLU",
      ],
    ],
    [
      "emplacement réservé, par son code ou son libellé",
      { constraints: [constraint("prescription", "05-01")] },
      {},
      ["Une partie du terrain est réservée pour un projet public"],
    ],
    [
      "espace boisé classé",
      { constraints: [constraint("prescription", "01-00")] },
      {},
      ["Un espace boisé classé couvre au moins une partie du terrain"],
    ],
    [
      "zone inondable et plan de prévention : une seule ligne",
      {
        findings: [flood("aléa de probabilité moyenne")],
        constraints: [constraint("servitude", "PM1")],
      },
      {},
      ["Dans une zone inondable cartographiée (crue de probabilité moyenne)"],
    ],
    [
      "plan de prévention repris au PLU",
      {
        constraints: [
          constraint("prescription", "02-00", { label: "PPRi : ZONAGE Réglementaire M-UCH" }),
        ],
      },
      {},
      ["Dans le périmètre d’un plan de prévention des risques naturels"],
    ],
    [
      "argiles",
      { findings: [clay()] },
      {},
      ["Sol argileux : exposition forte au retrait et au gonflement"],
    ],
    ["argiles moyennes sous une maison : rien", { findings: [clay("Exposition moyenne")] }, {}, []],
    [
      "argiles moyennes sous un terrain",
      { findings: [clay("Exposition moyenne")] },
      { propertyFamily: "land" },
      ["Sol argileux : exposition moyenne au retrait et au gonflement"],
    ],
    [
      "servitude de pollution",
      { constraints: [constraint("servitude", "PM2")] },
      {},
      ["Une servitude liée à une pollution ou à un site industriel touche la parcelle"],
    ],
    [
      "cavité à une distance connue et proche",
      { findings: [finding("cavites-1", { scope: "radius", status: "nearby", distanceM: 62 })] },
      {},
      ["Cavité souterraine recensée à environ 60 m"],
    ],
    [
      "secteur protégé",
      { constraints: [constraint("servitude", "AC4")] },
      {},
      ["Secteur protégé : les travaux extérieurs peuvent demander un accord particulier"],
    ],
  ])("%s", (_, report, context, expected) => {
    expect(titles(report, context)).toEqual(expected);
  });

  it.each<[string, ReportCase]>([
    [
      "le plan de prévention de Géorisques",
      { findings: [finding("pprn-1", { category: "flood" })] },
    ],
    [
      "un constat de commune",
      { findings: [finding("tri-1", { scope: "commune", status: "communal" })] },
    ],
    [
      "un constat de rayon",
      { findings: [finding("ssp-1", { scope: "radius", status: "nearby" })] },
    ],
    [
      "une cavité sans distance, ou lointaine",
      {
        findings: [
          finding("cavites-1", { scope: "radius", status: "nearby" }),
          finding("mvt-1", { scope: "radius", status: "nearby", distanceM: 400 }),
        ],
      },
    ],
    ["le point de l'adresse hors de la parcelle citée", { findings: [flood(undefined, OUTSIDE)] }],
    [
      "une contrainte sans parcelle",
      { constraints: [constraint("servitude", "PM1", { parcelIds: [] })] },
    ],
    [
      "un périmètre qui touche seulement la limite",
      {
        constraints: [
          constraint("prescription", "05", { geometry: rectangle(2.001, 48, 2.002, 48.001) }),
        ],
      },
    ],
    [
      "un plan de prévention technologique repris au PLU",
      { constraints: [constraint("prescription", "02-00", { label: "PPRT : zone bleue" })] },
    ],
    ["le débroussaillement", { findings: [finding("old-1", { category: "fire" })] }],
  ])("jamais %s", (_, report) => {
    expect(titles(report)).toEqual([]);
  });

  it("débroussaillement : non repris, mais pas passé sous silence", () => {
    expect(summary({ findings: [finding("old-1")] })).toMatchObject({
      nothingFound: { title: "Vérification incomplète." },
      unverified:
        "Non vérifié : débroussaillement (réponse à lire dans le dossier complet). Ce n’est pas une absence de risque.",
    });
  });

  it("quatre constats : trois affichés, un autre dans le dossier", () => {
    const many = summary(
      {
        findings: [flood(), clay()],
        constraints: [constraint("prescription", "05"), constraint("servitude", "AC1")],
      },
      {},
    );
    expect(many.points.map(({ key }) => key)).toEqual(["reserved", "flood", "clay"]);
    expect(many.morePoints).toBe(1);
  });

  it("plusieurs parcelles : dit laquelle est touchée, et laquelle a été lue", () => {
    const lot = summary({
      parcels: two,
      findings: [flood()],
      constraints: [constraint("servitude", "AC1", { parcelIds: [parcel(1).id] })],
    });
    expect(lot.points.map(({ title }) => title)).toEqual([
      "Dans une zone inondable cartographiée (crue de probabilité forte), sur la parcelle AB 12",
      "Secteur protégé : les travaux extérieurs peuvent demander un accord particulier, sur la parcelle AB 13",
    ]);
    expect(lot.unverified).toContain("argiles");
    expect(lot.unverified).toContain("lu seulement sur la parcelle AB 12");
  });

  it("sujet déjà relevé dans les pièces : rappelé, pas répété", () => {
    expect(summary({ findings: [flood()] }, { knownRiskTypes: ["flood_zone"] })).toMatchObject({
      points: [],
      nothingFound: null,
      alreadyRaised: "Déjà relevé dans les pièces, plus haut : inondation.",
    });
  });
});

describe("terrain à cheval sur une zone agricole ou naturelle", () => {
  const straddling = (east: number | null) => [
    zone("UB", "U", { geometry: rectangle(2, 48, 2.001, 48.001) }),
    zone("N", "N", east === null ? {} : { geometry: rectangle(1.999, 48, east, 48.001) }),
  ];

  it("part calculée au-dessus de 10 % : affichée, avec la part", () => {
    const land = summary({ zones: straddling(2.0004) }, { propertyFamily: "land" });
    expect(land.points[0]!.title).toBe(
      "En partie en zone naturelle (N), environ 40 % du terrain : construire y est en principe très limité",
    );
    expect(land.planning).toBe("Plusieurs zones : UB (urbaine) et N (naturelle).");
  });

  it("part de 10 % ou moins : la zone voisine n'apparaît nulle part", () => {
    const land = summary({ zones: straddling(2.00005) }, { propertyFamily: "land" });
    expect(land.points).toEqual([]);
    expect(land.planning).toBe("Zone UB, urbaine : secteur déjà bâti ou équipé.");
    expect(land.unverified).toBeNull();
  });

  it("part inconnue : non affichée, et dite non vérifiée", () => {
    const land = summary({ zones: straddling(null) }, { propertyFamily: "land" });
    expect(land.points).toEqual([]);
    expect(land.unverified).toContain("part en zone agricole ou naturelle non calculée");
  });
});

describe("rien trouvé, ou non vérifié", () => {
  it("toutes les cartes ont répondu", () => {
    expect(summary()).toMatchObject({
      nothingFound: {
        title: "Rien de particulier dans les cartes lues pour cette parcelle.",
        text: "Cela ne prouve pas l’absence de risque. L’état des risques joint à la vente et la visite restent à vérifier.",
      },
      unverified: null,
    });
  });

  it("source en panne : non vérifié, jamais « rien de particulier » seul", () => {
    expect(summary({ statuses: { tri: "unavailable", rga: "partial" } })).toMatchObject({
      nothingFound: {
        title: "Vérification incomplète.",
        text: "Rien de particulier dans les cartes qui ont répondu.",
      },
      unverified:
        "Non vérifié : inondation, argiles (source indisponible). Ce n’est pas une absence de risque.",
    });
  });

  it("cartes lues hors de la parcelle : position trop imprécise", () => {
    expect(summary({ point: OUTSIDE }).unverified).toBe(
      "Non vérifié : inondation, argiles, débroussaillement (position trop imprécise). Ce n’est pas une absence de risque.",
    );
  });

  it("source absente du dossier : non vérifiée", () => {
    const report = landReport();
    report.risks.checks = [];
    report.planning.checks = [];
    expect(buildLandSummary(report, landContext()).nothingFound).toEqual({
      title: "Vérification incomplète.",
      text: "Aucune des cartes utiles n’a pu être lue.",
    });
  });
});

it("vocabulaire : ni promesse, ni avis, ni montant, dans tous les cas", () => {
  const everything: ReportCase = {
    findings: [flood(), clay(), finding("cavites-1", { scope: "radius", distanceM: 40 })],
    constraints: [
      constraint("prescription", "05"),
      constraint("prescription", "01"),
      ...["PM1", "PM2", "AC1"].map((code) => constraint("servitude", code)),
      constraint("information", "04"),
    ],
    zones: [zone("N", "N")],
  };
  const families = ["apartment", "house", "building", "land", "parking", "commercial"] as const;
  const venues = ["court", "notary", "state", "other"] as const;
  const reports: ReportCase[] = [
    everything,
    { ...everything, parcels: [atAddress] },
    { ...everything, parcels: [atAddress, { ...atAddress, id: "x" }] },
    { ...everything, constraints: [], findings: [clay()] },
    { parcels: [] },
    { parcels: [], cited: 2 },
    { statuses: { tri: "not_checked" } },
    {},
  ];
  for (const report of reports)
    for (const propertyFamily of families)
      for (const venue of venues)
        for (const landSurfaceM2 of [null, 2_000]) {
          const { version: _version, ...texts } = summary(report, {
            propertyFamily,
            venue,
            landSurfaceM2,
          });
          expect(JSON.stringify(texts)).not.toMatch(
            /conseil|recommand|garanti|décote|bonne affaire|idéal|à éviter|sans risque|aucun risque|€|undefined|null m²/i,
          );
        }
});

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
  zone,
} from "@/test/land-report-cases";
import { rectangle } from "@/test/land-report-fixtures";
import { LAND_BUILDINGS_VERSION } from "./land-planning/buildings";
import type { LandReferenceNotFound } from "./land-report-types";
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

  const missing = (outcome: LandReferenceNotFound["outcome"], number = "12") => ({
    section: "AB",
    number,
    source: "listing" as const,
    outcome,
  });

  it("citée mais absente du cadastre : ne se rabat pas sur la parcelle de l'adresse", () => {
    for (const parcels of [[], [atAddress]]) {
      expect(
        summary({ parcels, cited: 1, notFound: [missing("absent")], findings: [flood()] }),
      ).toMatchObject({
        level: "unknown",
        identity: "Parcelle AB 12, non retrouvée au cadastre",
        proof: {
          text: "Citée dans l’annonce. Section et numéro à vérifier auprès de l’avocat poursuivant.",
        },
        points: [],
        parcels: [],
        unverified: null,
      });
    }
  });

  it("citée mais jamais cherchée (commune contredite) : ne dit pas « non retrouvée »", () => {
    expect(
      summary({ parcels: [atAddress], cited: 1, notFound: [missing("not_searched")] }),
    ).toMatchObject({
      level: "unknown",
      identity: "Parcelle AB 12",
      proof: {
        text: "Citée dans l’annonce, mais la commune ou la référence reste à préciser : nous n’avons pas pu la chercher au cadastre. Commune, section et numéro à vérifier auprès de l’avocat poursuivant.",
      },
    });
    // Dossier sans le détail des références : dit sans nommer, ni conclure.
    expect(summary({ parcels: [], cited: 1 })).toMatchObject({
      identity: "Parcelle citée",
      proof: { text: expect.stringContaining("nous n’avons pas pu la chercher au cadastre") },
    });
  });

  it("cadastre en panne : non vérifié, sans démarche", () => {
    expect(summary({ parcels: [], cited: 1, notFound: [missing("unavailable")] })).toMatchObject({
      identity: "Parcelle AB 12",
      proof: { text: "Citée dans l’annonce." },
      unverified:
        "Non vérifié : cadastre indisponible pour AB 12. Ce n’est pas une absence de risque.",
    });
  });

  it("raisons différentes : une phrase par raison", () => {
    expect(
      summary({
        parcels: [],
        cited: 2,
        notFound: [missing("absent"), missing("not_searched", "13")],
      }).proof.text,
    ).toBe(
      "Citées dans l’annonce. Non retrouvée au cadastre : AB 12. Non cherchée au cadastre, la commune ou la référence reste à préciser : AB 13. Commune, section et numéro à vérifier auprès de l’avocat poursuivant.",
    );
  });

  it("au-delà de la limite : dit que c'est la nôtre", () => {
    const notFound = [missing("over_limit", "16"), missing("over_limit", "17")];
    const six = summary({
      parcels: [0, 1, 2, 3].map((index) => parcel(index)),
      cited: 6,
      notFound,
    });
    expect(six.notes).toEqual([
      "4 parcelles retrouvées sur 6 citées. Ce qui suit ne porte que sur ces 4 parcelles.",
      "Nous ne cherchons que les quatre premières références : AB 16, AB 17 non lues.",
    ]);
  });

  it("référence sans préfixe qui existe plusieurs fois : le préfixe est à vérifier", () => {
    const report = { parcels: [], cited: 1, notFound: [missing("several")] };
    const sentence =
      "AB 12 désigne plusieurs parcelles de la commune : préfixe à vérifier auprès de l’avocat poursuivant.";
    expect(summary(report).proof.text).toBe(`Citée dans l’annonce. ${sentence}`);
    expect(summary(report, { closed: true }).proof.text).toBe("Citée dans l’annonce.");
    expect(summary({ cited: 2, notFound: [missing("several")] }).notes).toContain(sentence);
  });

  it("recherche d'adresse en panne : non vérifié, sans démarche ni cadastre mis en cause", () => {
    expect(
      summary({ parcels: [], cited: 1, notFound: [missing("address_unavailable")] }),
    ).toMatchObject({
      identity: "Parcelle AB 12",
      proof: { text: "Citée dans l’annonce." },
      unverified:
        "Non vérifié : commune de la parcelle (recherche d’adresse indisponible). Ce n’est pas une absence de risque.",
    });
  });

  it("deux références, l'une en panne : jamais « Rien de particulier » seul", () => {
    const partial = summary({ cited: 2, notFound: [missing("unavailable", "13")] });
    expect(partial).toMatchObject({
      level: "confirmed",
      notes: ["1 parcelle retrouvée sur 2 citées. Ce qui suit ne porte que sur cette parcelle."],
      nothingFound: { title: "Vérification incomplète." },
    });
    expect(partial.unverified).toContain("cadastre indisponible pour AB 13");
    expect(summary({ cited: 2, notFound: [missing("absent", "13")] }).notes).toContain(
      "Non retrouvée au cadastre : AB 13.",
    );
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
      notes: ["Cette parcelle est celle de l’immeuble, pas celle du lot vendu."],
      planning: null,
    });
    expect(apartment.points.map(({ title }) => title)).toEqual([
      "L’immeuble est dans le périmètre d’un plan de prévention des risques naturels ou miniers",
    ]);
  });

  it("parking ou bien inconnu : quel lot est vendu", () => {
    for (const propertyFamily of ["parking", "other", "unknown"] as const) {
      expect(summary({}, { propertyFamily, venue: "notary" }).notes).toEqual([
        "La parcelle peut porter plusieurs lots : vérifiez lequel est vendu dans le cahier des charges.",
      ]);
    }
  });

  it("parking sur deux parcelles : au pluriel", () => {
    expect(summary({ parcels: two }, { propertyFamily: "parking" }).notes[0]).toMatch(
      /^Les parcelles peuvent porter plusieurs lots/,
    );
  });

  it("terrain sans zone : constructibilité non vérifiée, jamais « rien de particulier »", () => {
    const land = summary({ zones: [] }, { propertyFamily: "land" });
    expect(land.planning).toBe(
      "Constructibilité non vérifiée : demandez un certificat d’urbanisme à la mairie (comptez un à deux mois).",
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
      "Zone UCa2, urbaine : secteur déjà bâti ou équipé. L’annonce cite la zone UB : à vérifier en mairie. Droit de préemption : après l’audience, une collectivité peut parfois acheter le bien à votre place, au prix de la dernière enchère.",
    );
    expect(
      summary({ constraints: [constraint("information", "04-00")] }, { venue: "notary" }).planning,
    ).toMatch(
      /Droit de préemption : une collectivité peut parfois acheter le bien à votre place\.$/,
    );
  });

  it("le code 04 d'une prescription est du stationnement, le 33 un droit sur les commerces", () => {
    expect(
      summary({
        constraints: [constraint("prescription", "04-00"), constraint("information", "33-00")],
      }).planning,
    ).not.toContain("préemption");
  });

  it("droit de préemption dont le périmètre touche seulement la limite : rien", () => {
    const geometry = rectangle(2.001, 48, 2.002, 48.001);
    expect(
      summary({ constraints: [constraint("information", "04", { geometry })] }).planning,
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
      [
        "Le plan d’urbanisme réserve au moins une partie du terrain à un projet public, ou y gèle les constructions",
      ],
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
      ["Dans le périmètre d’un plan de prévention des risques naturels ou miniers"],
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
      ["Une servitude liée à une pollution ou à un risque industriel touche la parcelle"],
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
      [
        "Secteur protégé : les travaux extérieurs peuvent exiger une autorisation, souvent après avis de l’architecte des Bâtiments de France",
      ],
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
      unverified: expect.stringContaining(
        "Non vérifié : débroussaillement (réponse à lire dans le dossier complet). Ce n’est pas une absence de risque.",
      ),
    });
  });

  it("emplacement réservé : tout le terrain, ou gel en attendant un projet", () => {
    const whole = { geometry: rectangle(1.999, 47.999, 2.002, 48.002) };
    expect(titles({ constraints: [constraint("prescription", "05-01", whole)] })).toEqual([
      "Le plan d’urbanisme réserve le terrain à un projet public, ou y gèle les constructions",
    ]);
    expect(titles({ constraints: [constraint("prescription", "05-07", whole)] })).toEqual([
      "Le plan d’urbanisme gèle les constructions sur le terrain, en attendant un projet",
    ]);
    expect(titles({ constraints: [constraint("prescription", "05-07")] })).toEqual([
      "Le plan d’urbanisme gèle les constructions sur au moins une partie du terrain, en attendant un projet",
    ]);
  });

  it("deux codes réservés : le plus étendu, puis le gel, quel que soit l'ordre de la source", () => {
    const reserved = (typeCode: string, share: number) =>
      constraint("prescription", typeCode, {
        geometry: rectangle(2, 48, 2 + 0.001 * share, 48.001),
      });
    const bothOrders = (...constraints: ReturnType<typeof reserved>[]) =>
      [constraints, [...constraints].reverse()].map((list) => titles({ constraints: list })[0]);
    const frozen = "Le plan d’urbanisme gèle les constructions sur";
    const whole = `${frozen} le terrain, en attendant un projet`;
    expect(bothOrders(reserved("05-01", 0.02), reserved("05-07", 1))).toEqual([whole, whole]);
    expect(bothOrders(reserved("05-01", 1), reserved("05-07", 1))).toEqual([whole, whole]);
    for (const title of bothOrders(reserved("05-07", 0.02), reserved("05-02", 0.6))) {
      expect(title).toContain("réserve au moins une partie du terrain");
    }
  });

  it("petite part d'un grand terrain : compte dès 100 m², pas en dessous", () => {
    const large = [parcel(0, { surfaceM2: 50_000 })];
    const strip = (share: number) =>
      titles({
        parcels: large,
        constraints: [
          constraint("prescription", "05", {
            geometry: rectangle(2, 48, 2 + 0.001 * share, 48.001),
          }),
        ],
      });
    expect(strip(0.009)).toHaveLength(1); // 450 m²
    expect(strip(0.001)).toEqual([]); // 50 m² : un tracé décalé de 20 cm
  });

  it("deux morceaux de 90 m² du même type : additionnés avant le seuil", () => {
    const piece = (west: number, typeCode = "05") =>
      constraint("prescription", typeCode, {
        geometry: rectangle(west, 48, west + 0.0000018, 48.001),
      });
    const parcels = [parcel(0, { surfaceM2: 50_000 })];
    expect(titles({ parcels, constraints: [piece(2), piece(2.0009)] })).toHaveLength(1);
    expect(titles({ parcels, constraints: [piece(2), piece(2.0009, "01")] })).toEqual([]);
  });

  it("emplacement réservé sous 100 m² et 5 % : touche la limite ou une partie", () => {
    const strip = (share: number, typeCode: string, surfaceM2 = 300) =>
      titles({
        parcels: [parcel(0, { surfaceM2 })],
        constraints: [
          constraint("prescription", typeCode, {
            geometry: rectangle(2, 48, 2 + 0.001 * share, 48.001),
          }),
        ],
      })[0];
    expect(strip(0.03, "05-01")).toBe(
      "Un secteur que le plan d’urbanisme réserve à un projet public, ou gèle, touche la limite ou une partie du terrain",
    );
    expect(strip(0.03, "05-07")).toBe(
      "Un secteur où le plan d’urbanisme gèle les constructions, en attendant un projet, touche la limite ou une partie du terrain",
    );
    expect(strip(0.08, "05-01")).toContain("au moins une partie du terrain");
    expect(strip(0.03, "05-01", 5_000)).toContain("au moins une partie du terrain");
  });

  it("plan de prévention : la consigne tient en une phrase", () => {
    expect(summary({ constraints: [constraint("servitude", "PM1")] }).points[0]!.check).toBe(
      "Lisez l’état des risques, à demander s’il manque, et le règlement du plan en mairie : interdictions et travaux imposés.",
    );
  });

  it("crue avec changement climatique : dite, et après une crue plus probable", () => {
    const climate = flood("Aléa de probabilité moyenne avec changement climatique");
    expect(titles({ findings: [climate] })).toEqual([
      "Dans une zone inondable cartographiée (crue de probabilité moyenne, avec changement climatique)",
    ]);
    const likely = { ...flood("aléa de probabilité moyenne"), id: "tri-2" };
    expect(titles({ findings: [climate, likely] })).toEqual([
      "Dans une zone inondable cartographiée (crue de probabilité moyenne)",
    ]);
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
      "Secteur protégé : les travaux extérieurs peuvent exiger une autorisation, souvent après avis de l’architecte des Bâtiments de France, sur la parcelle AB 13",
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
    expect(land.unverified).not.toContain("Non vérifié");
  });

  it.each([
    ["A", "N", "zone agricole (A) et zone naturelle (N)"],
    ["Nh", "N", "zone naturelle (N)"],
  ])("deux zones %s et %s de 8 %% : jugées ensemble", (first, second, names) => {
    const zones = [
      zone("UB", "U", { geometry: rectangle(2, 48, 2.00084, 48.001) }),
      zone(first, first[0]!, { geometry: rectangle(2.00084, 48, 2.00092, 48.001) }),
      zone(second, second, { geometry: rectangle(2.00092, 48, 2.001, 48.001) }),
    ];
    expect(titles({ zones })).toEqual([
      `En partie en ${names}, environ 16 % du terrain : construire y est en principe très limité`,
    ]);
  });

  it("petite parcelle du lot entièrement en zone naturelle : dite, même sous 10 % du lot", () => {
    const small = rectangle(2.001, 48, 2.001087, 48.001);
    const lot = summary({
      parcels: [parcel(0), parcel(1, { surfaceM2: 56, geometry: small })],
      zones: [
        zone("UB", "U", { geometry: rectangle(2, 48, 2.001, 48.001) }),
        zone("N", "N", { geometry: small }),
      ],
    });
    expect(lot.points[0]!.title).toContain(
      "En partie en zone naturelle (N), environ 8 % du terrain",
    );
  });

  it("9 % en zone naturelle, citée par l'annonce : tue dans le résumé, donc à vérifier", () => {
    const zones = straddling(2.00009);
    expect(summary({ zones }, { listingZone: "N" }).planning).toContain(
      "L’annonce cite la zone N : à vérifier en mairie.",
    );
    expect(summary({ zones }, { listingZone: "UB" }).planning).not.toContain("L’annonce cite");
    expect(summary({ zones }, { listingZone: "UC" }).planning).toContain("L’annonce cite");
  });

  it("une seconde zone agricole ou naturelle de 3 % : pas ajoutée au titre", () => {
    const split = (share: number) => {
      const edge = 2.001 - 0.001 * share;
      return titles({
        zones: [
          zone("A", "A", { geometry: rectangle(2, 48, edge, 48.001) }),
          zone("N", "N", { geometry: rectangle(edge, 48, 2.001, 48.001) }),
        ],
      })[0];
    };
    expect(split(0.03)).toMatch(/^Classée en zone agricole \(A\) :/);
    expect(split(0.06)).toMatch(/^Classée en zone agricole \(A\) et zone naturelle \(N\) :/);
  });

  const WHOLE = rectangle(1.999, 47.999, 2.002, 48.002);
  const NEXT_DOOR = rectangle(2.001, 48, 2.002, 48.001);

  it.each([
    ["AUs", "2AU", "zone à urbaniser plus tard (AUs)", "Zone 2AU, à urbaniser"],
    ["A", "A", "zone agricole (A) : construire", "Zone A, agricole"],
  ])(
    "terrain entier en %s, zone N contre la limite : la zone N ne compte pas",
    (type, label, title, line) => {
      const land = summary(
        {
          zones: [zone(label, type, { geometry: WHOLE }), zone("N", "N", { geometry: NEXT_DOOR })],
        },
        { propertyFamily: "land" },
      );
      expect(land.points).toHaveLength(1);
      expect(land.points[0]!.title).toContain(title);
      expect(JSON.stringify(land)).not.toContain("naturelle");
      expect(land.planning).toContain(line);
    },
  );

  it("zone urbaine voisine contre la limite : une seule zone, et l'écart avec l'annonce est dit", () => {
    const zones = [zone("UB", "U", { geometry: WHOLE }), zone("UC", "U", { geometry: NEXT_DOOR })];
    expect(summary({ zones }, { listingZone: "UC" }).planning).toBe(
      "Zone UB, urbaine : secteur déjà bâti ou équipé. L’annonce cite la zone UC : à vérifier en mairie.",
    );
  });

  it("zone urbaine sans contour, terrain couvert par une zone A : classé en A, pas « en partie »", () => {
    const zones = [zone("UB", "U"), zone("A", "A", { geometry: WHOLE })];
    expect(titles({ zones })).toEqual([
      "Classée en zone agricole (A) : construire y est en principe très limité",
    ]);
  });

  it("part inconnue : non affichée, et dite non vérifiée", () => {
    const [urban, natural] = straddling(null);
    const half = { ...urban!, geometry: rectangle(2, 48, 2.0005, 48.001) };
    const land = summary({ zones: [half, natural!] }, { propertyFamily: "land" });
    expect(land.points).toEqual([]);
    expect(land.unverified).toContain("part en zone agricole ou naturelle non calculée");
  });
});

describe("rien trouvé, ou non vérifié", () => {
  it("toutes les cartes ont répondu", () => {
    expect(summary()).toMatchObject({
      nothingFound: {
        title: "Rien de particulier dans les cartes lues pour cette parcelle.",
        text: "Cela ne prouve pas l’absence de risque. Lisez aussi l’état des risques, s’il figure dans les pièces, et visitez le bien.",
      },
      unverified: "La carte des zones inondables ne couvre pas toutes les communes.",
    });
  });

  it("limite de la carte des inondations : tue quand une zone ou un plan est repéré, ou la carte en panne", () => {
    const reports: ReportCase[] = [
      { findings: [flood()] },
      { constraints: [constraint("servitude", "PM1")] },
      { statuses: { tri: "unavailable" } },
    ];
    for (const report of reports) {
      expect(summary(report).unverified ?? "").not.toContain("ne couvre pas toutes les communes");
    }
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

describe("sources citées", () => {
  const cited = (...args: Parameters<typeof summary>) =>
    summary(...args).sources.map(({ label }) => label);

  it("toutes celles qui ont servi", () => {
    expect(cited()).toEqual(["cadastre (DGFiP, IGN)", "Géoportail de l’urbanisme", "Géorisques"]);
  });

  it("jamais une source en panne, ou lue hors de la parcelle", () => {
    const down = { tri: "unavailable", rga: "unavailable", old: "unavailable" } as const;
    expect(cited({ statuses: down })).not.toContain("Géorisques");
    expect(cited({ point: OUTSIDE })).not.toContain("Géorisques");
    expect(cited({ parcels: [], statuses: { "cadastre.parcels": "unavailable" } })).toEqual([]);
  });

  it("parcelle inconnue ou vente passée : le cadastre seul", () => {
    expect(cited({ parcels: [] })).toEqual(["cadastre (DGFiP, IGN)"]);
    expect(cited({}, { closed: true })).toEqual(["cadastre (DGFiP, IGN)"]);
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

describe("bâtiment", () => {
  const withBuilding = (
    context: Partial<LandSummaryContext> = {},
    readAt = "2027-01-02T00:00:00.000Z",
  ) =>
    buildLandSummary(
      {
        ...landReport(),
        buildings: {
          version: LAND_BUILDINGS_VERSION,
          readAt,
          parcelIds: [parcel().id],
          total: 1,
          items: [
            {
              usage: null,
              footprintM2: 90,
              heightM: 6,
              levels: 2,
              dwellings: 1,
              yearBuilt: 1972,
              yearIsRounded: false,
              walls: [],
              roof: [],
            },
          ],
        },
      },
      landContext(context),
    );

  it("a sa ligne et sa source", () => {
    const built = withBuilding();
    expect(built.building?.text.replaceAll("\u00a0", " ")).toBe(
      "Construit en 1972 selon le fisc · 2 niveaux",
    );
    // Le dossier d'essai est du 30/12/2026, la lecture des bâtiments du 02/01/2027.
    expect(built.sources.at(-1)?.label).toBe(
      "BD TOPO (IGN), d’après les fichiers fonciers de la DGFiP (lue le 02/01/2027)",
    );
  });

  it("lu le même jour que le dossier : une seule date", () => {
    expect(withBuilding({}, landReport().generatedAt).sources.at(-1)?.label).toBe(
      "BD TOPO (IGN), d’après les fichiers fonciers de la DGFiP",
    );
  });

  it("ni ligne ni source sans lecture, ou pour une vente passée", () => {
    for (const built of [
      buildLandSummary(landReport(), landContext()),
      withBuilding({ closed: true }),
    ]) {
      expect(built.building).toBeNull();
      expect(JSON.stringify(built.sources)).not.toContain("BD TOPO");
    }
  });
});

describe("pièce contredite", () => {
  const cited = parcel(0, { match: "document_reference" });
  const citingDocument = { label: "le procès-verbal", page: 3, url: "https://exemple.test/pv.pdf" };

  it("par l'annonce : à confirmer, et rien de ces parcelles n'est montré", () => {
    expect(
      summary({ parcels: [cited, parcel(1)], findings: [flood()] }, { citingDocument }),
    ).toMatchObject({
      level: "doubtful",
      identity: "Parcelle à confirmer",
      proof: {
        text: "Une pièce de la vente désigne la parcelle AB 12, mais l’annonce désigne la parcelle AB 13. Demandez la référence cadastrale à l’avocat poursuivant.",
        documentUrl: citingDocument.url,
      },
      planning: null,
      points: [],
      parcels: [],
    });
  });

  it("par la contenance du cadastre", () => {
    const report = landReport({ parcels: [cited] });
    report.planning.references.documentAreaM2 = 900;
    const { level, proof } = buildLandSummary(report, landContext({ citingDocument }));
    expect(level).toBe("doubtful");
    expect(proof.text.replace(/[\u00a0\u202f]/g, " ")).toBe(
      "Citée dans le procès-verbal, page 3 : AB 12. La pièce indique 900 m², le cadastre 640 m². Demandez la référence cadastrale à l’avocat poursuivant.",
    );
  });
});

it("pièce sans contenance, contredite par le terrain annoncé", () => {
  const parcels = [0, 1].map((index) => parcel(index, { match: "document_reference" }));
  const { level, proof, parcels: drawn } = summary({ parcels }, { landSurfaceM2: 640 });
  expect(level).toBe("doubtful");
  expect(drawn).toEqual([]);
  expect(proof.text).toBe(
    "Citées dans les pièces de la vente : AB 12, AB 13. L’annonce indique 640 m² de terrain, le cadastre 1 280 m². Demandez la référence cadastrale à l’avocat poursuivant.",
  );
});

it("pièce seule, référence absente du cadastre : la référence à vérifier, et aucune parcelle", () => {
  const missed = { section: "AB", number: "0014", source: "document", outcome: "absent" } as const;
  const built = summary({ parcels: [], cited: 1, notFound: [missed] });
  expect(built).toMatchObject({ level: "unknown", parcels: [], building: null, planning: null });
  expect(built.identity).toBe("Parcelle AB 14, non retrouvée au cadastre");
});

it.each([
  ["unavailable", "unverified", "cadastre indisponible pour AB 14"],
  ["several", "notes", "AB 14 désigne plusieurs parcelles de la commune : préfixe à vérifier"],
] as const)(
  "pièce non vérifiable (%s) à côté de l'annonce : la parcelle garde ses informations, avec une réserve",
  (outcome, place, reserve) => {
    const missed = { section: "AB", number: "0014", source: "document", outcome } as const;
    const built = summary({ cited: 2, notFound: [missed], zones: [zone("UA", "U")] });
    expect(built).toMatchObject({
      level: "confirmed",
      identity: "Parcelle AB 12 · 640 m² au cadastre",
      parcels: [{ id: parcel().id }],
    });
    expect(built.planning).toContain("Zone UA");
    expect(built.notes[0]).toBe(
      "1 parcelle retrouvée sur 2 citées. Ce qui suit ne porte que sur cette parcelle.",
    );
    expect(String(built[place])).toContain(reserve);
  },
);

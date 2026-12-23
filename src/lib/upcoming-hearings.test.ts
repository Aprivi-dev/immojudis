import { describe, expect, it } from "vitest";
import {
  HEARINGS_RPC_DAYS,
  HEARINGS_WINDOW_DAYS,
  dedupeHearings,
  filterWindowsByDepartment,
  hearingDepartments,
  hearingsPageDescription,
  isHearingsPageIndexable,
  mapHearingRows,
  windowHearings,
  type PublicHearing,
  type UpcomingHearingRow,
} from "./upcoming-hearings";
import { validHearingDepartment } from "./hearings-department";

/** Mardi 20 octobre 2026, 10 h à Paris (heure d'été). */
const NOW = new Date("2026-10-20T08:00:00Z");

function row(overrides: Partial<UpcomingHearingRow> = {}): UpcomingHearingRow {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    sale_date: "2026-10-22T12:00:00Z",
    date_only: false,
    property_type: "apartment",
    city: "Bobigny",
    department: "93",
    tribunal_code: "bobigny",
    tribunal_name: "TJ Bobigny",
    tribunal_city: "Bobigny",
    starting_price_eur: "40500",
    total_count: 1,
    ...overrides,
  };
}

function hearing(overrides: Partial<UpcomingHearingRow> = {}): PublicHearing {
  return mapHearingRows([row(overrides)])[0];
}

describe("mapHearingRows", () => {
  it("lit la date, le jour et l'heure à Paris", () => {
    const mapped = hearing({ sale_date: "2026-10-22T12:00:00Z" });
    expect(mapped.dayKey).toBe("2026-10-22");
    expect(mapped.time).toBe("14 h 00");
    expect(mapped.startingPriceEur).toBe(40_500);
    expect(mapped.tribunalLabel).toBe("Tribunal judiciaire de Bobigny");
  });

  it("date du jour de Paris une audience tardive en UTC", () => {
    expect(hearing({ sale_date: "2026-10-21T22:30:00Z" }).dayKey).toBe("2026-10-22");
  });

  it("n'invente aucune heure quand elle n'est pas connue", () => {
    const mapped = hearing({ date_only: true, sale_date: "2026-10-21T22:00:00Z" });
    expect(mapped.time).toBeNull();
    expect(mapped.dayKey).toBe("2026-10-22");
  });

  it("nomme le tribunal sans le nom doublé du référentiel", () => {
    expect(hearing({ tribunal_name: "TJ Tribunal judiciaire du Puy-en-Velay" }).tribunalLabel).toBe(
      "Tribunal judiciaire du Puy-en-Velay",
    );
  });

  it("écarte une ligne sans date lisible ou sans tribunal", () => {
    expect(
      mapHearingRows([
        row({ sale_date: null }),
        row({ sale_date: "pas une date" }),
        row({ tribunal_code: null, tribunal_name: null }),
      ]),
    ).toEqual([]);
  });

  it("regroupe par le nom du tribunal quand le code manque", () => {
    expect(hearing({ tribunal_code: null }).tribunalKey).toBe("TJ Bobigny");
    expect(hearing({ tribunal_code: null }).tribunalCode).toBeNull();
  });

  it("ne laisse sortir aucune adresse", () => {
    const mapped = hearing() as Record<string, unknown>;
    const withPrivate = mapHearingRows([
      { ...row(), address: "1 rue Privée", latitude: 48.9 } as UpcomingHearingRow,
    ])[0] as Record<string, unknown>;
    expect(Object.keys(withPrivate).sort()).toEqual(Object.keys(mapped).sort());
    expect(JSON.stringify(withPrivate)).not.toContain("Privée");
  });
});

describe("dedupeHearings", () => {
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

  it("fusionne un vrai doublon : le même groupe d'adresses sources, quels que soient prix et heure", () => {
    const kept = dedupeHearings(
      mapHearingRows([
        row({ id: id(2), sale_date: "2026-10-22T12:00:00Z", source_group: id(1) }),
        row({ id: id(1), sale_date: "2026-10-22T12:00:00Z", source_group: id(1) }),
        row({
          id: id(3),
          sale_date: "2026-10-22T07:00:00Z",
          starting_price_eur: 41_000,
          source_group: id(1),
        }),
      ]),
    );
    // La plus tôt dans la journée est gardée.
    expect(kept.map((item) => item.id)).toEqual([id(3)]);
  });

  it("fusionne une ligne et le groupe qui porte son identifiant", () => {
    const kept = dedupeHearings(
      mapHearingRows([
        row({ id: id(1), source_group: id(1) }),
        row({ id: id(2), source_group: id(1) }),
      ]),
    );
    expect(kept.map((item) => item.id)).toEqual([id(1)]);
  });

  it("fusionne un groupe dont le représentant n'est pas dans la liste", () => {
    const kept = dedupeHearings(
      mapHearingRows([
        row({ id: id(2), source_group: id(1) }),
        row({ id: id(3), source_group: id(1) }),
      ]),
    );
    expect(kept.map((item) => item.id)).toEqual([id(2)]);
  });

  it("fusionne un même identifiant d'annonce rendu deux fois", () => {
    const kept = dedupeHearings(mapHearingRows([row({ id: id(1) }), row({ id: id(1) })]));
    expect(kept.map((item) => item.id)).toEqual([id(1)]);
  });

  it("à égalité d'heure, garde la plus petite identité", () => {
    const kept = dedupeHearings(
      mapHearingRows([
        row({ id: id(2), source_group: id(1) }),
        row({ id: id(1), source_group: id(1) }),
      ]),
    );
    expect(kept.map((item) => item.id)).toEqual([id(1)]);
  });

  it("garde deux lots distincts du même tribunal, du même jour et au même prix", () => {
    const kept = dedupeHearings(
      mapHearingRows([
        row({ id: id(1), source_group: id(1) }),
        row({ id: id(2), source_group: id(2) }),
        row({ id: id(3) }),
        row({ id: id(4) }),
      ]),
    );
    expect(kept.map((item) => item.id)).toEqual([id(1), id(2), id(3), id(4)]);
  });

  it("garde toutes les lignes quand la base ne rend pas encore le groupe", () => {
    const kept = dedupeHearings(
      mapHearingRows([
        row({ id: id(1) }),
        row({ id: id(2) }),
        row({ id: id(3), source_group: null }),
      ]),
    );
    expect(kept).toHaveLength(3);
  });

  it("ignore un source_group qui n'est pas une chaîne non vide", () => {
    const kept = dedupeHearings(
      mapHearingRows([
        row({ id: id(1), source_group: 3 }),
        row({ id: id(2), source_group: "  " }),
        row({ id: id(3), source_group: { id: id(1) } }),
      ]),
    );
    expect(kept).toHaveLength(3);
  });

  it("ne lit ni adresse source ni ancienne clé : une ancienne forme de ligne ne fusionne rien", () => {
    const legacy = {
      ...row({ id: id(1) }),
      source_url: "https://example.test/annonce/1",
      source_urls: ["https://example.test/annonce/1"],
      source_keys: ["a".repeat(64)],
    } as UpcomingHearingRow;
    const mapped = mapHearingRows([legacy, { ...legacy, id: id(2) }]);
    expect(mapped.every((item) => item.sourceGroup === null)).toBe(true);
    expect(dedupeHearings(mapped)).toHaveLength(2);
    expect(JSON.stringify(mapped)).not.toContain("example.test");
    expect(JSON.stringify(mapped)).not.toContain("aaaaaaaa");
  });
});

describe("windowHearings", () => {
  function at(day: string, hour = 12, extra: Partial<UpcomingHearingRow> = {}) {
    return hearing({ sale_date: `${day}T${String(hour).padStart(2, "0")}:00:00Z`, ...extra });
  }

  it("sépare les 7 premiers jours (aujourd'hui compris) du 8e au 30e jour", () => {
    const windows = windowHearings(
      [
        at("2026-10-20"), // aujourd'hui : 1er jour
        at("2026-10-26"), // 7e jour
        at("2026-10-27"), // 8e jour
        at("2026-11-18"), // 30e jour
      ],
      NOW,
    );
    expect(windows.week.map((day) => day.dayKey)).toEqual(["2026-10-20", "2026-10-26"]);
    expect(windows.weekCount).toBe(2);
    expect(windows.later.map((day) => day.dayKey)).toEqual(["2026-10-27", "2026-11-18"]);
    expect(windows.laterCount).toBe(2);
  });

  it("laisse de côté hier et le 31e jour", () => {
    const windows = windowHearings([at("2026-10-19"), at("2026-11-19"), at("2026-12-01")], NOW);
    expect(windows.weekCount + windows.laterCount).toBe(0);
    expect(HEARINGS_WINDOW_DAYS).toBe(30);
    expect(HEARINGS_RPC_DAYS).toBe(29);
  });

  it("compte les jours sur le lieu de l'audience", () => {
    // 20 h le 19 en Martinique, déjà le 20 à Paris : l'audience du 19 est encore celle du jour.
    const martinique = { sale_procedure: { sale_timezone: "America/Martinique" } };
    const windows = windowHearings(
      [at("2026-10-19", 14, martinique), at("2026-10-19", 14, { id: "paris" })],
      new Date("2026-10-20T00:30:00Z"),
    );
    expect(windows.week.map((day) => [day.dayKey, day.count])).toEqual([["2026-10-19", 1]]);
  });

  it("groupe par jour puis par tribunal, dans l'ordre des jours, des noms puis des heures", () => {
    const windows = windowHearings(
      [
        at("2026-10-22", 13, { id: "b", city: "Pantin" }),
        at("2026-10-21", 9, { id: "z", tribunal_code: "paris", tribunal_name: "TJ Paris" }),
        at("2026-10-22", 8, { id: "a", city: "Bobigny", starting_price_eur: 1 }),
        at("2026-10-22", 8, { id: "c", tribunal_code: "creteil", tribunal_name: "TJ Créteil" }),
      ],
      NOW,
    );
    expect(windows.week.map((day) => [day.dayKey, day.count])).toEqual([
      ["2026-10-21", 1],
      ["2026-10-22", 3],
    ]);
    const day22 = windows.week[1];
    expect(day22.tribunals.map((group) => group.label)).toEqual([
      "Tribunal judiciaire de Bobigny",
      "Tribunal judiciaire de Créteil",
    ]);
    expect(day22.tribunals[0].hearings.map((item) => item.id)).toEqual(["a", "b"]);
  });

  it("compte « aujourd'hui » à Paris, pas en UTC", () => {
    // 23 h 30 à Paris le 20 octobre = 21 h 30 UTC : toujours le 20 pour un visiteur en France.
    const lateEvening = new Date("2026-10-20T21:30:00Z");
    const windows = windowHearings([at("2026-10-20", 21)], lateEvening);
    expect(windows.weekCount).toBe(1);
    // Une minute plus tard il est minuit à Paris : le 21.
    const afterMidnight = new Date("2026-10-20T22:30:00Z");
    expect(windowHearings([at("2026-10-20", 21)], afterMidnight).weekCount).toBe(0);
  });
});

describe("page : seuil et description", () => {
  it("n'est indexable qu'à partir de trois audiences", () => {
    expect(isHearingsPageIndexable(2)).toBe(false);
    expect(isHearingsPageIndexable(3)).toBe(true);
  });

  it("décrit les chiffres de la page en 158 caractères au plus", () => {
    expect(hearingsPageDescription(5, 40)).toBe(
      "45 audiences de ventes judiciaires dans les 30 prochains jours (dont 5 dans les 7 prochains), par jour et par tribunal. Dates issues des annonces.",
    );
    expect(hearingsPageDescription(0, 3)).toContain("3 audiences de ventes judiciaires");
    expect(hearingsPageDescription(0, 3)).not.toContain("dont");
    expect(hearingsPageDescription(1, 0)).toContain("1 audience de vente judiciaire");
    expect(hearingsPageDescription(1234, 5678).length).toBeLessThanOrEqual(158);
    expect(hearingsPageDescription(0, 0)).toContain("Aucune audience");
    expect(hearingsPageDescription(0, 0).length).toBeLessThanOrEqual(158);
  });
});

describe("filtre par département", () => {
  let counter = 0;
  const at = (overrides: Partial<UpcomingHearingRow>) =>
    row({ id: `00000000-0000-4000-8000-${String(++counter).padStart(12, "0")}`, ...overrides });
  const windows = () =>
    windowHearings(
      mapHearingRows([
        at({ department: "93", city: "Pantin" }),
        at({ department: "93", city: "Bobigny", sale_date: "2026-10-22T08:00:00Z" }),
        at({
          department: "2A",
          city: "Ajaccio",
          tribunal_code: "ajaccio",
          tribunal_name: "TJ Ajaccio",
        }),
        at({
          department: "33",
          city: "Bordeaux",
          sale_date: "2026-11-05T12:00:00Z",
          tribunal_code: "bordeaux",
          tribunal_name: "TJ Bordeaux",
        }),
        at({ department: null, city: "Sans département" }),
      ]),
      NOW,
    );

  it("liste les départements qui ont une audience, par ordre de code, avec leur nombre", () => {
    expect(hearingDepartments(windows())).toEqual([
      { code: "2A", count: 1 },
      { code: "33", count: 1 },
      { code: "93", count: 2 },
    ]);
  });

  it("réduit les fenêtres aux audiences du département, sans jour ni tribunal vide", () => {
    const filtered = filterWindowsByDepartment(windows(), "93");
    expect(filtered.weekCount).toBe(2);
    expect(filtered.laterCount).toBe(0);
    expect(filtered.later).toEqual([]);
    const cities = filtered.week.flatMap((day) =>
      day.tribunals.flatMap((group) => group.hearings.map((hearing) => hearing.city)),
    );
    expect(cities.sort()).toEqual(["Bobigny", "Pantin"]);
    for (const day of filtered.week) {
      expect(day.count).toBeGreaterThan(0);
      for (const group of day.tribunals) expect(group.hearings.length).toBeGreaterThan(0);
    }
    const later = filterWindowsByDepartment(windows(), "33");
    expect([later.weekCount, later.laterCount]).toEqual([0, 1]);
  });

  it("rend les fenêtres telles quelles sans département, et vides pour un département sans audience", () => {
    const all = windows();
    expect(filterWindowsByDepartment(all, null)).toBe(all);
    expect(filterWindowsByDepartment(all, "64")).toEqual({
      week: [],
      weekCount: 0,
      later: [],
      laterCount: 0,
    });
  });

  it("ne retient du paramètre d'adresse qu'un département de la liste", () => {
    const options = hearingDepartments(windows());
    expect(validHearingDepartment("93", options)).toBe("93");
    expect(validHearingDepartment(" 2a ", options)).toBe("2A");
    for (const value of ["99", "abc", "", null, undefined, "93;drop", "<script>"]) {
      expect(validHearingDepartment(value, options)).toBeNull();
    }
  });
});

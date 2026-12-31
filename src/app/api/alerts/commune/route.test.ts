import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSupabase, type FakeSupabase } from "@/test/fake-supabase";
import { AuthRequiredError } from "@/lib/api-errors";

const mocks = vi.hoisted(() => ({
  db: null as unknown as FakeSupabase,
  rateLimit: vi.fn(),
  unavailable: false,
}));

vi.mock("@/integrations/supabase/auth-middleware", () => ({
  bearerTokenFromRequest: (request: Request) => {
    if (!request.headers.get("authorization")) throw new AuthRequiredError("No header");
    return "token";
  },
  requireSupabaseAuthContext: async () => ({ userId: "user-1" }),
}));
vi.mock("@/lib/rate-limit", () => ({ enforceUserRateLimit: mocks.rateLimit }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => {
      if (!mocks.unavailable) return mocks.db.client.from(table);
      const failing = {
        select: () => failing,
        eq: () => failing,
        limit: async () => ({ data: null, error: { code: "57014", message: "timeout" } }),
      };
      return failing;
    },
  },
}));

import { POST } from "./route";

const commune = (
  name: string,
  name_normalized: string,
  department_code: string,
  codes: string[],
) => ({
  name,
  name_normalized,
  department_code,
  postal_codes: codes,
});

beforeEach(() => {
  mocks.unavailable = false;
  mocks.rateLimit.mockReset().mockResolvedValue(1);
  mocks.db = createFakeSupabase({
    reference_communes: [
      commune("Paris", "paris", "75", ["75001", "75008", "75011", "75012", "75116"]),
      commune("Lyon", "lyon", "69", ["69001", "69003"]),
      commune("Marseille", "marseille", "13", ["13001", "13008", "13013", "13014"]),
      commune("Bordeaux", "bordeaux", "33", ["33000", "33100", "33800"]),
      commune("Saint-Étienne", "saint etienne", "42", ["42000", "42100"]),
      commune("Saint-Denis", "saint denis", "93", ["93200", "93210"]),
      commune("Saint-Denis", "saint denis", "974", ["97400", "97490"]),
      commune("Ajaccio", "ajaccio", "2A", ["20000", "20090"]),
    ],
  });
});

function call(params: { city: string; department?: string; postalCode?: string }, token = true) {
  return POST(
    new Request("https://immojudis.test/api/alerts/commune", {
      method: "POST",
      headers: token ? { authorization: "Bearer token" } : undefined,
      body: JSON.stringify(params),
    }),
  );
}

describe("POST /api/alerts/commune", () => {
  it.each([
    [{ city: "Lyon" }, { city: "Lyon", department: null }],
    [{ city: "Paris (12)" }, { city: "Paris 12e", department: null }],
    [{ city: "Paris (12e)" }, { city: "Paris 12e", department: null }],
    [{ city: "Lyon (3e)" }, { city: "Lyon 3e", department: null }],
    [{ city: "Paris (75)" }, { city: "Paris", department: null }],
    [{ city: "75000 Paris (12)" }, { city: "Paris 12e", department: null }],
    [{ city: "Paris cedex (12)" }, { city: "Paris 12e", department: null }],
    [{ city: "75000 Paris (75012)" }, { city: "Paris 12e", department: null }],
    [{ city: "Paris cedex-12" }, { city: "Paris 12e", department: null }],
    [{ city: "Paris Cedex, 12" }, { city: "Paris 12e", department: null }],
    [{ city: "Paris (12) cedex" }, { city: "Paris 12e", department: null }],
    [{ city: "Lyon 69 3e" }, { city: "Lyon 3e", department: null }],
    [{ city: "Paris 75 12e" }, { city: "Paris 12e", department: null }],
    [{ city: "Paris (75) 12e" }, { city: "Paris 12e", department: null }],
    [{ city: "Marseille (13)" }, { city: "Marseille", department: null }],
    [{ city: "Marseille 8e 13" }, { city: "Marseille 8e", department: null }],
    [{ city: "75000 Paris (75)" }, { city: "Paris", department: null }],
    [{ city: "Lyon cedex (69)" }, { city: "Lyon", department: null }],
    [{ city: "Paris 12e (75)" }, { city: "Paris 12e", department: null }],
    [{ city: "Lyon 3e 69" }, { city: "Lyon 3e", department: null }],
    [{ city: "Lyon 3e Cedex 20" }, { city: "Lyon 3e", department: null }],
    [{ city: "st etienne" }, { city: "Saint-Étienne", department: null }],
    [{ city: "33000 Bordeaux" }, { city: "Bordeaux", department: null }],
    [{ city: "Bordeaux 33800" }, { city: "Bordeaux", department: null }],
    [{ city: "69003 Lyon" }, { city: "Lyon 3e", department: null }],
    [{ city: "75001 Paris" }, { city: "Paris 1er", department: null }],
    [{ city: "75116 Paris" }, { city: "Paris 16e", department: null }],
    [{ city: "75000 Paris" }, { city: "Paris", department: null }],
    [{ city: "Paris Cedex 12" }, { city: "Paris 12e", department: null }],
    [{ city: "Lyon (69)" }, { city: "Lyon", department: null }],
    [{ city: "Lyon (Rhône)" }, { city: "Lyon", department: null }],
    [{ city: "Lyon 3e (Part-Dieu)" }, { city: "Lyon 3e", department: null }],
    [{ city: "Ajaccio (20)" }, { city: "Ajaccio", department: null }],
    // Deux communes de ce nom : le département choisi départage, sinon l'alerte suit les deux.
    [{ city: "Saint-Denis" }, { city: "Saint-Denis", department: null }],
    [{ city: "Saint-Denis (974)" }, { city: "Saint-Denis", department: "974" }],
    [{ city: "Saint-Denis La Réunion" }, { city: "Saint-Denis", department: "974" }],
    [{ city: "93200 St Denis" }, { city: "Saint-Denis", department: "93" }],
    [
      { city: "Saint-Denis", department: "93" },
      { city: "Saint-Denis", department: "93" },
    ],
  ])("lit la commune de %o", async (params, expected) => {
    const response = await call(params);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject(expected);
  });

  it.each([
    { city: "Lyon, Villeurbanne" },
    { city: "maison Lyon" },
    { city: "Pays Basque" },
    { city: "Bord" },
    // « (12) » se lit ici comme le département de l'Aveyron.
    { city: "Paris 11e (12)" },
    // Un code de tri du courrier, que la liste officielle ne porte pas.
    { city: "75380 Paris Cedex (08)" },
    { city: "33000 Lyon" },
    { city: "Lyon (Isère)" },
    { city: "Lyon", department: "33" },
    { city: "Lyon", postalCode: "33000" },
  ])("refuse %o, avec un message clair", async (params) => {
    const response = await call(params);
    expect(response.status).toBe(404);
    // Sans le texte tapé, qui finirait dans les journaux.
    expect(await response.json()).toMatchObject({
      code: "NOT_FOUND",
      error:
        "nous ne reconnaissons pas cette commune. Indiquez une seule ville, un code postal ou un département, par exemple « Lyon », « 69003 » ou « Rhône ». Aucune alerte n’a été créée.",
    });
  });

  it.each([
    ["Paris 11e et 12e", "Paris", "Paris 11e"],
    ["Paris (11e, 12e)", "Paris", "Paris 11e"],
    ["Paris 11e 12e", "Paris", "Paris 11e"],
    ["Paris (XIe, 12e)", "Paris", "Paris 11e"],
    ["75012 Paris 11e", "Paris", "Paris 12e"],
    ["75011 75012 Paris", "Paris", "Paris 11e"],
    ["Paris (75011, 75012)", "Paris", "Paris 11e"],
    ["75011 Paris 75012", "Paris", "Paris 11e"],
    ["Lyon 3e, 5e (69)", "Lyon", "Lyon 3e"],
    ["Lyon 69001/69003", "Lyon", "Lyon 1er"],
    ["Marseille 13, 14e", "Marseille", "Marseille 13e"],
    ["Marseille (13, 14e)", "Marseille", "Marseille 13e"],
  ])("refuse plusieurs arrondissements (« %s ») et dit quoi faire", async (city, name, example) => {
    const response = await call({ city });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      code: "NOT_FOUND",
      error: `une alerte suit un seul arrondissement ou toute la ville. Créez une alerte par arrondissement, par exemple « ${example} », ou indiquez « ${name} ». Aucune alerte n’a été créée.`,
    });
  });

  it.each([
    ["Paris 23e", "Paris", "23e", "Paris 1er"],
    ["Paris 11e et 23e", "Paris", "23e", "Paris 11e"],
    ["Lyon 12", "Lyon", "12e", "Lyon 1er"],
    ["Lyon 69", "Lyon", "69e", "Lyon 1er"],
    ["Lyon (33)", "Lyon", "33e", "Lyon 1er"],
    ["69000 Lyon (33)", "Lyon", "33e", "Lyon 1er"],
    ["Lyon cedex (33)", "Lyon", "33e", "Lyon 1er"],
  ])("dit que « %s » n'existe pas", async (city, name, missing, example) => {
    const response = await call({ city });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      code: "NOT_FOUND",
      error: `${name} n’a pas de ${missing} arrondissement. Indiquez un arrondissement qui existe, par exemple « ${example} », ou « ${name} ». Aucune alerte n’a été créée.`,
    });
  });

  it("dit quand l'alerte suit plusieurs communes du même nom, et comment en choisir une", async () => {
    expect((await (await call({ city: "Saint-Denis" })).json()).note).toBe(
      "Plusieurs communes s’appellent Saint-Denis : l’alerte les suit toutes (départements 93 et 974). Pour n’en suivre qu’une, supprimez cette alerte et recréez-la avec le département, par exemple « Saint-Denis (93) ».",
    );
    for (const city of ["Lyon", "Saint-Denis (93)"]) {
      expect((await (await call({ city })).json()).note).toBeNull();
    }
  });

  it("dit quand le département écrit et celui du filtre se contredisent", async () => {
    const response = await call({ city: "Saint-Denis (93)", department: "974" });
    expect(response.status).toBe(404);
    expect((await response.json()).error).toContain("Gardez l’un des deux");
    expect((await call({ city: "Saint-Denis (93)", department: "93" })).status).toBe(200);
  });

  it("dit la vérification indisponible quand la liste ne se lit pas, sans refuser la ville", async () => {
    mocks.unavailable = true;
    const response = await call({ city: "Lyon" });
    expect(response.status).toBe(503);
    expect((await response.json()).code).not.toBe("NOT_FOUND");
  });

  it("demande un compte et compte les appels", async () => {
    expect((await call({ city: "Lyon" }, false)).status).toBe(401);
    expect(mocks.rateLimit).not.toHaveBeenCalled();
    await call({ city: "Lyon" });
    expect(mocks.rateLimit).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", bucketKey: "alerts.commune" }),
    );
  });
});

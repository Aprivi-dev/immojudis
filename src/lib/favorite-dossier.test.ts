import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { ForbiddenError, PublicApiError } from "@/lib/api-errors";
import { PLAN_FEATURES, featureIncluded } from "@/lib/plans";
import {
  FAVORITE_DOSSIER_STATUSES,
  emptyFavoriteDossier,
  favoriteDossierHasContent,
  favoriteDossierStatusLabel,
  filledFavoriteDossierFields,
  formatBidCeilingInput,
  type FavoriteDossierStatus,
  MIN_BID_CEILING_EUR,
  savedBidCeiling,
  formatSurfaceInput,
  normalizeFavoriteDossierStatus,
  normalizePreparationSteps,
  parseBidCeilingInput,
  PREPARATION_STEP_KEYS,
  parseSurfaceInput,
  toFavoriteDossier,
} from "@/lib/favorite-dossier-shared";
import { favoriteDossierInputSchema } from "@/lib/favorite-dossier-input";
import { SALE_WORKSPACE_STATUSES } from "@/lib/sale-workspace-shared";
import { lastConstraintDefinition } from "@/test/migrations";

const mocks = vi.hoisted(() => ({
  assertFavorites: vi.fn(),
  hasUnlockedSale: vi.fn(),
  maybeSingle: vi.fn(),
  update: vi.fn(),
  eq: vi.fn(),
  select: vi.fn(),
  from: vi.fn(),
}));

vi.mock("@/lib/favorites", () => ({ assertSaleFavoritesAvailable: mocks.assertFavorites }));
// La vraie porte des droits (`doorFor`) : seuls le déblocage lu en base et les clients sont simulés.
vi.mock("@/lib/sale-unlocks.server", () => ({ hasUnlockedSale: mocks.hasUnlockedSale }));
vi.mock("@/lib/launch-offer.server", () => ({ readSignupTrial: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));

import {
  getFavoriteDossier,
  getFavoriteEnteredSurface,
  saveFavoriteDossier,
} from "@/lib/favorite-dossier";

const SALE_ID = "7d335032-e935-4550-9347-ed22b0f63449";
const USER_ID = "user-1";

function auth(): SupabaseAuthContext {
  const query: Record<string, unknown> = {};
  query.select = (...args: unknown[]) => {
    mocks.select(...args);
    return query;
  };
  query.update = (...args: unknown[]) => {
    mocks.update(...args);
    return query;
  };
  query.eq = (...args: unknown[]) => {
    mocks.eq(...args);
    return query;
  };
  query.maybeSingle = mocks.maybeSingle;
  mocks.from.mockReturnValue(query);
  return { supabase: { from: mocks.from }, userId: USER_ID } as unknown as SupabaseAuthContext;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.assertFavorites.mockResolvedValue({ plan: "decouverte" });
});

describe("statuts de « Mon dossier »", () => {
  it("reprend exactement les statuts de l'espace de travail, avec leurs libellés", () => {
    expect(FAVORITE_DOSSIER_STATUSES).toEqual(SALE_WORKSPACE_STATUSES);
    expect(favoriteDossierStatusLabel("bidding")).toBe("Je prépare mon enchère");
  });

  it("traite une valeur inconnue comme absente", () => {
    expect(normalizeFavoriteDossierStatus("reviewing")).toBe("reviewing");
    expect(normalizeFavoriteDossierStatus("inconnu")).toBeNull();
    expect(normalizeFavoriteDossierStatus(null)).toBeNull();
    expect(normalizeFavoriteDossierStatus(12)).toBeNull();
  });
});

describe("favoriteDossierInputSchema", () => {
  it("accepte un statut, un plafond, ou les deux, et arrondit le plafond à l'euro", () => {
    expect(favoriteDossierInputSchema.parse({ saleId: SALE_ID, personalStatus: "won" })).toEqual({
      saleId: SALE_ID,
      personalStatus: "won",
    });
    expect(favoriteDossierInputSchema.parse({ saleId: SALE_ID, bidCeilingEur: 184_999.6 })).toEqual(
      { saleId: SALE_ID, bidCeilingEur: 185_000 },
    );
    expect(
      favoriteDossierInputSchema.parse({
        saleId: SALE_ID,
        personalStatus: null,
        bidCeilingEur: null,
      }),
    ).toEqual({ saleId: SALE_ID, personalStatus: null, bidCeilingEur: null });
  });

  it("refuse une demande vide, un statut inconnu, un plafond négatif ou démesuré", () => {
    expect(() => favoriteDossierInputSchema.parse({ saleId: SALE_ID })).toThrow();
    expect(() =>
      favoriteDossierInputSchema.parse({ saleId: SALE_ID, personalStatus: "bogus" }),
    ).toThrow();
    expect(() =>
      favoriteDossierInputSchema.parse({ saleId: SALE_ID, bidCeilingEur: -1 }),
    ).toThrow();
    expect(() =>
      favoriteDossierInputSchema.parse({ saleId: SALE_ID, bidCeilingEur: 10_000_000_001 }),
    ).toThrow();
    // Un plafond de 0 € n'est pas une enchère : on l'efface avec `null`.
    expect(() => favoriteDossierInputSchema.parse({ saleId: SALE_ID, bidCeilingEur: 0 })).toThrow(
      /supérieure à 0/,
    );
    expect(() =>
      favoriteDossierInputSchema.parse({ saleId: SALE_ID, bidCeilingEur: 0.4 }),
    ).toThrow();
    expect(() =>
      favoriteDossierInputSchema.parse({ saleId: SALE_ID, bidCeilingEur: Number.NaN }),
    ).toThrow();
    expect(() =>
      favoriteDossierInputSchema.parse({ saleId: "x", personalStatus: "won" }),
    ).toThrow();
  });

  it("refuse un champ inconnu au lieu de l'ignorer", () => {
    expect(
      favoriteDossierInputSchema.safeParse({ saleId: SALE_ID, personalStatus: "won", note: "x" })
        .success,
    ).toBe(false);
    expect(
      favoriteDossierInputSchema.safeParse({ saleId: SALE_ID, visit_checks: { humidite: "vu" } })
        .success,
    ).toBe(false);
  });
});

describe("parseBidCeilingInput", () => {
  it("lit les saisies françaises : espaces (insécables compris), « € », virgule", () => {
    expect(parseBidCeilingInput("185000")).toEqual({ ok: true, value: 185_000 });
    expect(parseBidCeilingInput("185 000")).toEqual({ ok: true, value: 185_000 });
    expect(parseBidCeilingInput("185\u202f000 €")).toEqual({ ok: true, value: 185_000 });
    expect(parseBidCeilingInput("185\u00a0000,6")).toEqual({ ok: true, value: 185_001 });
    expect(parseBidCeilingInput("340.000")).toEqual({ ok: true, value: 340_000 });
    expect(parseBidCeilingInput("150k")).toEqual({ ok: true, value: 150_000 });
    expect(parseBidCeilingInput("1.234,56")).toEqual({ ok: true, value: 1_235 });
    expect(formatBidCeilingInput(185_000)).toMatch(/^185\s000$/);
  });

  it("refuse 0 €, le vide, le négatif et le texte", () => {
    expect(parseBidCeilingInput("0")).toMatchObject({ ok: false });
    expect(parseBidCeilingInput("0,4")).toMatchObject({ ok: false });
    expect(parseBidCeilingInput("  ")).toMatchObject({ ok: false });
    expect(parseBidCeilingInput("abc")).toMatchObject({ ok: false });
    expect(parseBidCeilingInput("-5")).toMatchObject({ ok: false });
  });

  it("refuse un montant au-delà de la borne du serveur", () => {
    expect(parseBidCeilingInput("10000000001")).toMatchObject({ ok: false });
    expect(parseBidCeilingInput("10000000000")).toEqual({ ok: true, value: 10_000_000_000 });
  });
});

describe("surface lue dans les pièces", () => {
  it("accepte une surface de plus de 0 m² et d'au plus 10 000 m², au centième", () => {
    expect(favoriteDossierInputSchema.parse({ saleId: SALE_ID, userSurfaceM2: 54.567 })).toEqual({
      saleId: SALE_ID,
      userSurfaceM2: 54.57,
    });
    expect(favoriteDossierInputSchema.parse({ saleId: SALE_ID, userSurfaceM2: 10_000 })).toEqual({
      saleId: SALE_ID,
      userSurfaceM2: 10_000,
    });
    expect(favoriteDossierInputSchema.parse({ saleId: SALE_ID, userSurfaceM2: null })).toEqual({
      saleId: SALE_ID,
      userSurfaceM2: null,
    });
  });

  it("refuse 0, une surface négative, au-delà de 10 000 m² ou qui n'est pas un nombre", () => {
    for (const userSurfaceM2 of [0, -1, 10_000.5, Number.POSITIVE_INFINITY, "54"]) {
      expect(favoriteDossierInputSchema.safeParse({ saleId: SALE_ID, userSurfaceM2 }).success).toBe(
        false,
      );
    }
  });

  it("lit la saisie française et refuse ce que la base refuserait", () => {
    expect(parseSurfaceInput("54")).toEqual({ ok: true, value: 54 });
    expect(parseSurfaceInput(" 54,5 m² ")).toEqual({ ok: true, value: 54.5 });
    expect(parseSurfaceInput("1 200 m2")).toEqual({ ok: true, value: 1200 });
    expect(parseSurfaceInput("0")).toMatchObject({ ok: false });
    expect(parseSurfaceInput("")).toMatchObject({ ok: false });
    expect(parseSurfaceInput("-5")).toMatchObject({ ok: false });
    expect(parseSurfaceInput("environ 50")).toMatchObject({ ok: false });
    expect(parseSurfaceInput("10001")).toEqual({
      ok: false,
      message: "La surface ne peut pas dépasser 10 000 m².",
    });
    expect(formatSurfaceInput(54.5)).toBe("54,5");
  });

  it("lit la colonne numérique et ignore une valeur hors bornes", () => {
    const row = {
      sale_id: SALE_ID,
      personal_status: null,
      personal_status_updated_at: null,
      bid_ceiling_eur: null,
      bid_ceiling_saved_at: null,
      user_surface_m2: null,
      preparation_steps: {},
      visit_checks: {},
    };
    expect(toFavoriteDossier({ ...row, user_surface_m2: "72.25" }).userSurfaceM2).toBe(72.25);
    expect(toFavoriteDossier({ ...row, user_surface_m2: 0 }).userSurfaceM2).toBeNull();
    expect(toFavoriteDossier(row).userSurfaceM2).toBeNull();
  });
});

describe("étapes cochées de « Préparer mon audience »", () => {
  const ALL_STEPS = { visite: true, pieces: false, avocat: true, garantie: false };

  it("accepte les quatre étapes à cocher, en booléens", () => {
    expect(
      favoriteDossierInputSchema.parse({ saleId: SALE_ID, preparationSteps: ALL_STEPS }),
    ).toEqual({ saleId: SALE_ID, preparationSteps: ALL_STEPS });
  });

  it("refuse un objet partiel : il remplace la colonne et effacerait les autres étapes", () => {
    for (const preparationSteps of [{ pieces: true }, {}, { ...ALL_STEPS, garantie: undefined }]) {
      expect(
        favoriteDossierInputSchema.safeParse({ saleId: SALE_ID, preparationSteps }).success,
        JSON.stringify(preparationSteps),
      ).toBe(false);
    }
  });

  it("refuse une clé inconnue et une valeur qui n'est pas un booléen", () => {
    for (const preparationSteps of [
      { ...ALL_STEPS, plafond: true },
      { ...ALL_STEPS, autre: false },
      { ...ALL_STEPS, visite: "true" },
      { ...ALL_STEPS, garantie: 0 },
      { ...ALL_STEPS, avocat: null },
      [],
      null,
    ]) {
      expect(
        favoriteDossierInputSchema.safeParse({ saleId: SALE_ID, preparationSteps }).success,
        JSON.stringify(preparationSteps),
      ).toBe(false);
    }
  });

  it("lit l'objet enregistré : une étape absente ou d'une valeur inattendue n'est pas faite", () => {
    expect(normalizePreparationSteps({ visite: true, pieces: "oui", autre: true })).toEqual({
      visite: true,
      pieces: false,
      avocat: false,
      garantie: false,
    });
    expect(normalizePreparationSteps(null)).toEqual({
      visite: false,
      pieces: false,
      avocat: false,
      garantie: false,
    });
  });

  it("garde la même liste d'étapes que la contrainte de la base", () => {
    const sql = lastConstraintDefinition("user_favorites_preparation_steps_check") ?? "";
    const keys = /preparation_steps - array\[([^\]]*)\]/.exec(sql)?.[1];
    expect(keys?.split(",").map((key) => key.trim().replace(/^'|'$/g, ""))).toEqual([
      ...PREPARATION_STEP_KEYS,
    ]);
  });
});

describe("réponses de « Ma liste pour la visite »", () => {
  it("accepte des réponses partielles, et l'objet vide qui les efface", () => {
    const visitChecks = { surfaces: "vu", parties_communes: "pas_pu_voir" };
    expect(favoriteDossierInputSchema.parse({ saleId: SALE_ID, visitChecks })).toEqual({
      saleId: SALE_ID,
      visitChecks,
    });
    expect(favoriteDossierInputSchema.parse({ saleId: SALE_ID, visitChecks: {} })).toEqual({
      saleId: SALE_ID,
      visitChecks: {},
    });
  });

  it("refuse une clé inconnue (l'occupation n'en a pas), une autre valeur et un texte libre", () => {
    for (const visitChecks of [
      { occupation: "vu" },
      { note: "vu" },
      { humidite: "oui" },
      { humidite: true },
      { humidite: null },
      { humidite: ["vu"] },
      "vu",
      [],
      null,
    ]) {
      expect(
        favoriteDossierInputSchema.safeParse({ saleId: SALE_ID, visitChecks }).success,
        JSON.stringify(visitChecks),
      ).toBe(false);
    }
  });
});

describe("contenu de « Mon dossier » (ce que le retrait d'un favori efface)", () => {
  const NO_STEPS = { visite: false, pieces: false, avocat: false, garantie: false };
  const EMPTY = {
    personalStatus: null,
    bidCeilingEur: null,
    userSurfaceM2: null,
    preparationSteps: NO_STEPS,
    visitChecks: {},
  };

  it("compte une surface saisie seule", () => {
    expect(favoriteDossierHasContent({ ...EMPTY, userSurfaceM2: 54.5 })).toBe(true);
    expect(filledFavoriteDossierFields({ ...EMPTY, userSurfaceM2: 54.5 })).toEqual({
      userSurfaceM2: 54.5,
    });
  });

  it("compte des étapes cochées seules, et les rend toutes les quatre", () => {
    const steps = { ...NO_STEPS, avocat: true };
    expect(favoriteDossierHasContent({ ...EMPTY, preparationSteps: steps })).toBe(true);
    expect(filledFavoriteDossierFields({ ...EMPTY, preparationSteps: steps })).toEqual({
      preparationSteps: steps,
    });
  });

  it("compte des réponses à la liste de visite seules, et les rend toutes", () => {
    const visitChecks = { humidite: "vu", sols_murs: "pas_pu_voir" } as const;
    expect(favoriteDossierHasContent({ ...EMPTY, visitChecks })).toBe(true);
    expect(filledFavoriteDossierFields({ ...EMPTY, visitChecks })).toEqual({ visitChecks });
    expect(favoriteDossierHasContent({ ...EMPTY, visitChecks: null })).toBe(false);
  });

  it("tient pour vide un dossier sans rien, ou dont les valeurs ne comptent pas", () => {
    expect(favoriteDossierHasContent(EMPTY)).toBe(false);
    expect(favoriteDossierHasContent(null)).toBe(false);
    expect(favoriteDossierHasContent(undefined)).toBe(false);
    // Ancienne réponse sans surface ni étapes, plafond de 0 €, surface hors bornes, aucune case.
    expect(favoriteDossierHasContent({ personalStatus: null, bidCeilingEur: 0 })).toBe(false);
    expect(favoriteDossierHasContent({ ...EMPTY, userSurfaceM2: 0 })).toBe(false);
    expect(favoriteDossierHasContent({ ...EMPTY, userSurfaceM2: 10_001 })).toBe(false);
    expect(favoriteDossierHasContent({ ...EMPTY, preparationSteps: null })).toBe(false);
    expect(filledFavoriteDossierFields(EMPTY)).toEqual({});
  });

  it("compte un statut connu seul, et tient un statut inconnu pour absent", () => {
    expect(filledFavoriteDossierFields({ ...EMPTY, personalStatus: "won" })).toEqual({
      personalStatus: "won",
    });
    const unknown = { ...EMPTY, personalStatus: "inconnu" as FavoriteDossierStatus };
    expect(favoriteDossierHasContent(unknown)).toBe(false);
    expect(filledFavoriteDossierFields(unknown)).toEqual({});
  });

  it("prend la borne du schéma pour le plafond : sous 1 €, ni compté ni rétabli", () => {
    expect(MIN_BID_CEILING_EUR).toBe(1);
    expect(savedBidCeiling({ bidCeilingEur: 0.5 })).toBeNull();
    expect(savedBidCeiling({ bidCeilingEur: 1 })).toBe(1);
    expect(favoriteDossierHasContent({ ...EMPTY, bidCeilingEur: 0.5 })).toBe(false);
    expect(filledFavoriteDossierFields({ ...EMPTY, bidCeilingEur: 1 })).toEqual({
      bidCeilingEur: 1,
    });
    expect(
      favoriteDossierInputSchema.safeParse({ saleId: SALE_ID, bidCeilingEur: 0.5 }).success,
    ).toBe(false);
  });

  it("rend des champs que le schéma de la route accepte tels quels", () => {
    const steps = { ...NO_STEPS, pieces: true };
    for (const dossier of [
      { ...EMPTY, userSurfaceM2: 54.5 },
      { ...EMPTY, preparationSteps: steps },
      { ...EMPTY, personalStatus: "reviewing" as const },
      { ...EMPTY, visitChecks: { surfaces: "vu" as const } },
      {
        personalStatus: "bidding" as const,
        bidCeilingEur: 185_000,
        userSurfaceM2: 54.5,
        preparationSteps: steps,
        visitChecks: { fissures: "pas_pu_voir" as const },
      },
    ]) {
      const fields = filledFavoriteDossierFields(dossier);
      expect(favoriteDossierInputSchema.parse({ saleId: SALE_ID, ...fields })).toEqual({
        saleId: SALE_ID,
        ...fields,
      });
    }
  });

  it("rend les cinq champs remplis d'un dossier complet", () => {
    const steps = { ...NO_STEPS, visite: true, garantie: true };
    const visitChecks = { surfaces: "vu", bruit_acces: "pas_pu_voir" } as const;
    expect(
      filledFavoriteDossierFields({
        personalStatus: "bidding",
        bidCeilingEur: 185_000,
        userSurfaceM2: 54.5,
        preparationSteps: steps,
        visitChecks,
      }),
    ).toEqual({
      personalStatus: "bidding",
      bidCeilingEur: 185_000,
      userSurfaceM2: 54.5,
      preparationSteps: steps,
      visitChecks,
    });
  });
});

describe("toFavoriteDossier", () => {
  // Adapté au retrait de la branche « colonne absente » (preparation_steps toujours lue) : un objet
  // vide, la valeur par défaut de la colonne, rend quatre étapes non faites au lieu de `null`.
  it("rend les étapes cochées, et quatre étapes non faites pour l'objet vide par défaut", () => {
    const row = {
      sale_id: SALE_ID,
      personal_status: null,
      personal_status_updated_at: null,
      bid_ceiling_eur: null,
      bid_ceiling_saved_at: null,
      user_surface_m2: null,
      visit_checks: {},
    };
    expect(
      toFavoriteDossier({ ...row, preparation_steps: { avocat: true } }).preparationSteps,
    ).toEqual({ visite: false, pieces: false, avocat: true, garantie: false });
    expect(toFavoriteDossier({ ...row, preparation_steps: {} }).preparationSteps).toEqual({
      visite: false,
      pieces: false,
      avocat: false,
      garantie: false,
    });
  });

  it("rend les valeurs absentes comme absentes", () => {
    expect(
      toFavoriteDossier({
        sale_id: SALE_ID,
        personal_status: null,
        personal_status_updated_at: null,
        bid_ceiling_eur: null,
        bid_ceiling_saved_at: null,
        user_surface_m2: null,
        preparation_steps: {},
        visit_checks: {},
      }),
    ).toEqual({
      ...emptyFavoriteDossier(SALE_ID),
      followed: true,
      preparationSteps: { visite: false, pieces: false, avocat: false, garantie: false },
      visitChecks: {},
    });
  });

  it("rend les réponses enregistrées de la liste de visite, sans clé ni valeur inattendue", () => {
    expect(
      toFavoriteDossier({
        sale_id: SALE_ID,
        personal_status: null,
        personal_status_updated_at: null,
        bid_ceiling_eur: null,
        bid_ceiling_saved_at: null,
        user_surface_m2: null,
        preparation_steps: {},
        visit_checks: { humidite: "pas_pu_voir", occupation: "vu", surfaces: "peut-être" },
      }).visitChecks,
    ).toEqual({ humidite: "pas_pu_voir" });
    expect(emptyFavoriteDossier(SALE_ID).visitChecks).toBeNull();
  });
});

describe("getFavoriteDossier", () => {
  it("lit la ligne du compte sur la vente, pour tout compte qui a les favoris", async () => {
    mocks.maybeSingle.mockResolvedValue({
      data: {
        sale_id: SALE_ID,
        personal_status: "reviewing",
        personal_status_updated_at: "2026-10-19T10:00:00.000Z",
        bid_ceiling_eur: 185_000,
        bid_ceiling_saved_at: "2026-10-19T10:00:00.000Z",
      },
      error: null,
    });

    const response = await getFavoriteDossier({ auth: auth(), saleId: SALE_ID });

    expect(mocks.assertFavorites).toHaveBeenCalled();
    expect(mocks.eq).toHaveBeenCalledWith("user_id", USER_ID);
    expect(mocks.eq).toHaveBeenCalledWith("sale_id", SALE_ID);
    expect(response.dossier).toMatchObject({
      followed: true,
      personalStatus: "reviewing",
      bidCeilingEur: 185_000,
    });
  });

  it("rend un dossier vide, non suivi, quand la vente n'est pas dans les favoris", async () => {
    mocks.maybeSingle.mockResolvedValue({ data: null, error: null });
    const response = await getFavoriteDossier({ auth: auth(), saleId: SALE_ID });
    expect(response.dossier).toEqual(emptyFavoriteDossier(SALE_ID));
  });
});

describe("saveFavoriteDossier", () => {
  it("n'écrit que les champs demandés, sur la ligne du compte", async () => {
    mocks.maybeSingle.mockResolvedValue({
      data: {
        sale_id: SALE_ID,
        personal_status: null,
        personal_status_updated_at: null,
        bid_ceiling_eur: 185_000,
        bid_ceiling_saved_at: "2026-10-19T10:00:00.000Z",
      },
      error: null,
    });

    const response = await saveFavoriteDossier({
      auth: auth(),
      input: { saleId: SALE_ID, bidCeilingEur: 185_000 },
    });

    expect(mocks.update).toHaveBeenCalledWith({ bid_ceiling_eur: 185_000 });
    expect(mocks.eq).toHaveBeenCalledWith("user_id", USER_ID);
    expect(mocks.eq).toHaveBeenCalledWith("sale_id", SALE_ID);
    expect(response.dossier.bidCeilingEur).toBe(185_000);
    expect(response.dossier.personalStatus).toBeNull();
  });

  it("efface une valeur avec null", async () => {
    mocks.maybeSingle.mockResolvedValue({
      data: {
        sale_id: SALE_ID,
        personal_status: null,
        personal_status_updated_at: null,
        bid_ceiling_eur: null,
        bid_ceiling_saved_at: null,
      },
      error: null,
    });
    await saveFavoriteDossier({
      auth: auth(),
      input: { saleId: SALE_ID, personalStatus: null, bidCeilingEur: null },
    });
    expect(mocks.update).toHaveBeenCalledWith({ personal_status: null, bid_ceiling_eur: null });
  });

  it("refuse d'écrire sur une vente que le compte ne suit pas", async () => {
    mocks.maybeSingle.mockResolvedValue({ data: null, error: null });
    await expect(
      saveFavoriteDossier({ auth: auth(), input: { saleId: SALE_ID, personalStatus: "won" } }),
    ).rejects.toMatchObject({ name: "PublicApiError", status: 404 });
    await expect(
      saveFavoriteDossier({ auth: auth(), input: { saleId: SALE_ID, personalStatus: "won" } }),
    ).rejects.toBeInstanceOf(PublicApiError);
  });

  it("remonte l'erreur de la base", async () => {
    mocks.maybeSingle.mockResolvedValue({ data: null, error: new Error("boom") });
    await expect(
      saveFavoriteDossier({ auth: auth(), input: { saleId: SALE_ID, personalStatus: "won" } }),
    ).rejects.toThrow("boom");
  });

  it("enregistre la surface lue dans les pièces sur la seule ligne du compte", async () => {
    mocks.maybeSingle.mockResolvedValue({
      data: {
        sale_id: SALE_ID,
        personal_status: null,
        personal_status_updated_at: null,
        bid_ceiling_eur: null,
        bid_ceiling_saved_at: null,
        user_surface_m2: "54.5",
      },
      error: null,
    });
    const response = await saveFavoriteDossier({
      auth: auth(),
      input: { saleId: SALE_ID, userSurfaceM2: 54.5 },
    });
    // Jamais le catalogue : la seule table écrite est celle des favoris du compte.
    expect(mocks.from).toHaveBeenCalledWith("user_favorites");
    expect(mocks.from).not.toHaveBeenCalledWith("auction_sales");
    expect(mocks.update).toHaveBeenCalledWith({ user_surface_m2: 54.5 });
    expect(mocks.eq).toHaveBeenCalledWith("user_id", USER_ID);
    expect(response.dossier.userSurfaceM2).toBe(54.5);
  });

  it("enregistre les étapes cochées sur la seule ligne du compte", async () => {
    const steps = { visite: true, pieces: false, avocat: false, garantie: true };
    mocks.maybeSingle.mockResolvedValue({
      data: {
        sale_id: SALE_ID,
        personal_status: null,
        personal_status_updated_at: null,
        bid_ceiling_eur: null,
        bid_ceiling_saved_at: null,
        preparation_steps: steps,
      },
      error: null,
    });
    const response = await saveFavoriteDossier({
      auth: auth(),
      input: { saleId: SALE_ID, preparationSteps: steps },
    });
    expect(mocks.update).toHaveBeenCalledWith({ preparation_steps: steps });
    expect(mocks.eq).toHaveBeenCalledWith("user_id", USER_ID);
    expect(String(mocks.select.mock.calls[0][0])).toContain("preparation_steps");
    expect(response.dossier.preparationSteps).toEqual(steps);
  });

  it("remonte l'absence de la colonne de surface, en lecture comme en écriture, sans relire", async () => {
    const missing = {
      code: "42703",
      message: "column user_favorites.user_surface_m2 does not exist",
    };
    mocks.maybeSingle.mockResolvedValue({ data: null, error: missing });
    await expect(getFavoriteDossier({ auth: auth(), saleId: SALE_ID })).rejects.toBe(missing);
    expect(mocks.maybeSingle).toHaveBeenCalledTimes(1);

    await expect(
      saveFavoriteDossier({ auth: auth(), input: { saleId: SALE_ID, userSurfaceM2: 60 } }),
    ).rejects.toBe(missing);
    expect(mocks.maybeSingle).toHaveBeenCalledTimes(2);
  });

  it("lit la surface saisie pour le calcul, rien hors bornes, et remonte une erreur de la base", async () => {
    mocks.maybeSingle.mockResolvedValueOnce({ data: { user_surface_m2: 75 }, error: null });
    await expect(getFavoriteEnteredSurface({ auth: auth(), saleId: SALE_ID })).resolves.toBe(75);
    mocks.maybeSingle.mockResolvedValueOnce({ data: null, error: null });
    await expect(getFavoriteEnteredSurface({ auth: auth(), saleId: SALE_ID })).resolves.toBeNull();
    mocks.maybeSingle.mockResolvedValueOnce({ data: { user_surface_m2: 0 }, error: null });
    await expect(getFavoriteEnteredSurface({ auth: auth(), saleId: SALE_ID })).resolves.toBeNull();
    const missing = { code: "PGRST204", message: "Could not find the 'user_surface_m2' column" };
    mocks.maybeSingle.mockResolvedValueOnce({ data: null, error: missing });
    await expect(getFavoriteEnteredSurface({ auth: auth(), saleId: SALE_ID })).rejects.toBe(
      missing,
    );
  });

  describe("réponses de la liste de visite", () => {
    const answers = { humidite: "vu", bruit_acces: "pas_pu_voir" } as const;
    const savedRow = (visit_checks: unknown) => ({
      data: {
        sale_id: SALE_ID,
        personal_status: "bidding",
        personal_status_updated_at: null,
        bid_ceiling_eur: null,
        bid_ceiling_saved_at: null,
        user_surface_m2: null,
        preparation_steps: {},
        visit_checks,
      },
      error: null,
    });

    const RESERVED =
      "L’enregistrement des réponses de la liste de visite demande l’offre Analyse ou cette vente débloquée.";

    it("enregistre les réponses d'un abonné Analyse, sans lire de déblocage", async () => {
      mocks.assertFavorites.mockResolvedValue({ plan: "analyse" });
      mocks.maybeSingle.mockResolvedValue(savedRow(answers));
      const response = await saveFavoriteDossier({
        auth: auth(),
        input: { saleId: SALE_ID, visitChecks: answers },
      });
      expect(mocks.hasUnlockedSale).not.toHaveBeenCalled();
      expect(mocks.update).toHaveBeenCalledWith({ visit_checks: answers });
      expect(String(mocks.select.mock.calls[0][0])).toContain("visit_checks");
      expect(response.dossier.visitChecks).toEqual(answers);
    });

    it("enregistre les réponses d'un compte Découverte sur la vente qu'il a débloquée", async () => {
      mocks.hasUnlockedSale.mockResolvedValue(true);
      mocks.maybeSingle.mockResolvedValue(savedRow(answers));
      const response = await saveFavoriteDossier({
        auth: auth(),
        input: { saleId: SALE_ID, visitChecks: answers },
      });
      // La porte du déblocage : le droit est demandé pour cette vente.
      expect(mocks.hasUnlockedSale).toHaveBeenCalledWith(expect.anything(), SALE_ID);
      // Les droits lus par la garde des favoris servent aussi à celle des réponses : aucune relecture.
      expect(mocks.assertFavorites).toHaveBeenCalledTimes(1);
      expect(mocks.from).not.toHaveBeenCalledWith("user_subscriptions");
      expect(mocks.update).toHaveBeenCalledWith({ visit_checks: answers });
      expect(response.dossier.visitChecks).toEqual(answers);
    });

    it("sans le droit, refuse toute la demande avant d'écrire quoi que ce soit", async () => {
      mocks.hasUnlockedSale.mockResolvedValue(false);
      const saving = saveFavoriteDossier({
        auth: auth(),
        input: { saleId: SALE_ID, personalStatus: "won", visitChecks: answers },
      });
      await expect(saving).rejects.toBeInstanceOf(ForbiddenError);
      await expect(saving).rejects.toMatchObject({ status: 403, message: RESERVED });
      expect(mocks.hasUnlockedSale).toHaveBeenCalledWith(expect.anything(), SALE_ID);
      expect(mocks.update).not.toHaveBeenCalled();
      expect(mocks.maybeSingle).not.toHaveBeenCalled();
    });

    it("rend le refus de la base (42501) avec le message de la garde", async () => {
      // Droit perdu entre la garde et l'écriture : le déclencheur de la base (20261218100000) refuse.
      mocks.assertFavorites.mockResolvedValue({ plan: "analyse" });
      mocks.maybeSingle.mockResolvedValue({
        data: null,
        error: {
          code: "42501",
          message: "L'enregistrement des réponses ... demande l'offre Analyse",
        },
      });
      const saving = saveFavoriteDossier({
        auth: auth(),
        input: { saleId: SALE_ID, visitChecks: answers },
      });
      await expect(saving).rejects.toBeInstanceOf(ForbiddenError);
      await expect(saving).rejects.toMatchObject({ status: 403, message: RESERVED });
    });

    it("laisse passer tel quel un 42501 d'une écriture sans réponse", async () => {
      const denied = { code: "42501", message: "permission denied for table user_favorites" };
      mocks.maybeSingle.mockResolvedValue({ data: null, error: denied });
      await expect(
        saveFavoriteDossier({ auth: auth(), input: { saleId: SALE_ID, visitChecks: {} } }),
      ).rejects.toBe(denied);
    });

    it("efface les réponses sans demander le droit (fin d'abonnement)", async () => {
      mocks.maybeSingle.mockResolvedValue(savedRow({}));
      const response = await saveFavoriteDossier({
        auth: auth(),
        input: { saleId: SALE_ID, visitChecks: {} },
      });
      expect(mocks.hasUnlockedSale).not.toHaveBeenCalled();
      expect(mocks.update).toHaveBeenCalledWith({ visit_checks: {} });
      expect(response.dossier.visitChecks).toEqual({});
    });

    it("ne demande pas le droit pour les autres champs du dossier", async () => {
      mocks.maybeSingle.mockResolvedValue(savedRow(answers));
      const response = await saveFavoriteDossier({
        auth: auth(),
        input: { saleId: SALE_ID, personalStatus: "bidding" },
      });
      expect(mocks.hasUnlockedSale).not.toHaveBeenCalled();
      expect(mocks.update).toHaveBeenCalledWith({ personal_status: "bidding" });
      // Les réponses gardées restent lisibles.
      expect(response.dossier.visitChecks).toEqual(answers);
    });
  });

  it("reste ouvert au compte Découverte, sans ouvrir les outils d'analyse", () => {
    // Le droit exigé est celui des favoris, que l'offre Découverte inclut (dans sa limite).
    expect(featureIncluded("decouverte", "sales.favorites")).toBe(true);
    // La frontière avec Analyse ne bouge pas : l'espace de suivi et le rapport restent verrouillés.
    expect(PLAN_FEATURES.decouverte["workspace.audienceTracking"]).toBe("locked");
    expect(PLAN_FEATURES.decouverte["property.savedReports"]).toBe("locked");
    expect(PLAN_FEATURES.decouverte["property.advancedBidScenarios"]).toBe("locked");
  });
});

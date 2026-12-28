import { beforeEach, describe, expect, it, vi } from "vitest";
import { recipientOppositionKeys } from "@/lib/information-agent/opposition-keys";
import { saleIdentityPlace } from "@/lib/information-agent/mission-identity";
import { recognizedBarKey } from "@/lib/lawyer-bar";
import { resolveSaleBarAssociation } from "@/lib/sale-lawyer-bar";

const mocks = vi.hoisted(() => ({ reference: vi.fn() }));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: mocks.reference }) }) }),
  },
}));

const REUNION = "saint denis de la reunion";

beforeEach(() => {
  mocks.reference.mockReset().mockResolvedValue({ data: null, error: null });
});

describe("barreau du tribunal d'une vente", () => {
  it.each([
    ["TJ Saint-Denis", REUNION],
    ["Tribunal judiciaire de Saint-Denis", REUNION],
    ["TJ de ST DENIS — saisie immobilière", REUNION],
    ["TJ Saint-Denis-de-La-Réunion", REUNION],
    // Trait d'union insécable.
    ["TJ Saint\u2011Denis", REUNION],
    ["Tribunal judiciaire de Bobigny", "seine saint denis"],
    ["TJ Saint-Pierre", "saint pierre de la reunion"],
  ])("« %s » se reconnaît comme %s", async (tribunal, key) => {
    expect(recognizedBarKey(await resolveSaleBarAssociation({ tribunal }))).toBe(key);
  });

  it.each([
    ["Tribunal judiciaire de Saint-Denis", null],
    ["Tribunal", "ST DENIS"],
  ])("lit pareil le tribunal de référence (« %s », ville %s)", async (canonical_name, city) => {
    mocks.reference.mockResolvedValue({ data: { canonical_name, city }, error: null });
    const bar = await resolveSaleBarAssociation({ tribunal: null, tribunal_code: "code" });
    expect(recognizedBarKey(bar)).toBe(REUNION);
  });

  it("ne change pas la clé d'opposition déjà enregistrée d'un avocat", () => {
    const place = saleIdentityPlace({ tribunal: "TJ Saint-Denis", city: null });
    expect(place.bar).toBe("Saint-Denis");
    const { identityKeys } = recipientOppositionKeys({
      role: "lawyer",
      name: "Me Claire Durand",
      place,
      siren: null,
      email: "claire.durand@example.test",
      officeCode: null,
      addressKind: "nominative",
    });
    expect(identityKeys).toEqual([
      "lawyer|hauts de seine|claire durand",
      "lawyer|paris|claire durand",
      "lawyer|seine saint denis|claire durand",
      "lawyer|val de marne|claire durand",
    ]);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  revalidateTag: vi.fn(),
  revalidatePath: vi.fn(),
  loadDirectory: vi.fn(),
}));
vi.mock("next/cache", () => ({
  revalidateTag: mocks.revalidateTag,
  revalidatePath: mocks.revalidatePath,
  unstable_cache: <T extends (...args: never[]) => unknown>(fn: T) => fn,
}));
vi.mock("@/lib/public-tribunal-directory.server", () => ({
  tryLoadPublicTribunalDirectory: mocks.loadDirectory,
}));

import { mapPublicTribunalDirectory } from "@/lib/public-tribunal-directory";
import { expireChangedListingPages } from "./sale-listing-expiry.server";
import { pagesListingSales } from "./sale-listing-pages.server";

const paths = () => mocks.revalidatePath.mock.calls.map(([path]) => path as string);

describe("pages dont la liste vient de changer", () => {
  beforeEach(() => {
    mocks.revalidateTag.mockReset();
    mocks.revalidatePath.mockReset();
    mocks.loadDirectory.mockReset().mockResolvedValue({
      status: "ok",
      items: mapPublicTribunalDirectory([
        { code: "toulouse", canonical_name: "TJ Toulouse", city: null, department: "31" },
        { code: "albi", canonical_name: "TJ Albi", city: null, department: "81" },
      ]),
    });
  });

  it("ne lit ni n'expire rien quand rien n'a changé", async () => {
    await expireChangedListingPages([]);
    expect(mocks.loadDirectory).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
  });

  it("expire les mêmes pages qu'un retrait au même lieu, et les deux index, sans étiquette", async () => {
    await expireChangedListingPages([
      { kind: "catalogue", key: "" },
      { kind: "department", key: "31" },
      { kind: "tribunal", key: "toulouse" },
    ]);
    const withdrawn = await pagesListingSales([{ tribunal: "toulouse", department: "31" }]);
    expect(paths().sort()).toEqual(
      ["/tribunaux", "/ventes-encheres-immobilieres", ...withdrawn!].sort(),
    );
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
  });

  it("n'expire que la page des audiences quand elle seule change", async () => {
    await expireChangedListingPages([{ kind: "hearings", key: "" }]);
    expect(paths()).toEqual(["/audiences-a-venir"]);
    expect(mocks.loadDirectory).not.toHaveBeenCalled();
  });

  it("expire toutes ces pages par leurs seuls motifs quand un tribunal n'est pas au référentiel", async () => {
    await expireChangedListingPages([{ kind: "tribunal", key: "nouveau" }]);
    expect(mocks.revalidatePath.mock.calls).toEqual([
      ["/tribunaux"],
      ["/ventes-encheres-immobilieres"],
      ["/tribunaux/[slug]", "page"],
      ["/ventes-encheres-immobilieres/[departement]", "page"],
    ]);
    // Une étiquette expirerait aussi toutes les fiches.
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
  });

  it("n'expire pas tout pour un département illisible, qui n'a pas de page", async () => {
    await expireChangedListingPages([{ kind: "department", key: "ailleurs" }]);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
    expect(mocks.revalidateTag).not.toHaveBeenCalled();
  });
});

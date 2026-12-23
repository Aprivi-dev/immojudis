import { describe, expect, it, vi } from "vitest";
import { keptList, saleIdSet } from "./kept-list";

describe("keptList", () => {
  it("partage une seule lecture, la garde 5 minutes, puis relit", async () => {
    const read = vi.fn(async () => "liste");
    const list = keptList(read);

    await Promise.all([list.get(0), list.get(1), list.get(299_999)]);
    expect(read).toHaveBeenCalledTimes(1);
    await list.get(300_000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("lève une panne sans la garder", async () => {
    const read = vi.fn(async () => "liste").mockRejectedValueOnce(new Error("panne"));
    const list = keptList(read);

    await expect(list.get(0)).rejects.toThrow("panne");
    expect(await list.get(1)).toBe("liste");
  });
});

it("saleIdSet : minuscules, sans valeur étrangère", () => {
  expect(saleIdSet(["AAA", "bbb", null, 3])).toEqual(new Set(["aaa", "bbb"]));
  expect(saleIdSet(null)).toEqual(new Set());
});

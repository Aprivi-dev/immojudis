import { describe, expect, it } from "vitest";
import {
  MASKED_COUNT,
  PILOTAGE_MASK_BELOW,
  maskLinkedCounts,
  type LinkedGroup,
} from "./pilotage-masking";

type Key = "total" | "a" | "b" | "c";
const sum: LinkedGroup<Key> = { total: "total", parts: ["a", "b"], exact: true };
const inclusion: LinkedGroup<Key> = { total: "total", parts: ["a", "b"], exact: false };

describe("maskLinkedCounts", () => {
  it("masks every value from 0 to 4, zero included, and keeps 5 and more", () => {
    expect(maskLinkedCounts({ total: 0, a: 4, b: 5, c: 40 }, [])).toEqual({
      total: MASKED_COUNT,
      a: MASKED_COUNT,
      b: 5,
      c: 40,
    });
    expect(PILOTAGE_MASK_BELOW).toBe(5);
  });

  it("in an exact sum, masks a second value so that the masked one is not the difference", () => {
    // 12 = 9 + 3 : 3 se retrouverait par 12 - 9 ; la plus petite valeur visible, 9, est masquée aussi.
    expect(maskLinkedCounts({ total: 12, a: 9, b: 3, c: 7 }, [sum])).toEqual({
      total: 12,
      a: MASKED_COUNT,
      b: MASKED_COUNT,
      c: 7,
    });
  });

  it("masks a part rather than the total when they are equal", () => {
    // 6 = 6 + 0 : avec la part 6 visible, le 0 se retrouverait par différence. On masque la part, et le
    // total reste visible.
    expect(maskLinkedCounts({ total: 6, a: 6, b: 0, c: 0 }, [sum])).toMatchObject({
      total: 6,
      a: MASKED_COUNT,
      b: MASKED_COUNT,
    });
  });

  it("masks the total when the masked parts add up to less than 5", () => {
    // 3 parts : 2 + 1 masquées, 10 visible, total 13 : 13 - 10 = 3 désigne les deux parts masquées.
    const threeParts: LinkedGroup<Key> = { total: "total", parts: ["a", "b", "c"], exact: true };
    expect(maskLinkedCounts({ total: 13, a: 10, b: 2, c: 1 }, [threeParts])).toEqual({
      total: MASKED_COUNT,
      a: 10,
      b: MASKED_COUNT,
      c: MASKED_COUNT,
    });
  });

  it("in an inclusion, keeps the total when what is left is 5 or more", () => {
    expect(maskLinkedCounts({ total: 20, a: 2, b: 9, c: 0 }, [inclusion])).toMatchObject({
      total: 20,
      a: MASKED_COUNT,
      b: 9,
    });
  });

  it("in an inclusion, masks the total when what is left would point at the masked parts", () => {
    // 12 démarrés, 9 payés, 0 remboursé : 12 - 9 = 3 borne les remboursés à 3 ; 9 démarrés, 9 payés : 0.
    expect(maskLinkedCounts({ total: 12, a: 0, b: 9, c: 0 }, [inclusion])).toMatchObject({
      total: MASKED_COUNT,
      a: MASKED_COUNT,
      b: 9,
    });
    expect(maskLinkedCounts({ total: 9, a: 0, b: 9, c: 0 }, [inclusion]).total).toBe(MASKED_COUNT);
  });

  it("in an inclusion, masks the total when what is left, not returned, is from 1 to 4", () => {
    // Aucune part masquée : 14 - (5 + 5) = 4 désignerait ce qui n'est pas renvoyé.
    for (const left of [1, 2, 3, 4]) {
      expect(maskLinkedCounts({ total: 10 + left, a: 5, b: 5, c: 0 }, [inclusion])).toMatchObject({
        total: MASKED_COUNT,
        a: 5,
        b: 5,
      });
    }
  });

  it("in an inclusion, keeps the total when nothing is left and nothing is masked", () => {
    expect(maskLinkedCounts({ total: 10, a: 5, b: 5, c: 0 }, [inclusion])).toMatchObject({
      total: 10,
      a: 5,
      b: 5,
    });
  });

  it("never masks a total kept elsewhere, and masks the other part instead", () => {
    const external: LinkedGroup<Key> = { total: null, parts: ["a", "b"], exact: true };
    expect(maskLinkedCounts({ total: 50, a: 3, b: 30, c: 9 }, [external])).toEqual({
      total: 50,
      a: MASKED_COUNT,
      b: MASKED_COUNT,
      c: 9,
    });
  });

  it("carries a secondary mask from one group to the next until nothing changes", () => {
    // « a » est masqué dans le premier groupe à cause de « b » ; le second groupe doit alors en masquer
    // un autre, sinon « a » se retrouverait par c - total.
    const chained: LinkedGroup<Key>[] = [
      { total: "total", parts: ["a", "b"], exact: true },
      { total: "c", parts: ["a", "total"], exact: true },
    ];
    const masked = maskLinkedCounts({ total: 10, a: 7, b: 3, c: 17 }, chained);
    expect(masked.a).toBe(MASKED_COUNT);
    expect([masked.total, masked.c]).toContain(MASKED_COUNT);
  });

  it("changes nothing when no value is under 5", () => {
    const values = { total: 30, a: 20, b: 10, c: 5 };
    expect(maskLinkedCounts(values, [sum, inclusion])).toEqual(values);
  });
});

import { expect, it } from "vitest";
import { escapeLikePattern } from "./like-pattern";

it("échappe \\, % et _, et ramène * (lu comme % par PostgREST) à un seul caractère", () => {
  expect(escapeLikePattern("a_b%c\\d@x.fr")).toBe("a\\_b\\%c\\\\d@x.fr");
  expect(escapeLikePattern("*@x.fr")).toBe("_@x.fr");
});

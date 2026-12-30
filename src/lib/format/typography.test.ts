import { describe, expect, it } from "vitest";
import { keepPunctuation } from "./typography";

describe("keepPunctuation", () => {
  it("colle la ponctuation double, les guillemets et les unités au mot voisin", () => {
    expect(keepPunctuation("Frais : que payer ?")).toBe("Frais\u00a0: que payer\u00a0?");
    expect(keepPunctuation("Le « prix » à 10 %")).toBe("Le «\u00a0prix\u00a0» à 10\u00a0%");
  });

  it("laisse les autres espaces, et un mot collé à sa ponctuation", () => {
    expect(keepPunctuation("Une vente, puis une autre.")).toBe("Une vente, puis une autre.");
  });
});

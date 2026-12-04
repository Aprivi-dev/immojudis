import { describe, expect, it } from "vitest";
import { LEGAL_DOCUMENTS } from "@/lib/legal-documents";
import {
  AUTO_UNLOCK_MIN_TERMS_VERSION,
  accountHasAutoUnlockTerms,
  saleAutoUnlockDue,
} from "@/lib/sale-auto-unlock";
import type { SaleUnlockStatus } from "@/lib/sale-unlocks";

const available: SaleUnlockStatus = {
  saleId: "sale-1",
  unlocked: false,
  unlockable: true,
  analysisAccess: false,
  limit: 1,
  used: 0,
  remaining: 1,
  credits: 0,
};

describe("déblocage automatique de la première vente ouverte", () => {
  it("part de la version des conditions générales qui le prévoit, celle que l'inscription enregistre", () => {
    // Un compte créé aujourd'hui accepte la version courante : elle doit ouvrir le déblocage automatique.
    expect(accountHasAutoUnlockTerms(LEGAL_DOCUMENTS.terms.version)).toBe(true);
    expect(accountHasAutoUnlockTerms(AUTO_UNLOCK_MIN_TERMS_VERSION)).toBe(true);
  });

  it("ne vise ni un compte inscrit sous une version antérieure, ni une version absente ou illisible", () => {
    for (const version of [
      "2026-11-15.3",
      "2026-12-03.9",
      "2025-12-31.1",
      "",
      null,
      undefined,
      20261204,
      "2026-12-04",
      "récente",
    ]) {
      expect(accountHasAutoUnlockTerms(version), String(version)).toBe(false);
    }
  });

  it("compare les versions par date puis par rang, pas par ordre alphabétique", () => {
    expect(accountHasAutoUnlockTerms("2026-12-04.10")).toBe(true);
    expect(accountHasAutoUnlockTerms("2026-12-10.1")).toBe(true);
    expect(accountHasAutoUnlockTerms("2027-01-02.1")).toBe(true);
  });

  it("débloque sans clic quand le déblocage n'a jamais servi, sur une vente débloquable", () => {
    expect(
      saleAutoUnlockDue({ status: available, termsVersion: AUTO_UNLOCK_MIN_TERMS_VERSION }),
    ).toBe(true);
  });

  it.each([
    ["état du compte inconnu", null],
    ["compte Analyse", { ...available, analysisAccess: true, limit: null, remaining: null }],
    ["vente déjà débloquée", { ...available, unlocked: true, used: 1, remaining: 0 }],
    ["vente non débloquable", { ...available, unlockable: false }],
    ["déblocage utilisé sur une autre vente", { ...available, used: 1, remaining: 0 }],
    ["déblocage utilisé, crédit restant", { ...available, used: 1, remaining: 0, credits: 1 }],
  ] as const)("ne débloque rien sans clic : %s", (_label, status) => {
    expect(saleAutoUnlockDue({ status, termsVersion: AUTO_UNLOCK_MIN_TERMS_VERSION })).toBe(false);
  });

  it("laisse le choix et la confirmation à un compte créé avant", () => {
    expect(saleAutoUnlockDue({ status: available, termsVersion: "2026-11-15.3" })).toBe(false);
    expect(saleAutoUnlockDue({ status: available, termsVersion: undefined })).toBe(false);
  });
});

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ALERT_EMAIL_CONSENT_TEXTS_BY_SCREEN,
  ALERT_EMAIL_CONSENT_TEXT_VERSIONS,
  isAlertEmailConsentTextVersion,
} from "@/lib/alert-email-consent-texts";

/** Chaque texte affiché, nommé « écran.variante ». */
const TEXTS = Object.entries(ALERT_EMAIL_CONSENT_TEXTS_BY_SCREEN).flatMap(([screen, variants]) =>
  Object.entries(variants).map(
    ([variant, text]): [
      string,
      { version: string; intro?: string; label: string; help: string },
    ] => [`${screen}.${variant}`, text],
  ),
);

/**
 * Empreinte de chaque texte publié de la case des alertes par email, par version. Une version garde
 * son texte pour toujours : changer un texte, même sa ponctuation, demande une nouvelle version et une
 * nouvelle ligne ici. Ne jamais modifier une empreinte existante.
 */
const PUBLISHED_TEXT_FINGERPRINTS: Record<string, string> = {
  "2026-12-15.1": "4f31a950d1c7df8fd8b133cb82e5a5ddac4f83baf3366013ec98102f319bbd74",
  "2026-12-15.2": "6fa07c3b5ab109cde65e054552145ce60c3496a4c8ccc74bf82d6e6a622933f9",
  "2026-12-15.3": "069371de5bad8d24be406e88d73164cd351d2f2f08ab34e174ebcf8b4d3edbb3",
  "2026-12-15.4": "85aa91a99eade83dd4e2c1e066df9f8889190dc5c4e9cf7dea1408298899860b",
  "2026-12-15.5": "e53a8adb16e12ea4871638e82bf3140fefaee0628fba408427f3cf9791e52e18",
  "2026-12-15.6": "c30da086d07bafa3f1c54409eadca873cc3d930f0626db0f9ccd3fb4b16054bf",
  "2026-12-15.7": "3e6a328f05163fc520bd71c34c5a16539b71d3cb111ea65a3dbbf983af9e37b6",
  "2026-12-15.8": "e8bc59ff22e8c5e05cf16f5a0a68645995d5bcbd2d81f6239af9dc2a2da42d04",
};

/** Empreinte de tout ce que la case affiche (sans la version). */
function fingerprint(text: { intro?: string; label: string; help: string }): string {
  const shown = { intro: text.intro, label: text.label, help: text.help };
  return createHash("sha256").update(JSON.stringify(shown), "utf8").digest("hex");
}

describe("textes de la case des alertes par email", () => {
  it.each(TEXTS)("%s : le texte n'a pas changé sans changer de version", (_screen, text) => {
    expect(
      PUBLISHED_TEXT_FINGERPRINTS[text.version],
      `version ${text.version} sans empreinte publiée`,
    ).toBeDefined();
    expect(
      fingerprint(text),
      `le texte de la version ${text.version} a changé : donnez-lui une nouvelle version`,
    ).toBe(PUBLISHED_TEXT_FINGERPRINTS[text.version]);
  });

  it("donne une version distincte à chaque texte, au format des autres consentements", () => {
    const versions = TEXTS.map(([, text]) => text.version);
    expect(new Set(versions).size).toBe(versions.length);
    for (const version of versions) {
      expect(version).toMatch(/^\d{4}-\d{2}-\d{2}\.\d+$/);
      // Contrainte de la colonne `alert_email_consent_text_version` (1 à 80 caractères).
      expect(version.length).toBeLessThanOrEqual(80);
    }
    // Deux textes différents n'ont jamais la même empreinte : une version désigne un seul texte.
    const fingerprints = TEXTS.map(([, text]) => fingerprint(text));
    expect(new Set(fingerprints).size).toBe(fingerprints.length);
  });

  it("n'accepte que les versions des textes affichés", () => {
    expect([...ALERT_EMAIL_CONSENT_TEXT_VERSIONS].sort()).toEqual(
      TEXTS.map(([, text]) => text.version).sort(),
    );
    for (const [, { version }] of TEXTS) {
      expect(isAlertEmailConsentTextVersion(version)).toBe(true);
    }
    for (const value of [true, null, undefined, "", "2026-10-20.2", "2026-12-15.99", 1]) {
      expect(isAlertEmailConsentTextVersion(value)).toBe(false);
    }
  });
});

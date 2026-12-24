import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

import {
  ANALYSIS_RECURRING_PRICE_CENTS as TS_ANALYSIS_RECURRING_PRICE_CENTS,
  analysisOfferLabelAmountsCents,
  DEFAULT_ANALYSIS_OFFER_LABEL,
} from "../src/lib/analysis-offer";
import { stripeKeyMode as tsStripeKeyMode } from "../src/lib/analysis-checkout-readiness";
import { legalConfigurationStatus } from "../src/lib/legal-documents";
import { serverEnv, SITE_URL_ENV_NAMES } from "../src/lib/env";
import { resolveSiteOrigin } from "../src/lib/site-url";
import {
  ANALYSIS_RECURRING_PRICE_CENTS,
  analysisOfferLabelAmountsCents as scriptAmounts,
  analysisOfferLabelProblems,
  blockingLaunchProblems,
  explicitSiteUrl,
  EXPLICIT_SITE_URL_ENV_NAMES,
  LEGAL_ENV_NAMES,
  evaluateProductionLaunchConfig,
  productionLaunchProblems,
  SERVER_SECRETS,
  stripeKeyMode as scriptStripeKeyMode,
  stripeKeyModeProblems,
} from "./lib/launch-config.mjs";

const scriptsDir = dirname(fileURLToPath(import.meta.url));
// The scripts read .env files from the working directory: run them in an empty one.
const emptyCwd = mkdtempSync(join(tmpdir(), "immojudis-env-"));
afterAll(() => rmSync(emptyCwd, { recursive: true, force: true }));

const supabase = {
  NEXT_PUBLIC_SUPABASE_URL: "https://project.supabase.co",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test",
};
const legal = Object.fromEntries(LEGAL_ENV_NAMES.map((name) => [name, "renseigné"]));
const serverSecrets = { CRON_SECRET: "cron-value", SUPABASE_SERVICE_ROLE_KEY: "service-value" };
const completeLaunch = {
  ...supabase,
  ...serverSecrets,
  ...legal,
  ADMIN_MFA_REQUIRED: "true",
  SITE_URL: "https://immojudis.com",
};

function runBuildCheck(env) {
  const result = spawnSync(process.execPath, [join(scriptsDir, "verify-required-env.mjs")], {
    cwd: emptyCwd,
    env: { PATH: process.env.PATH, ...env },
    encoding: "utf8",
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

describe("garde-fous de lancement (build de production)", () => {
  it("liste les mêmes mentions légales que src/lib/legal-documents.ts", () => {
    expect([...LEGAL_ENV_NAMES].sort()).toEqual([...legalConfigurationStatus({}).missing].sort());
  });

  it("ne compte pas VERCEL_URL comme origine canonique explicite", () => {
    expect(EXPLICIT_SITE_URL_ENV_NAMES).not.toContain("VERCEL_URL");
    const env = { ...completeLaunch, SITE_URL: "", VERCEL_URL: "x.app" };
    expect(productionLaunchProblems(env)).toEqual([]);
    const problems = blockingLaunchProblems(env);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/origine canonique/);
  });

  it("liste les mêmes variables d'origine que src/lib/site-url.ts, sans VERCEL_URL", () => {
    expect([...EXPLICIT_SITE_URL_ENV_NAMES]).toEqual(
      SITE_URL_ENV_NAMES.filter((name) => name !== "VERCEL_URL"),
    );
  });

  it("juge la valeur que resolveSiteOrigin retient, avec le même test de valeur vide", () => {
    const cases = [
      { SITE_URL: "  ", APP_URL: "https://immojudis.com" },
      { SITE_URL: "", NEXT_PUBLIC_SITE_URL: "https://a.example", APP_URL: "https://b.example" },
      { NEXT_PUBLIC_APP_URL: " https://c.example ", APP_URL: "https://b.example" },
      { SITE_URL: "placeholder", APP_URL: "https://immojudis.com" },
      { SITE_URL: "http://localhost:3000", APP_URL: "https://immojudis.com" },
    ];
    for (const env of cases) {
      const production = { ...env, VERCEL_ENV: "production" };
      const configured = explicitSiteUrl(production);
      // Le garde regarde la même variable que le site : même hôte.
      expect(new URL(resolveSiteOrigin(production)).host).toBe(
        new URL(
          /^[a-z][a-z\d+.-]*:\/\//i.test(configured.raw)
            ? configured.raw
            : `https://${configured.raw}`,
        ).host,
      );
    }
  });

  it("refuse une origine fictive même quand une variable suivante est valide", () => {
    const env = {
      SITE_URL: "placeholder",
      APP_URL: "https://immojudis.com",
      VERCEL_ENV: "production",
    };
    // Le site résoudrait https://placeholder : c'est ce que le garde doit bloquer.
    expect(resolveSiteOrigin(env)).toBe("https://placeholder");
    const problems = blockingLaunchProblems(env);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/fictive.*SITE_URL/);
    // Une valeur vide, elle, est sautée par le site comme par le garde.
    expect(blockingLaunchProblems({ SITE_URL: "   ", APP_URL: "https://immojudis.com" })).toEqual(
      [],
    );
    expect(resolveSiteOrigin({ SITE_URL: "   ", APP_URL: "https://immojudis.com" })).toBe(
      "https://immojudis.com",
    );
  });

  it("refuse en production une origine locale ou en http", () => {
    for (const SITE_URL of [
      "http://localhost:3000",
      "localhost:3000",
      "https://localhost",
      "http://127.0.0.1:3000",
      "https://127.0.0.1",
      "http://[::1]:3000",
      "https://app.localhost",
      "http://immojudis.com",
    ]) {
      expect(blockingLaunchProblems({ SITE_URL }), SITE_URL).not.toEqual([]);
    }
    for (const SITE_URL of [
      "https://immojudis.com",
      "immojudis.com",
      "https://www.immojudis.fr/",
    ]) {
      expect(blockingLaunchProblems({ SITE_URL }), SITE_URL).toEqual([]);
    }
  });

  it("ne laisse pas l'échappatoire contourner une origine locale, http ou fictive", () => {
    for (const SITE_URL of ["http://localhost:3000", "http://immojudis.com", "placeholder"]) {
      const outcome = evaluateProductionLaunchConfig({
        ...completeLaunch,
        SITE_URL,
        VERCEL_ENV: "production",
        ALLOW_INCOMPLETE_LAUNCH_CONFIG: "true",
      });
      expect(outcome.exitCode, SITE_URL).toBe(1);
      expect(outcome.errors.join("\n")).toContain("ne peut pas être contournée");
    }
  });

  it("ne vérifie rien hors production", () => {
    expect(evaluateProductionLaunchConfig({ VERCEL_ENV: "preview" })).toEqual({
      exitCode: 0,
      errors: [],
      warnings: [],
    });
    expect(evaluateProductionLaunchConfig({})).toMatchObject({ exitCode: 0 });
  });

  it("bloque le build de production si une mention légale manque", () => {
    const { NEXT_PUBLIC_LEGAL_CONTACT_PHONE: _omitted, ...withoutPhone } = completeLaunch;
    const result = runBuildCheck({ ...withoutPhone, VERCEL_ENV: "production" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("NEXT_PUBLIC_LEGAL_CONTACT_PHONE");
    expect(result.stderr).not.toContain("NEXT_PUBLIC_LEGAL_ENTITY_NAME");
  });

  it("bloque le build de production sans ADMIN_MFA_REQUIRED=true", () => {
    for (const value of [undefined, "false", "1"]) {
      const env = { ...completeLaunch, VERCEL_ENV: "production" };
      if (value === undefined) delete env.ADMIN_MFA_REQUIRED;
      else env.ADMIN_MFA_REQUIRED = value;
      const result = runBuildCheck(env);
      expect(result.status, `ADMIN_MFA_REQUIRED=${value}`).toBe(1);
      expect(result.stderr).toContain("ADMIN_MFA_REQUIRED");
    }
  });

  it("bloque le build de production avec la seule origine VERCEL_URL", () => {
    const { SITE_URL: _omitted, ...withoutSiteUrl } = completeLaunch;
    const result = runBuildCheck({
      ...withoutSiteUrl,
      VERCEL_ENV: "production",
      VERCEL_URL: "immojudis-abc123.vercel.app",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/origine canonique/);
  });

  it("lit le mode d'une clé Stripe comme src/lib/analysis-checkout-readiness.ts", () => {
    for (const key of [
      "sk_live_abc",
      "rk_live_abc",
      " sk_live_abc ",
      "sk_test_abc",
      "rk_test_abc",
      "pk_test_abc",
      "stripe-secret-test",
      "",
      undefined,
    ]) {
      expect(scriptStripeKeyMode(key), String(key)).toBe(tsStripeKeyMode(key));
    }
  });

  it("refuse une clé Stripe de test au build de production, même avec l'échappatoire (C3)", () => {
    for (const STRIPE_SECRET_KEY of ["sk_test_abc", "rk_test_abc"]) {
      const result = runBuildCheck({
        ...completeLaunch,
        VERCEL_ENV: "production",
        STRIPE_SECRET_KEY,
      });
      expect(result.status, STRIPE_SECRET_KEY).toBe(1);
      expect(result.stderr).toContain("clé de test");

      const outcome = evaluateProductionLaunchConfig({
        ...completeLaunch,
        VERCEL_ENV: "production",
        STRIPE_SECRET_KEY,
        ALLOW_INCOMPLETE_LAUNCH_CONFIG: "true",
      });
      expect(outcome.exitCode).toBe(1);
      expect(outcome.errors.join("\n")).toContain(
        "Une clé Stripe qui n'est pas du mode réel ne peut pas être contournée par ALLOW_INCOMPLETE_LAUNCH_CONFIG",
      );
    }
  });

  it("exige au build de production une clé dont le mode réel se lit : une forme inconnue est refusée", () => {
    for (const STRIPE_SECRET_KEY of ["stripe-secret", "sk_abc", "pk_live_abc", "live_abc"]) {
      const outcome = evaluateProductionLaunchConfig({
        ...completeLaunch,
        VERCEL_ENV: "production",
        STRIPE_SECRET_KEY,
        ALLOW_INCOMPLETE_LAUNCH_CONFIG: "true",
      });
      expect(outcome.exitCode, STRIPE_SECRET_KEY).toBe(1);
      expect(outcome.errors.join("\n")).toContain("son mode ne se lit pas");
    }
    expect(stripeKeyModeProblems({ STRIPE_SECRET_KEY: "  " })).toEqual([]);
  });

  it("accepte au build de production une clé réelle ou l'absence de clé, et une clé de test hors production", () => {
    for (const STRIPE_SECRET_KEY of ["sk_live_abc", "rk_live_abc", undefined]) {
      expect(
        evaluateProductionLaunchConfig({
          ...completeLaunch,
          VERCEL_ENV: "production",
          STRIPE_SECRET_KEY,
        }),
        String(STRIPE_SECRET_KEY),
      ).toEqual({ exitCode: 0, errors: [], warnings: [] });
    }
    expect(stripeKeyModeProblems({ STRIPE_SECRET_KEY: "sk_live_abc" })).toEqual([]);
    expect(
      runBuildCheck({ ...supabase, VERCEL_ENV: "preview", STRIPE_SECRET_KEY: "sk_test_abc" })
        .status,
    ).toBe(0);
  });

  it("lit la clé de service et CRON_SECRET comme src/lib/env.ts", () => {
    const read = {
      CRON_SECRET: (env) => serverEnv(env).cronSecret,
      SUPABASE_SERVICE_ROLE_KEY: (env) => serverEnv(env).supabase.serviceRoleKey,
    };
    expect(SERVER_SECRETS.map(({ names }) => names[0])).toEqual(Object.keys(read));
    for (const { names } of SERVER_SECRETS) {
      const env = Object.fromEntries(names.map((name) => [name, `value-of-${name}`]));
      expect(read[names[0]](env)).toBe(`value-of-${names[0]}`);
      for (const name of names) expect(read[names[0]]({ [name]: "x" }), name).toBe("x");
    }
  });

  it("bloque le build de production sans CRON_SECRET ou sans clé de service, même avec l'échappatoire", () => {
    for (const [missing, named] of [
      [{ CRON_SECRET: undefined }, "CRON_SECRET"],
      [{ CRON_SECRET: "  " }, "CRON_SECRET"],
      [{ SUPABASE_SERVICE_ROLE_KEY: undefined }, "SUPABASE_SERVICE_ROLE_KEY"],
      // Le site retiendrait la première valeur remplie, même fictive.
      [
        { SUPABASE_SERVICE_ROLE_KEY: "changeme", SUPABASE_SECRET_KEY: "secret-value" },
        "SUPABASE_SERVICE_ROLE_KEY",
      ],
    ]) {
      const env = { ...completeLaunch, ...missing, VERCEL_ENV: "production" };
      for (const name of Object.keys(env)) if (env[name] === undefined) delete env[name];
      for (const hatch of [{}, { ALLOW_INCOMPLETE_LAUNCH_CONFIG: "true" }]) {
        const result = runBuildCheck({ ...env, ...hatch });
        expect(result.status, named).toBe(1);
        expect(result.stderr).toContain(`${named}`);
        expect(result.stderr).toContain("ne peut pas être contourné");
        expect(result.stdout + result.stderr).not.toMatch(
          /cron-value|service-value|secret-value|changeme/,
        );
      }
    }
  });

  it("accepte l'autre nom de la clé de service, et n'exige aucun secret hors production", () => {
    const { SUPABASE_SERVICE_ROLE_KEY: _omitted, ...withoutServiceRole } = completeLaunch;
    expect(
      runBuildCheck({
        ...withoutServiceRole,
        SUPABASE_SECRET_KEY: "secret-value",
        VERCEL_ENV: "production",
      }).status,
    ).toBe(0);
    for (const target of [{ VERCEL_ENV: "preview" }, {}]) {
      const result = runBuildCheck({ ...supabase, ...target });
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
    }
  });

  it("lit le prix facturé et le libellé comme src/lib/analysis-offer.ts", () => {
    expect(ANALYSIS_RECURRING_PRICE_CENTS).toBe(TS_ANALYSIS_RECURRING_PRICE_CENTS);
    for (const label of [
      DEFAULT_ANALYSIS_OFFER_LABEL,
      "59 € / mois",
      "59,00 € TTC par mois",
      "€59 / mois",
      "39 € TTC / mois",
      "19 € puis 59 € / mois",
      "1 290,50 € / mois",
      "Sur devis",
    ]) {
      expect(scriptAmounts(label), label).toEqual(analysisOfferLabelAmountsCents(label));
    }
  });

  it("refuse un libellé de prix qui ne correspond pas au prix facturé, sur tout build", () => {
    for (const label of [
      "39 € TTC / mois",
      "2,90 € / mois",
      "Sur devis",
      "19 € puis 59 € / mois",
    ]) {
      expect(
        analysisOfferLabelProblems({ NEXT_PUBLIC_ANALYSIS_OFFER_LABEL: label }),
        label,
      ).toHaveLength(1);
      const result = runBuildCheck({
        ...supabase,
        VERCEL_ENV: "preview",
        NEXT_PUBLIC_ANALYSIS_OFFER_LABEL: label,
      });
      expect(result.status, label).toBe(1);
      expect(result.stderr).toContain("NEXT_PUBLIC_ANALYSIS_OFFER_LABEL");
    }
    // L'échappatoire du lancement ne couvre pas un prix faux.
    const waived = runBuildCheck({
      ...supabase,
      VERCEL_ENV: "production",
      SITE_URL: "https://immojudis.com",
      ALLOW_INCOMPLETE_LAUNCH_CONFIG: "true",
      NEXT_PUBLIC_ANALYSIS_OFFER_LABEL: "39 € TTC / mois",
    });
    expect(waived.status).toBe(1);
  });

  it("accepte un libellé vide ou conforme au prix facturé", () => {
    for (const label of [undefined, "", "  ", "59 € TTC / mois", "59 € / mois"]) {
      expect(
        analysisOfferLabelProblems({ NEXT_PUBLIC_ANALYSIS_OFFER_LABEL: label }),
        label,
      ).toEqual([]);
    }
    const result = runBuildCheck({
      ...completeLaunch,
      VERCEL_ENV: "production",
      NEXT_PUBLIC_ANALYSIS_OFFER_LABEL: "59 € / mois",
    });
    expect(result.status).toBe(0);
  });

  it("laisse passer un build de production complet", () => {
    const result = runBuildCheck({ ...completeLaunch, VERCEL_ENV: "production" });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
  });

  it("laisse passer un build de preview incomplet", () => {
    const result = runBuildCheck({ ...supabase, VERCEL_ENV: "preview" });
    expect(result.status).toBe(0);
  });

  it("transforme les erreurs en avertissements avec ALLOW_INCOMPLETE_LAUNCH_CONFIG=true", () => {
    const result = runBuildCheck({
      ...supabase,
      ...serverSecrets,
      VERCEL_ENV: "production",
      SITE_URL: "https://immojudis.com",
      ALLOW_INCOMPLETE_LAUNCH_CONFIG: "true",
    });
    expect(result.status).toBe(0);
    // console.warn écrit sur stderr : l'avertissement est visible, sans message de blocage.
    expect(result.stderr).toContain("ATTENTION : ALLOW_INCOMPLETE_LAUNCH_CONFIG=true");
    expect(result.stderr).not.toContain("bloqué");
    // Seule la valeur exacte « true » ouvre l'échappatoire.
    const refused = runBuildCheck({
      ...supabase,
      VERCEL_ENV: "production",
      SITE_URL: "https://immojudis.com",
      ALLOW_INCOMPLETE_LAUNCH_CONFIG: "yes",
    });
    expect(refused.status).toBe(1);
  });

  it("l'échappatoire ne couvre pas l'absence d'origine canonique", () => {
    const outcome = evaluateProductionLaunchConfig({
      ...supabase,
      VERCEL_ENV: "production",
      ALLOW_INCOMPLETE_LAUNCH_CONFIG: "true",
    });
    expect(outcome.exitCode).toBe(1);
    const text = outcome.errors.join("\n");
    expect(text).toContain("origine canonique");
    expect(text).toContain("ne peut pas être contournée");
  });

  it("l'échappatoire affiche chaque problème en avertissement", () => {
    const outcome = evaluateProductionLaunchConfig({
      ...supabase,
      ...serverSecrets,
      VERCEL_ENV: "production",
      SITE_URL: "https://immojudis.com",
      ALLOW_INCOMPLETE_LAUNCH_CONFIG: "true",
    });
    expect(outcome.exitCode).toBe(0);
    expect(outcome.errors).toEqual([]);
    const text = outcome.warnings.join("\n");
    expect(text).toContain("ATTENTION");
    expect(text).toContain("NEXT_PUBLIC_LEGAL_ENTITY_NAME");
    expect(text).toContain("ADMIN_MFA_REQUIRED");
  });

  it("avertit, sans jamais bloquer, d'une valeur inconnue de SALE_REMINDERS_MODE", () => {
    const production = { ...completeLaunch, VERCEL_ENV: "production" };
    for (const SALE_REMINDERS_MODE of [undefined, "", "off", "internal", " ON "]) {
      expect(
        evaluateProductionLaunchConfig({ ...production, SALE_REMINDERS_MODE }),
        String(SALE_REMINDERS_MODE),
      ).toEqual({ exitCode: 0, errors: [], warnings: [] });
    }
    const outcome = evaluateProductionLaunchConfig({ ...production, SALE_REMINDERS_MODE: "oui" });
    expect(outcome.exitCode).toBe(0);
    expect(outcome.errors).toEqual([]);
    expect(outcome.warnings.join("\n")).toContain("SALE_REMINDERS_MODE vaut « oui »");
  });

  it("l'échappatoire ne change rien quand la configuration est complète", () => {
    expect(
      evaluateProductionLaunchConfig({
        ...completeLaunch,
        VERCEL_ENV: "production",
        ALLOW_INCOMPLETE_LAUNCH_CONFIG: "true",
      }),
    ).toEqual({ exitCode: 0, errors: [], warnings: [] });
  });
});

describe("verify-production-env.mjs", () => {
  it("n'accepte plus VERCEL_URL comme origine canonique", () => {
    const run = (extra) =>
      spawnSync(process.execPath, [resolve(scriptsDir, "verify-production-env.mjs")], {
        cwd: emptyCwd,
        env: {
          PATH: process.env.PATH,
          ...supabase,
          SUPABASE_SECRET_KEY: "sb_secret_test",
          SUPABASE_DB_URL: "postgres://localhost/postgres",
          CRON_SECRET: "cron",
          NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN: "pk.abc.def",
          ...extra,
        },
        encoding: "utf8",
      });

    const vercelOnly = run({ VERCEL_URL: "immojudis-abc123.vercel.app" });
    expect(vercelOnly.status).toBe(1);
    expect(vercelOnly.stderr).toContain("Canonical site URL");

    expect(run({ SITE_URL: "https://immojudis.com" }).status).toBe(0);
  });
});

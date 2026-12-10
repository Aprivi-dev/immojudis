import { afterEach, describe, expect, it, vi } from "vitest";
import { firstFilled, positiveInteger, publicEnv, serverEnv } from "@/lib/env";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("firstFilled", () => {
  it("returns the first non-blank value, trimmed", () => {
    expect(firstFilled(undefined, "   ", "\t", " b ", "c")).toBe("b");
    expect(firstFilled(undefined, "")).toBeUndefined();
    expect(firstFilled()).toBeUndefined();
  });
});

describe("publicEnv", () => {
  it("reads the canonical NEXT_PUBLIC names", () => {
    expect(
      publicEnv({
        NEXT_PUBLIC_SUPABASE_URL: " https://x.supabase.co ",
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "pub",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
      }),
    ).toEqual({ supabaseUrl: "https://x.supabase.co", supabasePublishableKey: "pub" });
  });

  it("falls back to the legacy anon key, and ignores blank values", () => {
    expect(
      publicEnv({
        NEXT_PUBLIC_SUPABASE_URL: "  ",
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
      }),
    ).toEqual({ supabaseUrl: undefined, supabasePublishableKey: "anon" });
  });

  it("never reads server-only or VITE_ names in browser code", () => {
    expect(
      publicEnv({
        SUPABASE_URL: "https://server.example",
        SUPABASE_SERVICE_ROLE_KEY: "secret",
        VITE_SUPABASE_URL: "https://vite.example",
        VITE_SUPABASE_PUBLISHABLE_KEY: "vite-key",
      }),
    ).toEqual({ supabaseUrl: undefined, supabasePublishableKey: undefined });
  });

  it("reads process.env statically when no source is given", () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://proc.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "proc-key");
    expect(publicEnv()).toEqual({
      supabaseUrl: "https://proc.supabase.co",
      supabasePublishableKey: "proc-key",
    });
  });
});

describe("serverEnv supabase chains", () => {
  it("keeps the historical order of the anonymous server client", () => {
    expect(
      serverEnv({
        NEXT_PUBLIC_SUPABASE_URL: "https://public.example",
        SUPABASE_URL: "https://server.example",
        VITE_SUPABASE_URL: "https://vite.example",
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "pub",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
        VITE_SUPABASE_PUBLISHABLE_KEY: "vite",
      }).supabase,
    ).toMatchObject({ publicUrl: "https://public.example", publishableKey: "pub" });

    expect(serverEnv({ SUPABASE_URL: "https://server.example" }).supabase.publicUrl).toBe(
      "https://server.example",
    );
    expect(serverEnv({ NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon" }).supabase.publishableKey).toBe(
      "anon",
    );
  });

  it("prefers SUPABASE_URL for the service-role client", () => {
    const supabase = serverEnv({
      SUPABASE_URL: "https://server.example",
      NEXT_PUBLIC_SUPABASE_URL: "https://public.example",
      SUPABASE_SECRET_KEY: "secret",
    }).supabase;
    expect(supabase.adminUrl).toBe("https://server.example");
    expect(supabase.serviceRoleKey).toBe("secret");
    expect(
      serverEnv({ SUPABASE_SERVICE_ROLE_KEY: "legacy", SUPABASE_SECRET_KEY: "new" }).supabase
        .serviceRoleKey,
    ).toBe("legacy");
  });

  it("keeps the deprecated VITE_ variables as the last fallback (production still uses them)", () => {
    const supabase = serverEnv({
      VITE_SUPABASE_URL: "https://vite.supabase.co",
      VITE_SUPABASE_PUBLISHABLE_KEY: "vite-key",
    }).supabase;
    expect(supabase.publicUrl).toBe("https://vite.supabase.co");
    expect(supabase.adminUrl).toBe("https://vite.supabase.co");
    expect(supabase.publishableKey).toBe("vite-key");
  });

  it("falls back to the database URL aliases in order", () => {
    expect(
      serverEnv({ POSTGRES_URL: "c", POSTGRES_URL_NON_POOLING: "b" }).supabase.databaseUrl,
    ).toBe("b");
    expect(serverEnv({ SUPABASE_DB_URL: " a ", POSTGRES_URL: "c" }).supabase.databaseUrl).toBe("a");
    expect(serverEnv({}).supabase.databaseUrl).toBeUndefined();
  });

  it("reads process.env when no source is given", () => {
    vi.stubEnv("SUPABASE_URL", "https://proc-server.example");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "proc-secret");
    const supabase = serverEnv().supabase;
    expect(supabase.adminUrl).toBe("https://proc-server.example");
    expect(supabase.serviceRoleKey).toBe("proc-secret");
  });
});

describe("serverEnv pipeline, alerts and email", () => {
  it("applies the pipeline defaults and the token fallback order", () => {
    expect(serverEnv({}).pipeline).toEqual({
      githubToken: undefined,
      repository: "Aprivi-dev/immojudis",
      workflow: "data-pipeline.yml",
      ref: "main",
      webhookUrl: undefined,
      webhookSecret: undefined,
    });
    expect(
      serverEnv({
        GITHUB_ACTIONS_DISPATCH_TOKEN: "third",
        IMMOJUDIS_GITHUB_ACTIONS_TOKEN: "second",
        GITHUB_SCROLL_REPOSITORY: "org/repo",
        GITHUB_SCROLL_WORKFLOW: "wf.yml",
        GITHUB_SCROLL_REF: "release",
        IMMOJUDIS_SCROLL_WEBHOOK_URL: "https://hook.example",
        SCROLL_WEBHOOK_SECRET: "s",
      }).pipeline,
    ).toEqual({
      githubToken: "second",
      repository: "org/repo",
      workflow: "wf.yml",
      ref: "release",
      webhookUrl: "https://hook.example",
      webhookSecret: "s",
    });
  });

  it("falls back from the operational alert variables to the pipeline ones", () => {
    expect(
      serverEnv({ GITHUB_SCROLL_REPOSITORY: "org/pipeline", GITHUB_SCROLL_REF: "dev" }).alerts,
    ).toMatchObject({
      githubRepository: "org/pipeline",
      githubWorkflow: "operational-alert.yml",
      githubRef: "dev",
      environment: "unknown",
    });
    expect(
      serverEnv({
        OPERATIONS_ALERT_GITHUB_REPOSITORY: "org/alerts",
        GITHUB_SCROLL_REPOSITORY: "org/pipeline",
        OPERATIONS_ALERT_GITHUB_REF: "alert-ref",
        VERCEL_ENV: "preview",
        NODE_ENV: "production",
      }).alerts,
    ).toMatchObject({
      githubRepository: "org/alerts",
      githubRef: "alert-ref",
      environment: "preview",
    });
  });

  it("reads the email sender with its RESEND_FROM_EMAIL fallback", () => {
    expect(serverEnv({ RESEND_API_KEY: " re_x ", RESEND_FROM_EMAIL: "from@x.test" }).email).toEqual(
      { resendApiKey: "re_x", from: "from@x.test" },
    );
    expect(
      serverEnv({ ALERT_EMAIL_FROM: "alert@x.test", RESEND_FROM_EMAIL: "from@x.test" }).email.from,
    ).toBe("alert@x.test");
  });

  it("reads SALE_REMINDERS_MODE through the shared configuration, trimmed and blank as unset", () => {
    expect(serverEnv({ SALE_REMINDERS_MODE: " internal " }).saleReminders.mode).toBe("internal");
    expect(serverEnv({ SALE_REMINDERS_MODE: "  " }).saleReminders.mode).toBeUndefined();
    expect(serverEnv({}).saleReminders.mode).toBeUndefined();
  });

  it("reads PEPITE_RULE_V2_ENABLED and SALE_FLOOD_RISK_BATCH_LIMIT through the shared configuration, trimmed and blank as unset", () => {
    expect(serverEnv({ PEPITE_RULE_V2_ENABLED: " true " }).pepiteRule.v2Enabled).toBe("true");
    expect(serverEnv({ PEPITE_RULE_V2_ENABLED: "  " }).pepiteRule.v2Enabled).toBeUndefined();
    expect(serverEnv({}).pepiteRule.v2Enabled).toBeUndefined();
    expect(serverEnv({ SALE_FLOOD_RISK_BATCH_LIMIT: " 120 " }).batchLimits.saleFloodRisk).toBe(120);
    expect(
      serverEnv({ SALE_FLOOD_RISK_BATCH_LIMIT: "" }).batchLimits.saleFloodRisk,
    ).toBeUndefined();
    expect(serverEnv({ SALE_FLOOD_RISK_RUNNER: " vercel " }).saleFloodRisk.runner).toBe("vercel");
    expect(serverEnv({}).saleFloodRisk.runner).toBeUndefined();
  });

  it("keeps CEILING_FEE_REGIMES_OPEN absent and empty apart, unlike every other variable", () => {
    // Absente : tous les régimes de frais sont ouverts. Vide : arrêt d'urgence, seul le tribunal reste.
    expect(serverEnv({}).ceilingFeeRegimes.open).toBeUndefined();
    expect(serverEnv({ CEILING_FEE_REGIMES_OPEN: "" }).ceilingFeeRegimes.open).toBe("");
    expect(serverEnv({ CEILING_FEE_REGIMES_OPEN: "notary_online" }).ceilingFeeRegimes.open).toBe(
      "notary_online",
    );
    // Les autres variables, elles, traitent le vide comme l'absence.
    expect(serverEnv({ PEPITE_RULE_V2_ENABLED: "" }).pepiteRule.v2Enabled).toBeUndefined();
  });

  it("reads ALERT_RENT_BASIS_SWITCH_AT through the shared configuration, blank as unset", () => {
    expect(
      serverEnv({ ALERT_RENT_BASIS_SWITCH_AT: " 2026-11-10T08:00:00Z " }).alertRentBasis,
    ).toEqual({ switchAt: "2026-11-10T08:00:00Z" });
    expect(serverEnv({ ALERT_RENT_BASIS_SWITCH_AT: "  " }).alertRentBasis.switchAt).toBeUndefined();
    expect(serverEnv({}).alertRentBasis.switchAt).toBeUndefined();
  });

  it("reads ALERT_DPE_CLASS_SWITCH_AT through the shared configuration, blank as unset", () => {
    expect(
      serverEnv({ ALERT_DPE_CLASS_SWITCH_AT: " 2026-12-11T08:00:00Z " }).alertDpeClass,
    ).toEqual({ switchAt: "2026-12-11T08:00:00Z" });
    expect(serverEnv({ ALERT_DPE_CLASS_SWITCH_AT: "  " }).alertDpeClass.switchAt).toBeUndefined();
    expect(serverEnv({}).alertDpeClass.switchAt).toBeUndefined();
  });

  it("reads WEEKLY_DIGEST_MODE and SALE_RESULTS_MODE through the shared configuration, trimmed and blank as unset", () => {
    expect(serverEnv({ WEEKLY_DIGEST_MODE: " internal " }).weeklyDigest.mode).toBe("internal");
    expect(serverEnv({ WEEKLY_DIGEST_MODE: "  " }).weeklyDigest.mode).toBeUndefined();
    expect(serverEnv({}).weeklyDigest.mode).toBeUndefined();
    expect(serverEnv({ SALE_RESULTS_MODE: " on " }).saleResults.mode).toBe("on");
    expect(serverEnv({ SALE_RESULTS_MODE: "" }).saleResults.mode).toBeUndefined();
    expect(serverEnv({}).saleResults.mode).toBeUndefined();
  });

  it("reads MARKETING_EMAILS_MODE through the shared configuration, trimmed and blank as unset", () => {
    expect(serverEnv({ MARKETING_EMAILS_MODE: " internal " }).marketingEmails.mode).toBe(
      "internal",
    );
    expect(serverEnv({ MARKETING_EMAILS_MODE: "  " }).marketingEmails.mode).toBeUndefined();
    expect(serverEnv({}).marketingEmails.mode).toBeUndefined();
  });

  it("reads REPLIES_REVIEW_DIGEST_MODE through the shared configuration, trimmed and blank as unset", () => {
    expect(serverEnv({ REPLIES_REVIEW_DIGEST_MODE: " preview " }).repliesReviewDigest.mode).toBe(
      "preview",
    );
    expect(
      serverEnv({ REPLIES_REVIEW_DIGEST_MODE: "  " }).repliesReviewDigest.mode,
    ).toBeUndefined();
    expect(serverEnv({}).repliesReviewDigest.mode).toBeUndefined();
  });

  it("reads ONBOARDING_EMAIL_MODE through the shared configuration, trimmed and blank as unset", () => {
    expect(serverEnv({ ONBOARDING_EMAIL_MODE: " internal " }).onboardingEmail.mode).toBe(
      "internal",
    );
    expect(serverEnv({ ONBOARDING_EMAIL_MODE: "  " }).onboardingEmail.mode).toBeUndefined();
    expect(serverEnv({}).onboardingEmail.mode).toBeUndefined();
  });

  it("reads TRIAL_END_EMAIL_MODE through the shared configuration, trimmed and blank as unset", () => {
    expect(serverEnv({ TRIAL_END_EMAIL_MODE: " internal " }).trialEndEmail.mode).toBe("internal");
    expect(serverEnv({ TRIAL_END_EMAIL_MODE: "  " }).trialEndEmail.mode).toBeUndefined();
    expect(serverEnv({}).trialEndEmail.mode).toBeUndefined();
  });

  it("treats whitespace-only secrets as unset", () => {
    const env = serverEnv({
      STRIPE_SECRET_KEY: "   ",
      STRIPE_WEBHOOK_SECRET: "\t",
      CRON_SECRET: "\n",
    });
    expect(env.stripe).toEqual({ secretKey: undefined, webhookSecret: undefined });
    expect(env.cronSecret).toBeUndefined();
  });

  it("reads PIPELINE_CALLBACK_SECRET trimmed, blank as unset", () => {
    expect(serverEnv({ PIPELINE_CALLBACK_SECRET: " abc " }).pipelineCallbackSecret).toBe("abc");
    expect(serverEnv({ PIPELINE_CALLBACK_SECRET: "  " }).pipelineCallbackSecret).toBeUndefined();
    expect(serverEnv({}).pipelineCallbackSecret).toBeUndefined();
  });

  it("reads every batch size as a positive integer, unset otherwise (the job keeps its own default)", () => {
    const limits = serverEnv({
      SALE_PEPITES_BATCH_LIMIT: "120",
      LISTING_COMPLETENESS_BATCH_LIMIT: " 80 ",
      VALUATION_PRECOMPUTE_BATCH_LIMIT: "40.9",
      ALERT_NOTIFICATION_CRON_LIMIT: "0",
      COMMERCIAL_CONFIRMATION_CRON_LIMIT: "-3",
      SALE_CHANGE_CRON_USER_LIMIT: "abc",
      SMART_ALERT_CRON_SALE_LIMIT: "  ",
    }).batchLimits;
    expect(limits).toEqual({
      saleFloodRisk: undefined,
      salePepites: 120,
      listingCompleteness: 80,
      valuationPrecompute: 40,
      alertNotifications: undefined,
      commercialConfirmations: undefined,
      saleChangeUsers: undefined,
      smartAlertSales: undefined,
    });
  });

  it("caps the operational alert delivery at 20 per pass, 10 by default", () => {
    expect(serverEnv({}).alerts.deliveryLimit).toBe(10);
    expect(serverEnv({ OPERATIONS_ALERT_DELIVERY_LIMIT: "5" }).alerts.deliveryLimit).toBe(5);
    expect(serverEnv({ OPERATIONS_ALERT_DELIVERY_LIMIT: "500" }).alerts.deliveryLimit).toBe(20);
    expect(serverEnv({ OPERATIONS_ALERT_DELIVERY_LIMIT: "x" }).alerts.deliveryLimit).toBe(10);
  });

  it("opens the adjudication price statistics only on the exact string true", () => {
    expect(
      serverEnv({ ADJUDICATION_PRICE_STATISTICS_ENABLED: "true" })
        .adjudicationPriceStatisticsEnabled,
    ).toBe(true);
    for (const value of ["TRUE", "1", "", " true", undefined]) {
      expect(
        serverEnv({ ADJUDICATION_PRICE_STATISTICS_ENABLED: value })
          .adjudicationPriceStatisticsEnabled,
      ).toBe(false);
    }
  });

  it("reads RATE_LIMIT_IP_SALT trimmed, blank as unset", () => {
    expect(serverEnv({ RATE_LIMIT_IP_SALT: " sel " }).rateLimitIpSalt).toBe("sel");
    expect(serverEnv({ RATE_LIMIT_IP_SALT: "  " }).rateLimitIpSalt).toBeUndefined();
  });

  it("picks the public origin in SITE_URL order, without VERCEL_URL in production", () => {
    expect(serverEnv({ APP_URL: "a.test", SITE_URL: " s.test " }).siteUrl).toBe("s.test");
    expect(serverEnv({ SITE_URL: " ", NEXT_PUBLIC_APP_URL: "n.test" }).siteUrl).toBe("n.test");
    expect(serverEnv({ VERCEL_URL: "x.vercel.app" }).siteUrl).toBe("x.vercel.app");
    expect(
      serverEnv({ VERCEL_ENV: "production", VERCEL_URL: "x.vercel.app" }).siteUrl,
    ).toBeUndefined();
  });

  it("reads the user-session publishable key with SUPABASE_PUBLISHABLE_KEY first", () => {
    expect(
      serverEnv({
        SUPABASE_PUBLISHABLE_KEY: " server ",
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "public",
      }).supabase.sessionPublishableKey,
    ).toBe("server");
    expect(
      serverEnv({ SUPABASE_PUBLISHABLE_KEY: "", NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon" }).supabase
        .sessionPublishableKey,
    ).toBe("anon");
  });
});

describe("positiveInteger", () => {
  it("reads a positive integer, rounded down and capped, and falls back otherwise", () => {
    expect(positiveInteger("12")).toBe(12);
    expect(positiveInteger("12.7")).toBe(12);
    expect(positiveInteger("0.5")).toBeUndefined();
    expect(positiveInteger("Infinity")).toBeUndefined();
    expect(positiveInteger(undefined, { fallback: 3 })).toBe(3);
    expect(positiveInteger("50", { fallback: 3, max: 20 })).toBe(20);
  });
});

describe("serverEnv: Stripe, contact form and adjudication-price build", () => {
  it("reads the Analyse Prices, the contact addresses and the pinned build, trimmed", () => {
    const env = serverEnv({
      STRIPE_ANALYSIS_PRICE_ID: " price_new ",
      STRIPE_ANALYSIS_LEGACY_PRICE_IDS: "price_old1, price_old2",
      CONTACT_EMAIL_TO: " equipe@immojudis.example ",
      CONTACT_EMAIL_FROM: "Immojudis <contact@immojudis.example>",
      ADJUDICATION_PRICE_STATISTICS_BUILD_ID: " 0f8fad5b-d9cb-469f-a165-70867728950e ",
    });
    expect(env.stripe.analysisPriceId).toBe("price_new");
    expect(env.stripe.legacyAnalysisPriceIds).toBe("price_old1, price_old2");
    expect(env.email.contactTo).toBe("equipe@immojudis.example");
    expect(env.email.contactFrom).toBe("Immojudis <contact@immojudis.example>");
    expect(env.adjudicationPriceStatisticsBuildId).toBe("0f8fad5b-d9cb-469f-a165-70867728950e");
  });

  it("treats a blank value as unset", () => {
    const env = serverEnv({ STRIPE_ANALYSIS_PRICE_ID: "  ", CONTACT_EMAIL_TO: "" });
    expect(env.stripe.analysisPriceId).toBeUndefined();
    expect(env.email.contactTo).toBeUndefined();
    expect(env.adjudicationPriceStatisticsBuildId).toBeUndefined();
  });
});

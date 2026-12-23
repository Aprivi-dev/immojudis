import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import type { Database } from "@/integrations/supabase/types";
import { NotFoundError } from "@/lib/api-errors";
import { getSale } from "@/lib/property-report/repository";
import { SharedReportUnavailableError } from "@/lib/property-report/share-unavailable";
import { reportSourceFingerprint } from "@/lib/property-report/source-integrity";
import {
  disablePropertyReportShare,
  enablePropertyReportShare,
  getSharedPropertyReport,
} from "@/lib/property-reports";

/** Partage d'un rapport de bout en bout sur la base locale rejouée depuis les migrations (CI). */
const describeLocal = process.env.IMMOJUDIS_LOCAL_INTEGRATION === "true" ? describe : describe.skip;
const PASSWORD = "local-integration-password-123!";
const LOCAL_HOSTS = ["127.0.0.1", "localhost"];

function localEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`The local integration needs ${name}.`);
  return value;
}

function localUrl(name: string): string {
  const value = localEnv(name);
  if (!LOCAL_HOSTS.includes(new URL(value).hostname)) {
    throw new Error(`The report share integration refuses a non-local ${name}.`);
  }
  return value;
}

const clientOptions = { auth: { persistSession: false, autoRefreshToken: false } };

describeLocal("property report share local integration", () => {
  let admin: SupabaseAuthContext["supabase"];
  let owner: SupabaseAuthContext;
  let stranger: SupabaseAuthContext;
  const saleId = randomUUID();
  let reportId: string;

  const share = async () => {
    const { share: created } = await enablePropertyReportShare({ auth: owner, reportId });
    if (!created.token) throw new Error("The share returned no token.");
    return created.token;
  };
  const open = (token: string) => getSharedPropertyReport({ token });

  /** Un compte connecté, avec sa propre session : ses lectures passent par les politiques de la base. */
  async function signedInAccount(
    database: ReturnType<typeof postgres>,
  ): Promise<SupabaseAuthContext> {
    const email = `report-share-${randomUUID()}@example.test`;
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password: PASSWORD,
      email_confirm: true,
      user_metadata: { first_name: "Test", last_name: "Integration" },
    });
    if (error || !data.user) throw error ?? new Error("Local user was not created.");
    const userId = data.user.id;
    // L'offre ne s'accorde pas par l'API : le compte de test passe par le propriétaire de la base locale.
    await database`
      insert into public.user_profiles (user_id, email, account_tier)
      values (${userId}, ${email}, 'premium')
      on conflict (user_id) do update set account_tier = 'premium'
    `;
    const supabase = createClient<Database>(
      localUrl("SUPABASE_URL"),
      localEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"),
      clientOptions,
    );
    const { error: signInError } = await supabase.auth.signInWithPassword({
      email,
      password: PASSWORD,
    });
    if (signInError) throw signInError;
    return {
      supabase,
      userId,
      claims: { sub: userId } as SupabaseAuthContext["claims"],
      accountTier: "premium",
      userRole: "user",
      isAdmin: false,
    };
  }

  beforeAll(async () => {
    admin = createClient<Database>(
      localUrl("SUPABASE_URL"),
      localEnv("SUPABASE_SERVICE_ROLE_KEY"),
      clientOptions,
    );
    const database = postgres(localUrl("SUPABASE_DB_URL"), { max: 1 });
    try {
      owner = await signedInAccount(database);
      stranger = await signedInAccount(database);
    } finally {
      await database.end();
    }

    const { error: saleError } = await admin.from("auction_sales").insert({
      id: saleId,
      source_name: "local-report-share-integration",
      source_url: `https://example.test/local-report-share/${saleId}`,
      title: "Local report share fixture",
      city: "Bordeaux",
      status: "upcoming",
      sale_date: new Date(Date.now() + 30 * 24 * 60 * 60_000).toISOString(),
      raw_payload: { integration: true },
    });
    if (saleError) throw saleError;

    const sale = await getSale(owner.supabase, saleId);
    const { data: report, error: reportError } = await admin
      .from("saved_property_reports")
      .insert({
        user_id: owner.userId,
        sale_id: saleId,
        report_snapshot: {
          plan: "analyse",
          sourceFingerprint: reportSourceFingerprint(sale),
          sale: {},
          analysis: {},
        },
      })
      .select("id")
      .single();
    if (reportError) throw reportError;
    reportId = report.id;
  }, 30_000);

  afterAll(async () => {
    if (!admin) return;
    await admin.from("auction_sales").delete().eq("id", saleId);
    for (const account of [owner, stranger]) {
      if (account) await admin.auth.admin.deleteUser(account.userId);
    }
  }, 30_000);

  it("opens the link by its token, and only the latest link once renewed", async () => {
    const first = await share();
    expect((await open(first)).viewCount).toBe(1);

    const second = await share();
    await expect(open(first)).rejects.toBeInstanceOf(NotFoundError);
    expect((await open(second)).viewCount).toBe(2);
  });

  it("refuses to let another account disable the link, then closes it for its owner", async () => {
    const token = await share();
    await expect(disablePropertyReportShare({ auth: stranger, reportId })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(open(token)).resolves.toBeTruthy();

    expect((await disablePropertyReportShare({ auth: owner, reportId })).share.enabled).toBe(false);
    const closed = await open(token).catch((error: unknown) => error);
    expect(closed).toBeInstanceOf(NotFoundError);
    expect(closed).not.toBeInstanceOf(SharedReportUnavailableError);
  });

  it("says that the link has expired once its date has passed", async () => {
    const token = await share();
    const { error } = await admin
      .from("saved_property_reports")
      // La base refuse une échéance antérieure au partage : le partage recule avec elle.
      .update({
        shared_at: new Date(Date.now() - 120_000).toISOString(),
        share_expires_at: new Date(Date.now() - 60_000).toISOString(),
      })
      .eq("id", reportId);
    if (error) throw error;

    await expect(open(token)).rejects.toMatchObject({
      name: "SharedReportUnavailableError",
      reason: "expired",
    });
  });
});

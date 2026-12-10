import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RateLimitError } from "@/lib/api-errors";
import { classifyApiError, rateLimitResponse } from "@/lib/api-observability";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), record: vi.fn(), from: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: mocks.rpc, from: mocks.from },
}));
vi.mock("@/lib/account-product-events.server", () => ({
  recordAccountProductEvent: mocks.record,
}));

import {
  enforceDailyOperationLimits,
  enforceGlobalRateLimit,
  refundDailyOperation,
} from "./rate-limit";
import {
  DAILY_LIMIT_MESSAGE,
  DAILY_OPERATION_LIMITS,
  DAILY_WINDOW_SECONDS,
  DATA_REFRESH_GLOBAL_DAILY_LIMIT,
  DATA_REFRESH_IP_DAILY_LIMIT,
  DATA_REFRESH_LAUNCH_OFFER_DAILY_LIMIT,
} from "./rate-limit-policies";

/** Début (ISO) de la fenêtre du jour, calculé comme les fonctions SQL du limiteur. */
const today = () =>
  new Date(
    Math.floor(Date.now() / 1000 / DAILY_WINDOW_SECONDS) * DAILY_WINDOW_SECONDS * 1000,
  ).toISOString();

type RpcArgs = {
  p_bucket_key: string;
  p_limit?: number;
  p_user_id?: string;
  p_ip_hash?: string;
  p_window_seconds: number;
  p_window_started_at?: string;
};

/**
 * Compteurs à fenêtre fixe des RPC du limiteur, comme les fonctions SQL : `consume_*` ajoute un appel
 * (la ligne naît à 1) ; `refund_rate_limit_unit` en rend un, supprime la ligne à 1 (la base refuse un
 * compteur à 0), et rend `false` sans ligne. Aucune table n'est lue ni écrite directement.
 */
function installCounter() {
  const counts = new Map<string, number>();
  mocks.rpc.mockImplementation(async (name: string, args: RpcArgs) => {
    const table = args.p_user_id ? "consume_api_rate_limit" : "consume_ip_rate_limit";
    const key = `${table}:${args.p_user_id ?? args.p_ip_hash}:${args.p_bucket_key}`;
    if (name === "refund_rate_limit_unit") {
      expect(args.p_window_started_at).toBe(today());
      expect(args.p_window_seconds).toBe(DAILY_WINDOW_SECONDS);
      const count = counts.get(key);
      if (count === undefined) return { data: false, error: null };
      if (count === 1) counts.delete(key);
      else counts.set(key, count - 1);
      return { data: true, error: null };
    }
    const next = (counts.get(key) ?? 0) + 1;
    if (next > (args.p_limit ?? 0)) {
      return { data: null, error: { message: "Rate limit exceeded." } };
    }
    counts.set(key, next);
    return { data: next, error: null };
  });
  return counts;
}

/** Arguments des appels à `refund_rate_limit_unit`. */
const refundCalls = () =>
  mocks.rpc.mock.calls
    .filter(([name]) => name === "refund_rate_limit_unit")
    .map(([, args]) => args as RpcArgs);

/** Lignes `daily_refund_failure` écrites au journal. */
const refundFailureLogs = () =>
  vi
    .mocked(console.error)
    .mock.calls.map(([line]) => String(line))
    .filter((line) => line.includes('"daily_refund_failure"'));

const requestFrom = (ip: string) =>
  new Request("https://immojudis.com/api/x", { headers: { "x-real-ip": ip } });

describe("plafonds journaliers des opérations coûteuses", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.record.mockResolvedValue(true);
  });

  it("arrête un compte à son plafond journalier, avec le message quotidien et un 429", async () => {
    installCounter();
    const { perUser } = DAILY_OPERATION_LIMITS.propertyReportCreate;
    const request = requestFrom("198.51.100.1");
    for (let call = 0; call < perUser; call += 1) {
      await enforceDailyOperationLimits({
        request,
        userId: "user-1",
        operation: "propertyReportCreate",
      });
    }
    const failure = await enforceDailyOperationLimits({
      request,
      userId: "user-1",
      operation: "propertyReportCreate",
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(RateLimitError);
    // Mesure par compte : un seul événement, au moment où le plafond est atteint.
    expect(mocks.record).toHaveBeenCalledTimes(1);
    expect(mocks.record).toHaveBeenCalledWith("user-1", {
      type: "quota_reached",
      quota: "daily_account",
    });
    const error = failure as RateLimitError;
    expect(error.publicMessage).toBe("Limite quotidienne atteinte, réessayez demain.");
    expect(error.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(error.retryAfterSeconds).toBeLessThanOrEqual(DAILY_WINDOW_SECONDS);
    // Rendu au client : 429 et message français sobre, pas le « Trop de demandes. » générique.
    expect(classifyApiError(error, { fallbackMessage: "x" })).toMatchObject({
      status: 429,
      code: "RATE_LIMITED",
      message: DAILY_LIMIT_MESSAGE,
    });
  });

  it("empêche 50 comptes d'une même adresse de multiplier le plafond d'un compte", async () => {
    installCounter();
    const { perIp } = DAILY_OPERATION_LIMITS.propertyReportPdf;
    const request = requestFrom("198.51.100.2");
    let admitted = 0;
    let refused: unknown = null;
    for (let account = 0; account < 50 && !refused; account += 1) {
      for (let call = 0; call < 4 && !refused; call += 1) {
        try {
          await enforceDailyOperationLimits({
            request,
            userId: `user-${account}`,
            operation: "propertyReportPdf",
          });
          admitted += 1;
        } catch (error) {
          refused = error;
        }
      }
    }
    expect(admitted).toBe(perIp);
    expect(refused).toBeInstanceOf(RateLimitError);
    // Le plafond de l'adresse n'est pas celui du compte : il se mesure à part.
    expect(mocks.record).toHaveBeenCalledTimes(1);
    expect(mocks.record).toHaveBeenCalledWith(expect.any(String), {
      type: "quota_reached",
      quota: "daily_shared",
    });
    expect((refused as RateLimitError).publicMessage).toBe(DAILY_LIMIT_MESSAGE);
    // Une autre adresse n'est pas gênée.
    await expect(
      enforceDailyOperationLimits({
        request: requestFrom("198.51.100.3"),
        userId: "other-user",
        operation: "propertyReportPdf",
      }),
    ).resolves.toBeDefined();
  });

  it("coupe tout le site au disjoncteur global, même depuis des adresses et des comptes différents", async () => {
    installCounter();
    const { global } = DAILY_OPERATION_LIMITS.landReport;
    for (let call = 0; call < global; call += 1) {
      await enforceDailyOperationLimits({
        request: requestFrom(`203.0.113.${call % 250}.${Math.floor(call / 250)}`),
        userId: `user-${call}`,
        operation: "landReport",
      });
    }
    await expect(
      enforceDailyOperationLimits({
        request: requestFrom("192.0.2.77"),
        userId: "brand-new-user",
        operation: "landReport",
      }),
    ).rejects.toMatchObject({ name: "RateLimitError", publicMessage: DAILY_LIMIT_MESSAGE });
    expect(mocks.record).toHaveBeenLastCalledWith("brand-new-user", {
      type: "quota_reached",
      quota: "daily_shared",
    });
  });

  it("garde un compteur global par opération et le tient en base avec une empreinte fixe", async () => {
    installCounter();
    await enforceDailyOperationLimits({
      request: requestFrom("198.51.100.4"),
      userId: "user-1",
      operation: "environmentContext",
    });
    const calls = mocks.rpc.mock.calls.map(([name, args]) => ({ name, ...args }));
    expect(calls.map((call) => call.p_bucket_key)).toEqual([
      "daily.environmentContext",
      "daily.environmentContext",
      "global.daily.environmentContext",
    ]);
    expect(calls[2].name).toBe("consume_ip_rate_limit");
    expect(calls[2].p_ip_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(calls[2].p_window_seconds).toBe(DAILY_WINDOW_SECONDS);
    expect(calls[2].p_limit).toBe(DAILY_OPERATION_LIMITS.environmentContext.global);
  });

  it("ne consomme ni l'adresse ni le disjoncteur global d'un compte déjà au plafond", async () => {
    installCounter();
    const { perUser } = DAILY_OPERATION_LIMITS.propertyReportCreate;
    const request = requestFrom("198.51.100.5");
    for (let call = 0; call < perUser; call += 1) {
      await enforceDailyOperationLimits({
        request,
        userId: "greedy",
        operation: "propertyReportCreate",
      });
    }
    mocks.rpc.mockClear();
    await expect(
      enforceDailyOperationLimits({ request, userId: "greedy", operation: "propertyReportCreate" }),
    ).rejects.toBeInstanceOf(RateLimitError);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it("passe par le compteur de l'offre de lancement, avant le compteur global, pour ces comptes seuls", async () => {
    installCounter();
    await enforceDailyOperationLimits({
      request: requestFrom("198.51.100.8"),
      userId: "launch-user",
      operation: "apiKeyCreate",
      launchOffer: true,
    });
    await enforceDailyOperationLimits({
      request: requestFrom("198.51.100.9"),
      userId: "subscriber",
      operation: "apiKeyCreate",
    });
    const keys = mocks.rpc.mock.calls.map(([, args]) => args.p_bucket_key);
    expect(keys).toEqual([
      "daily.apiKeyCreate",
      "daily.apiKeyCreate",
      "global.daily.apiKeyCreate.launch-offer",
      "global.daily.apiKeyCreate",
      "daily.apiKeyCreate",
      "daily.apiKeyCreate",
      "global.daily.apiKeyCreate",
    ]);
    const launchCall = mocks.rpc.mock.calls[2][1];
    expect(launchCall.p_limit).toBe(DAILY_OPERATION_LIMITS.apiKeyCreate.launchOfferGlobal);
  });

  it("les comptes de l'offre de lancement n'épuisent pas la réserve des abonnés et des administrateurs", async () => {
    installCounter();
    const { launchOfferGlobal, global } = DAILY_OPERATION_LIMITS.lawyerReferralCreate;
    let launchAdmitted = 0;
    let refused: unknown = null;
    for (let account = 0; account < global && !refused; account += 1) {
      try {
        await enforceDailyOperationLimits({
          request: requestFrom(`10.${Math.floor(account / 250)}.0.${account % 250}`),
          userId: `launch-${account}`,
          operation: "lawyerReferralCreate",
          launchOffer: true,
        });
        launchAdmitted += 1;
      } catch (error) {
        refused = error;
      }
    }
    // L'offre s'arrête à sa part, avec le message quotidien.
    expect(launchAdmitted).toBe(launchOfferGlobal);
    expect(refused).toBeInstanceOf(RateLimitError);
    expect((refused as RateLimitError).publicMessage).toBe(DAILY_LIMIT_MESSAGE);

    // Les abonnés et administrateurs disposent du reste du plafond global.
    let reserveAdmitted = 0;
    for (let account = 0; account < global; account += 1) {
      try {
        await enforceDailyOperationLimits({
          request: requestFrom(`172.16.${Math.floor(account / 250)}.${account % 250}`),
          userId: `subscriber-${account}`,
          operation: "lawyerReferralCreate",
        });
        reserveAdmitted += 1;
      } catch {
        break;
      }
    }
    expect(reserveAdmitted).toBe(global - launchOfferGlobal);
  });

  it("échoue fermé quand le compteur global est indisponible (contrairement au limiteur par adresse)", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "connection refused" } });
    await expect(
      enforceGlobalRateLimit({ bucketKey: "k", limit: 5, windowSeconds: 60 }),
    ).rejects.toThrow("connection refused");
  });

  it("fait passer le message public dans la réponse 429 des routes qui répondent à la main", async () => {
    const response = rateLimitResponse(new RateLimitError(undefined, 30, DAILY_LIMIT_MESSAGE));
    expect(response.status).toBe(429);
    await expect(response.json()).resolves.toMatchObject({ error: DAILY_LIMIT_MESSAGE });
    const generic = rateLimitResponse(new RateLimitError());
    await expect(generic.json()).resolves.toMatchObject({ error: "Trop de demandes." });
  });
});

describe("rendu d'un appel compté (refundDailyOperation)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.record.mockResolvedValue(true);
  });

  const call = (launchOffer = false) =>
    enforceDailyOperationLimits({
      request: requestFrom("198.51.100.9"),
      userId: "user-1",
      operation: "listingGaps",
      launchOffer,
    });

  it("rend l'appel dans chaque seau compté : compte, adresse, offre de lancement et global", async () => {
    const counts = installCounter();
    await call(true);
    const charge = await call(true);
    expect([...counts.values()]).toEqual([2, 2, 2, 2]);

    await refundDailyOperation(charge);
    expect([...counts.values()]).toEqual([1, 1, 1, 1]);
    expect(console.error).not.toHaveBeenCalled();
  });

  it("rend un compteur à 1 en supprimant sa ligne, et le décompte suivant la recrée à 1", async () => {
    // Le premier appel du jour : la base refuse un compteur à 0 (check request_count > 0).
    const counts = installCounter();
    const charge = await call();
    expect([...counts.values()]).toEqual([1, 1, 1]);

    await refundDailyOperation(charge);
    expect(counts.size).toBe(0);
    expect(console.error).not.toHaveBeenCalled();

    await call();
    expect([...counts.values()]).toEqual([1, 1, 1]);
  });

  it("un appel qui aboutit reste compté : le plafond arrête toujours au même nombre d'appels", async () => {
    installCounter();
    const { perUser } = DAILY_OPERATION_LIMITS.listingGaps;
    // Des appels rendus (le fournisseur n'a rien produit) ne comptent pas…
    for (let call_ = 0; call_ < 5; call_ += 1) await refundDailyOperation(await call());
    // … ceux qui aboutissent comptent tous.
    for (let call_ = 0; call_ < perUser; call_ += 1) await call();
    await expect(call()).rejects.toBeInstanceOf(RateLimitError);
  });

  it("rend chaque seau par la fonction SQL atomique, sur la fenêtre du décompte, sans écrire dans les tables", async () => {
    // La fonction prend le verrou du décompte : un appel compté entre-temps n'est jamais effacé
    // (supabase/tests/933_rate_limit_refund.sql).
    installCounter();
    const charge = await call(true);
    mocks.rpc.mockClear();

    await refundDailyOperation(charge);
    const window = { p_window_seconds: DAILY_WINDOW_SECONDS, p_window_started_at: today() };
    expect(refundCalls()).toEqual([
      { p_bucket_key: "daily.listingGaps", p_user_id: "user-1", ...window },
      {
        p_bucket_key: "daily.listingGaps",
        p_ip_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
        ...window,
      },
      {
        p_bucket_key: "global.daily.listingGaps.launch-offer",
        p_ip_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
        ...window,
      },
      {
        p_bucket_key: "global.daily.listingGaps",
        p_ip_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
        ...window,
      },
    ]);
    expect(mocks.rpc).toHaveBeenCalledTimes(4);
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("laisse compté ce qu'il n'y a pas à rendre, ou ce qu'il ne peut pas rendre, sans lever", async () => {
    // Sans ligne (purgée, ou déjà rendue), la fonction rend faux et n'écrit rien. La base n'a jamais
    // de compteur à 0 (check request_count > 0) : la base simulée non plus.
    const counts = installCounter();
    const charge = await call();
    counts.clear();
    await refundDailyOperation(charge);
    expect(counts.size).toBe(0);
    expect(refundFailureLogs()).toHaveLength(1);
    expect(JSON.parse(refundFailureLogs()[0])).toMatchObject({
      bucket: "daily.listingGaps",
      failures: [
        { counter: "account", reason: "nothing_to_refund", code: null },
        { counter: "shared", reason: "nothing_to_refund", code: null },
        { counter: "shared", reason: "nothing_to_refund", code: null },
      ],
    });

    vi.mocked(console.error).mockClear();
    mocks.rpc.mockRejectedValue(new Error("connection refused"));
    await expect(refundDailyOperation(charge)).resolves.toBeUndefined();
    expect(refundFailureLogs()).toHaveLength(1);
    expect(refundFailureLogs()[0]).toContain('"reason":"exception"');
    expect(refundFailureLogs()[0]).not.toContain("connection refused");
  });

  it("migration non appliquée : la fonction est absente, l'appel reste compté, une ligne de journal", async () => {
    const counts = installCounter();
    const charge = await call();
    const consume = mocks.rpc.getMockImplementation();
    mocks.rpc.mockImplementation(async (name: string, args: RpcArgs) =>
      name === "refund_rate_limit_unit"
        ? {
            data: null,
            error: {
              code: "PGRST202",
              message: "Could not find the function public.refund_rate_limit_unit",
              details: "Searched for the function with parameter p_user_id = user-1",
              hint: "Perhaps you meant to call public.consume_api_rate_limit",
            },
          }
        : consume?.(name, args),
    );

    await expect(refundDailyOperation(charge)).resolves.toBeUndefined();
    expect([...counts.values()]).toEqual([1, 1, 1]);
    expect(refundFailureLogs()).toHaveLength(1);
    expect(JSON.parse(refundFailureLogs()[0])).toEqual({
      scope: "rate-limit",
      event: "daily_refund_failure",
      bucket: "daily.listingGaps",
      failures: [
        { counter: "account", reason: "rpc_error", code: "PGRST202" },
        { counter: "shared", reason: "rpc_error", code: "PGRST202" },
        { counter: "shared", reason: "rpc_error", code: "PGRST202" },
      ],
    });
  });

  it("le journal d'un rendu manqué ne porte ni le compte, ni le détail de la base, ni l'empreinte du navigateur", async () => {
    installCounter();
    // Requête sans adresse : son seau porte l'empreinte des en-têtes du navigateur.
    const charge = await enforceDailyOperationLimits({
      request: new Request("https://immojudis.com/api/x", { headers: { "user-agent": "probe" } }),
      userId: "user-1",
      operation: "listingGaps",
    });
    expect(charge.buckets[0].bucketKey).toMatch(/^daily\.listingGaps\.unknown\.[0-9a-f]{16}$/);
    mocks.rpc.mockResolvedValue({
      data: null,
      error: {
        code: "23514",
        message: 'new row violates check constraint "request_count_positive"',
        details: "Failing row contains (user-1, daily.listingGaps, 0).",
        hint: "user-1",
      },
    });

    await refundDailyOperation(charge);
    const [line] = refundFailureLogs();
    expect(line).toContain('"code":"23514"');
    expect(line).not.toContain("user-1");
    expect(line).not.toContain("Failing row");
    expect(line).not.toContain("check constraint");
    expect(line).not.toContain(".unknown.");
    expect(line).not.toContain("global.");
    expect(line).not.toContain("[object Object]");
  });

  it("ne rend rien à l'adresse quand son limiteur a échoué ouvert (rien n'y a été compté)", async () => {
    const counts = installCounter();
    const rpc = mocks.rpc.getMockImplementation();
    mocks.rpc.mockImplementation(async (name: string, args: RpcArgs) =>
      name === "consume_ip_rate_limit" && args.p_bucket_key === "daily.listingGaps"
        ? { data: null, error: { message: "database unavailable" } }
        : rpc?.(name, args),
    );
    const charge = await call();
    expect(charge.buckets.map((bucket) => bucket.bucketKey)).toEqual(["global.daily.listingGaps"]);
    await refundDailyOperation(charge);
    expect(counts.size).toBe(0);
    expect(refundCalls().map((args) => args.p_bucket_key)).toEqual([
      "daily.listingGaps",
      "global.daily.listingGaps",
    ]);
  });
});

describe("seuils des plafonds journaliers", () => {
  it("restent cohérents : compte < adresse < site, et l'adresse laisse place à plusieurs comptes", () => {
    for (const limits of Object.values(DAILY_OPERATION_LIMITS)) {
      expect(limits.perUser).toBeGreaterThan(0);
      expect(limits.perIp).toBeGreaterThan(limits.perUser);
      expect(limits.global).toBeGreaterThan(limits.perIp);
      // La part de l'offre de lancement laisse une réserve aux abonnés et aux administrateurs.
      expect(limits.launchOfferGlobal).toBeGreaterThan(limits.perIp);
      expect(limits.launchOfferGlobal).toBeLessThan(limits.global);
    }
    expect(DAILY_LIMIT_MESSAGE).toBe("Limite quotidienne atteinte, réessayez demain.");
    expect(DATA_REFRESH_IP_DAILY_LIMIT).toBeGreaterThan(6);
  });

  it("couvre les opérations coûteuses ouvertes à tout compte confirmé", () => {
    expect(Object.keys(DAILY_OPERATION_LIMITS)).toEqual(
      expect.arrayContaining([
        "salesCsvExport",
        "salesApiFeed",
        "lawyerReferralCreate",
        "apiKeyCreate",
      ]),
    );
  });

  it("les plafonds globaux des actualisations sont ceux de la dernière migration SQL", () => {
    const sql = readFileSync(
      new URL(
        "../../supabase/migrations/20261029110100_launch_offer_separate_global_caps.sql",
        import.meta.url,
      ),
      "utf8",
    );
    const global = /global_daily_limit constant integer := (\d+);/.exec(sql);
    const launch = /launch_offer_daily_limit constant integer := (\d+);/.exec(sql);
    expect(Number(global?.[1])).toBe(DATA_REFRESH_GLOBAL_DAILY_LIMIT);
    expect(Number(launch?.[1])).toBe(DATA_REFRESH_LAUNCH_OFFER_DAILY_LIMIT);
    expect(DATA_REFRESH_LAUNCH_OFFER_DAILY_LIMIT).toBeLessThan(DATA_REFRESH_GLOBAL_DAILY_LIMIT);
  });
});

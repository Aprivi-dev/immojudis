import "server-only";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { recordAccountProductEvent } from "@/lib/account-product-events.server";
import { RateLimitError, ServiceUnavailableError } from "@/lib/api-errors";
import { serverEnv } from "@/lib/env";
import {
  DAILY_LIMIT_MESSAGE,
  DAILY_OPERATION_LIMITS,
  DAILY_WINDOW_SECONDS,
  type DailyOperation,
} from "@/lib/rate-limit-policies";

type RpcResult = { data: number | null; error: { message?: string } | null };

/** Seconds until the fixed window containing `now` ends (the Retry-After value). */
export function secondsUntilWindowEnds(windowSeconds: number, now: Date = new Date()): number {
  const elapsed = Math.floor(now.getTime() / 1000) % windowSeconds;
  return Math.max(1, windowSeconds - elapsed);
}

/**
 * Consumes one unit of a per-user fixed-window bucket and throws a RateLimitError
 * (HTTP 429 + Retry-After) once `limit` calls were made in the window.
 *
 * With a request `context` (`createApiRequestContext`), the quota left is recorded on it and
 * `withApiHeaders` writes it as `RateLimit-Limit` / `RateLimit-Remaining` on the response, 429
 * included (remaining 0): an API client can slow down before being refused.
 */
export async function enforceUserRateLimit({
  userId,
  bucketKey,
  limit,
  windowSeconds,
  context,
}: {
  userId: string;
  bucketKey: string;
  limit: number;
  windowSeconds: number;
  context?: { rateLimit?: { limit: number; remaining: number } };
}): Promise<number> {
  const { data, error } = await supabaseAdmin.rpc("consume_api_rate_limit", {
    p_bucket_key: bucketKey,
    p_limit: limit,
    p_user_id: userId,
    p_window_seconds: windowSeconds,
  });

  if (error) {
    if (error.message?.includes("Rate limit exceeded")) {
      if (context) context.rateLimit = { limit, remaining: 0 };
      throw new RateLimitError(undefined, secondsUntilWindowEnds(windowSeconds));
    }
    // Une panne du limiteur est une indisponibilité (503), jamais une erreur de l'appelant.
    throw new ServiceUnavailableError(error.message || "Contrôle de débit indisponible.");
  }

  const count = Number(data ?? 0);
  if (context) context.rateLimit = { limit, remaining: Math.max(0, limit - count) };
  return count;
}

/**
 * Same bucket as enforceUserRateLimit, but reports an exhausted quota as `false`
 * instead of throwing. Use it where the caller degrades gracefully.
 */
export async function tryConsumeUserRateLimit(
  input: Parameters<typeof enforceUserRateLimit>[0],
): Promise<boolean> {
  try {
    await enforceUserRateLimit(input);
    return true;
  } catch (error) {
    if (error instanceof RateLimitError) return false;
    throw error;
  }
}

/** Valeur de `clientIpFromRequest` quand la requête ne porte aucune adresse exploitable. */
const UNKNOWN_CLIENT_IP = "unknown";

/**
 * Best-effort client address. On Vercel, x-real-ip / x-forwarded-for are set by the
 * platform edge and cannot be forged by the caller.
 */
function clientIpFromRequest(request: Request): string {
  const real = request.headers.get("x-real-ip")?.trim();
  if (real) return real;
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || UNKNOWN_CLIENT_IP;
}

/** Les huit groupes de 16 bits d'une adresse IPv6 valide (`::` développé, IPv4 finale convertie). */
function ipv6Groups(address: string): number[] {
  let text = address.toLowerCase();
  const v4 = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number);
    text = `${text.slice(0, v4.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head = "", tail] = text.split("::");
  const front = head ? head.split(":") : [];
  const back = tail ? tail.split(":") : [];
  const fill = tail === undefined ? [] : Array<string>(8 - front.length - back.length).fill("0");
  return [...front, ...fill, ...back].map((group) => parseInt(group, 16));
}

/**
 * Clé du réseau d'une adresse : l'adresse elle-même en IPv4, le préfixe /64 en IPv6. Une personne
 * qui a une connexion IPv6 reçoit au moins un /64 (le plus souvent un /56 ou un /48) et en change les
 * 64 bits de poids faible à volonté : compter l'adresse entière lui donnerait 2^64 seaux. Une
 * adresse IPv4 mappée (`::ffff:203.0.113.7`) redevient l'adresse IPv4 ; une valeur qui n'est pas une
 * adresse est gardée telle quelle.
 */
function clientNetworkKey(ip: string): string {
  const address = ip.trim().replace(/%.*$/, "");
  if (isIP(address) !== 6) return ip;
  const groups = ipv6Groups(address);
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    return `${groups[6] >> 8}.${groups[6] & 255}.${groups[7] >> 8}.${groups[7] & 255}`;
  }
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(":")}::/64`;
}

function hashClientIp(ip: string): string {
  const salt = serverEnv().rateLimitIpSalt ?? "immojudis-ip-rate-limit";
  return createHash("sha256")
    .update(`${salt}|${clientNetworkKey(ip)}`, "utf8")
    .digest("hex");
}

/**
 * Quota, par fenêtre, d'une requête SANS adresse exploitable : très bas. Derrière la plateforme de
 * Vercel l'adresse est toujours présente ; une requête qui n'en a pas ne vient pas d'un visiteur
 * ordinaire. Elle ne partage donc ni le seau d'une vraie adresse, ni un seau unique « unknown » avec
 * toutes les autres : chaque empreinte (en-têtes `user-agent` et `accept-language`) a son propre seau,
 * de ce quota. L'empreinte ne sert que sans adresse : elle ne permet pas de contourner la limite d'une
 * vraie adresse, et une empreinte falsifiée ne donne jamais le quota d'une adresse identifiée.
 */
const UNKNOWN_CLIENT_LIMIT = 10;

/** Seau et quota effectifs de la requête : ceux de la politique, ou le seau bas des requêtes sans adresse. */
function ipRateLimitTarget(
  request: Request,
  bucketKey: string,
  limit: number,
): { bucketKey: string; ipHash: string; limit: number; unknown: boolean } {
  const ip = clientIpFromRequest(request);
  if (ip !== UNKNOWN_CLIENT_IP) {
    return { bucketKey, ipHash: hashClientIp(ip), limit, unknown: false };
  }
  const fingerprint = createHash("sha256")
    .update(
      `${request.headers.get("user-agent") ?? ""}|${request.headers.get("accept-language") ?? ""}`,
      "utf8",
    )
    .digest("hex")
    .slice(0, 16);
  return {
    bucketKey: `${bucketKey}.unknown.${fingerprint}`,
    ipHash: hashClientIp(UNKNOWN_CLIENT_IP),
    limit: Math.min(limit, UNKNOWN_CLIENT_LIMIT),
    unknown: true,
  };
}

/**
 * Compteurs du limiteur par adresse, par instance de la fonction (remis à zéro à chaque démarrage à
 * froid). Ils accompagnent chaque ligne de journal du limiteur : un échec du limiteur ouvre le service
 * (voir `enforceIpRateLimit`), donc sans trace chiffrée une panne durable passerait inaperçue.
 */
const limiterStats = { calls: 0, failures: 0, unidentified: 0, since: new Date().toISOString() };

/** Une ligne JSON par échec, avec les compteurs de l'instance : recherchable dans les journaux Vercel. */
function logLimiterFailure(
  bucketKey: string,
  reason: "exception" | "rpc_error",
  message: unknown,
): void {
  limiterStats.failures += 1;
  console.error(
    JSON.stringify({
      scope: "rate-limit",
      event: "ip_limiter_failure",
      outcome: "fail_open",
      reason,
      bucket: bucketKey,
      message: String(message ?? "").slice(0, 200),
      failures: limiterStats.failures,
      calls: limiterStats.calls,
      unidentified: limiterStats.unidentified,
      since: limiterStats.since,
    }),
  );
}

/** Une ligne JSON à la première requête sans adresse, puis toutes les 100 : le cas ne doit pas exister sur Vercel. */
function logUnidentifiedClient(bucketKey: string): void {
  limiterStats.unidentified += 1;
  if (limiterStats.unidentified !== 1 && limiterStats.unidentified % 100 !== 0) return;
  console.warn(
    JSON.stringify({
      scope: "rate-limit",
      event: "ip_unidentified",
      bucket: bucketKey,
      unidentified: limiterStats.unidentified,
      calls: limiterStats.calls,
      since: limiterStats.since,
    }),
  );
}

/** Un seau de `api_ip_rate_limit_buckets` où un appel a été compté (adresse, ou compteur global). */
type CountedBucket = { ipHash: string; bucketKey: string };

/**
 * Per-IP fixed-window limiter for anonymous or public proxy routes. Only a salted
 * hash of the address is stored, and rows expire after two days. A failure of the
 * limiter itself fails open (logged as one JSON line with the counters of the instance, see
 * `logLimiterFailure`) so a database incident does not take public pages down; the per-user limiter
 * above stays fail-closed.
 *
 * Une requête sans adresse exploitable ne partage pas un seau « unknown » avec toutes les autres :
 * voir `UNKNOWN_CLIENT_LIMIT`.
 */
export async function enforceIpRateLimit(input: IpRateLimitInput): Promise<void> {
  await consumeIpBucket(input);
}

type IpRateLimitInput = {
  request: Request;
  bucketKey: string;
  limit: number;
  windowSeconds: number;
};

/**
 * `enforceIpRateLimit`, qui rend en plus le seau où l'appel a été compté (`refundDailyOperation`),
 * `null` quand le limiteur a échoué ouvert (rien n'a été compté).
 */
async function consumeIpBucket({
  request,
  bucketKey,
  limit,
  windowSeconds,
}: IpRateLimitInput): Promise<CountedBucket | null> {
  limiterStats.calls += 1;
  const target = ipRateLimitTarget(request, bucketKey, limit);
  if (target.unknown) logUnidentifiedClient(bucketKey);

  let result: RpcResult;
  try {
    result = await supabaseAdmin.rpc("consume_ip_rate_limit", {
      p_bucket_key: target.bucketKey,
      p_ip_hash: target.ipHash,
      p_limit: target.limit,
      p_window_seconds: windowSeconds,
    });
  } catch (error) {
    logLimiterFailure(bucketKey, "exception", error instanceof Error ? error.message : error);
    return null;
  }

  if (result.error) {
    if (result.error.message?.includes("Rate limit exceeded")) {
      throw new RateLimitError(undefined, secondsUntilWindowEnds(windowSeconds));
    }
    logLimiterFailure(bucketKey, "rpc_error", result.error.message);
    return null;
  }
  return { ipHash: target.ipHash, bucketKey: target.bucketKey };
}

/** Empreinte fixe du compteur global : `consume_ip_rate_limit` exige 64 caractères hexadécimaux. */
const GLOBAL_BUCKET_HASH = createHash("sha256").update("immojudis|global-rate-limit").digest("hex");

/**
 * Compteur à fenêtre fixe commun à tout le site (disjoncteur), tenu en base par la même fonction
 * atomique que le limiteur par adresse (`consume_ip_rate_limit`), avec une empreinte fixe à la place de
 * celle d'une adresse. Contrairement au limiteur par adresse, il échoue fermé : un plafond de coût qui
 * se désactive en silence ne protège de rien, et la base est de toute façon nécessaire à l'opération.
 */
function globalBucket(bucketKey: string): CountedBucket {
  return { ipHash: GLOBAL_BUCKET_HASH, bucketKey: `global.${bucketKey}` };
}

export async function enforceGlobalRateLimit({
  bucketKey,
  limit,
  windowSeconds,
}: {
  bucketKey: string;
  limit: number;
  windowSeconds: number;
}): Promise<void> {
  const bucket = globalBucket(bucketKey);
  const { error } = await supabaseAdmin.rpc("consume_ip_rate_limit", {
    p_bucket_key: bucket.bucketKey,
    p_ip_hash: bucket.ipHash,
    p_limit: limit,
    p_window_seconds: windowSeconds,
  });
  if (!error) return;
  if (error.message?.includes("Rate limit exceeded")) {
    throw new RateLimitError(undefined, secondsUntilWindowEnds(windowSeconds));
  }
  throw new Error(error.message || "Contrôle de débit indisponible.");
}

/**
 * Plafonds journaliers d'une opération coûteuse (voir `DAILY_OPERATION_LIMITS`) : par compte, puis par
 * adresse, puis la part de l'offre de lancement (si `launchOffer`), puis global. Dans cet ordre, pour
 * qu'un compte déjà au plafond n'use ni le compteur de son adresse ni le disjoncteur global, et
 * qu'un compte de l'offre de lancement qui a épuisé sa part (`launchOfferGlobal`) n'entame pas la
 * réserve des abonnés et des administrateurs, qui ne passent que par le compteur global.
 * Dépassement : `RateLimitError` (429) dont le message public est « Limite quotidienne atteinte,
 * réessayez demain. », avec `Retry-After` jusqu'à minuit UTC.
 *
 * À appeler APRÈS le contrôle du droit d'accès, avec `launchOffer: plan.launchOffer === true`. Rend
 * ce qui a été compté (`DailyOperationCharge`), que `refundDailyOperation` peut rendre.
 */
export async function enforceDailyOperationLimits({
  request,
  userId,
  operation,
  launchOffer = false,
}: {
  request: Request;
  userId: string;
  operation: DailyOperation;
  /** Le droit vient de l'offre de lancement (`PlanEntitlements.launchOffer`), non d'un abonnement. */
  launchOffer?: boolean;
}): Promise<DailyOperationCharge> {
  const limits = DAILY_OPERATION_LIMITS[operation];
  const bucketKey = `daily.${operation}`;
  const windowSeconds = DAILY_WINDOW_SECONDS;
  const charge: DailyOperationCharge = {
    windowStartedAt: windowStart(windowSeconds),
    user: { userId, bucketKey },
    buckets: [],
  };
  // Quel plafond arrête l'appel : celui du compte, ou (adresse, puis global) un plafond partagé. Les
  // deux ne se lisent pas pareil : le premier dit qu'un compte a épuisé son quota.
  let stage: "daily_account" | "daily_shared" = "daily_account";
  try {
    await enforceUserRateLimit({ userId, bucketKey, limit: limits.perUser, windowSeconds });
    stage = "daily_shared";
    const ipBucket = await consumeIpBucket({
      request,
      bucketKey,
      limit: limits.perIp,
      windowSeconds,
    });
    if (ipBucket) charge.buckets.push(ipBucket);
    if (launchOffer) {
      const launchOfferKey = `${bucketKey}.launch-offer`;
      await enforceGlobalRateLimit({
        bucketKey: launchOfferKey,
        limit: limits.launchOfferGlobal,
        windowSeconds,
      });
      charge.buckets.push(globalBucket(launchOfferKey));
    }
    await enforceGlobalRateLimit({ bucketKey, limit: limits.global, windowSeconds });
    charge.buckets.push(globalBucket(bucketKey));
  } catch (error) {
    if (error instanceof RateLimitError) {
      // Mesure par compte : le plafond journalier est atteint, par compte ou par adresse / global.
      await recordAccountProductEvent(userId, { type: "quota_reached", quota: stage });
      throw new RateLimitError(error.message, error.retryAfterSeconds, DAILY_LIMIT_MESSAGE);
    }
    throw error;
  }
  return charge;
}

/** Début (ISO) de la fenêtre fixe qui contient `now`, calculé comme les fonctions SQL du limiteur. */
function windowStart(windowSeconds: number, now: Date = new Date()): string {
  const seconds = Math.floor(now.getTime() / 1000 / windowSeconds) * windowSeconds;
  return new Date(seconds * 1000).toISOString();
}

/**
 * Ce que `enforceDailyOperationLimits` a compté pour un appel : un appel dans le seau du compte et
 * dans chaque seau partagé franchi (adresse, sauf limiteur ouvert ; part de l'offre de lancement ;
 * global), dans la fenêtre du jour. `refundDailyOperation` le rend.
 */
export type DailyOperationCharge = {
  windowStartedAt: string;
  user: { userId: string; bucketKey: string };
  buckets: CountedBucket[];
};

/** Seau qui n'a pas été rendu : lequel, pourquoi, et code d'erreur de la base s'il y en a un. */
type RefundFailure = {
  counter: "account" | "shared";
  reason: "rpc_error" | "exception" | "nothing_to_refund";
  code: string | null;
};

/** Rend une unité d'un seau par `refund_rate_limit_unit` ; `null` quand elle a été rendue. */
async function refundBucket(
  counter: RefundFailure["counter"],
  args: { p_bucket_key: string; p_user_id: string } | { p_bucket_key: string; p_ip_hash: string },
  windowStartedAt: string,
): Promise<RefundFailure | null> {
  try {
    const { data, error } = await supabaseAdmin.rpc("refund_rate_limit_unit", {
      ...args,
      p_window_seconds: DAILY_WINDOW_SECONDS,
      p_window_started_at: windowStartedAt,
    });
    if (error) return { counter, reason: "rpc_error", code: error.code || null };
    return data === true ? null : { counter, reason: "nothing_to_refund", code: null };
  } catch {
    return { counter, reason: "exception", code: null };
  }
}

/**
 * Rend l'appel compté par `enforceDailyOperationLimits` quand l'opération n'a rien coûté (c'est à
 * l'appelant d'en juger). Chaque seau compté est rendu à part par la fonction SQL
 * `refund_rate_limit_unit` (même verrou que le décompte ; un compteur à 1 est supprimé). Un seau qui ne
 * peut pas être rendu (fonction absente, erreur, rien à rendre) reste compté, jamais l'inverse, sans
 * faire échouer l'appelant, qui répond déjà une panne. Les échecs d'un rendu font une ligne de journal,
 * qui ne porte que la clé de base de l'opération (`daily.<op>`) et les codes d'erreur : ni le compte,
 * ni la ligne, ni l'empreinte d'un navigateur.
 */
export async function refundDailyOperation(charge: DailyOperationCharge): Promise<void> {
  const { userId, bucketKey } = charge.user;
  const failures: RefundFailure[] = [];
  const account = await refundBucket(
    "account",
    { p_bucket_key: bucketKey, p_user_id: userId },
    charge.windowStartedAt,
  );
  if (account) failures.push(account);
  for (const bucket of charge.buckets) {
    const shared = await refundBucket(
      "shared",
      { p_bucket_key: bucket.bucketKey, p_ip_hash: bucket.ipHash },
      charge.windowStartedAt,
    );
    if (shared) failures.push(shared);
  }
  if (failures.length === 0) return;
  console.error(
    JSON.stringify({
      scope: "rate-limit",
      event: "daily_refund_failure",
      bucket: bucketKey,
      failures,
    }),
  );
}

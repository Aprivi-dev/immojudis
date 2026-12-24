import postgres from "postgres";

const databaseUrl =
  process.env.SUPABASE_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const authenticatorDatabaseUrl = new URL(databaseUrl);
authenticatorDatabaseUrl.username = "authenticator";
const userId = "75000000-0000-4000-8000-000000000001";
const unlockUserId = "75000000-0000-4000-8000-000000000002";
const unlockSaleIds = Array.from(
  { length: 6 },
  (_, index) => `75000000-1000-4000-8000-00000000000${index + 1}`,
);
const admin = postgres(databaseUrl, { max: 1 });
const first = postgres(authenticatorDatabaseUrl.toString(), { max: 1 });
const second = postgres(authenticatorDatabaseUrl.toString(), { max: 1 });
// État de l'interrupteur de l'essai avant la vérification des déblocages, pour le rétablir ensuite.
let launchOfferWasActive = null;

try {
  await admin.begin(async (sql) => {
    await sql`delete from auth.users where id = ${userId}`;
    await sql`
      insert into auth.users (
        id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
        created_at, updated_at, raw_app_meta_data, raw_user_meta_data
      ) values (
        ${userId}, '00000000-0000-0000-0000-000000000000',
        'authenticated', 'authenticated', 'concurrent-quota@example.test', '',
        now(), now(), now(), '{}'::jsonb, '{}'::jsonb
      )
    `;
    await sql`
      insert into public.user_subscriptions (user_id, plan_code, status, current_period_end)
      values (${userId}, 'analyse', 'active', now() + interval '30 days')
    `;
    await sql`
      insert into public.user_alerts (user_id, name, is_active)
      select ${userId}, 'Existing alert ' || n, true
      from generate_series(1, 24) n
    `;
  });

  const insertAsServiceRole = (client, name) =>
    client.begin(async (sql) => {
      await sql.unsafe("set local role service_role");
      await sql`
        insert into public.user_alerts (user_id, name, is_active)
        values (${userId}, ${name}, true)
      `;
    });

  const outcomes = await Promise.allSettled([
    insertAsServiceRole(first, "Concurrent alert A"),
    insertAsServiceRole(second, "Concurrent alert B"),
  ]);
  const fulfilled = outcomes.filter((outcome) => outcome.status === "fulfilled").length;
  const rejected = outcomes.filter((outcome) => outcome.status === "rejected").length;
  const [{ count }] = await admin`
    select count(*)::integer as count
    from public.user_alerts
    where user_id = ${userId} and is_active
  `;

  if (fulfilled !== 1 || rejected !== 1 || count !== 25) {
    const rejectionReasons = outcomes
      .filter((outcome) => outcome.status === "rejected")
      .map((outcome) => outcome.reason?.message ?? String(outcome.reason));
    throw new Error(
      `Concurrent quota invariant failed: fulfilled=${fulfilled}, rejected=${rejected}, count=${count}, reasons=${JSON.stringify(rejectionReasons)}`,
    );
  }

  const unlocks = await verifyConcurrentSaleUnlocks();
  const credits = await verifyConcurrentCreditRedeems();
  const aiRequestCount = await verifyConcurrentAiRequestCount();
  const aiTokenUsage = await verifyConcurrentAiTokenUsage();

  console.log(
    JSON.stringify({
      ok: true,
      fulfilled,
      rejected,
      activeAlerts: count,
      unlocks,
      credits,
      aiRequestCount,
      aiTokenUsage,
    }),
  );
} finally {
  if (launchOfferWasActive !== null) {
    await admin`update app_private.launch_offer set active = ${launchOfferWasActive} where singleton`.catch(
      () => undefined,
    );
  }
  await admin`delete from auth.users where id = ${userId}`.catch(() => undefined);
  await admin`delete from auth.users where id = ${unlockUserId}`.catch(() => undefined);
  await deleteUnlockFixtureSales(admin).catch(() => undefined);
  await Promise.all([admin.end(), first.end(), second.end()]);
}

/**
 * Free account, one unlock in all: six simultaneous unlocks of six different sales by one Découverte
 * account must leave exactly one row (the account is serialized by an advisory lock), and a
 * simultaneous repeat of one already unlocked sale must consume nothing. Each refusal must carry
 * the detail `sale_unlock_quota_reached` (T27, 14/11): it is what `unlockSale`
 * (src/lib/sale-unlocks.server.ts) turns into the 409 of `/api/sales/[id]/unlock`; any other
 * refusal under concurrency would reach the account as a 500.
 */
async function verifyConcurrentSaleUnlocks() {
  // L'essai à l'inscription, s'il est ouvert, donne l'accès Analyse à un compte tout juste confirmé :
  // cette vérification porte sur le quota d'un compte Découverte, la base locale coupe l'interrupteur
  // pour sa durée (rétabli dans le `finally` principal). Il est déjà coupé depuis 20261120100000.
  [{ active: launchOfferWasActive }] =
    await admin`select active from app_private.launch_offer where singleton`;
  await admin`update app_private.launch_offer set active = false where singleton`;
  await admin.begin(async (sql) => {
    await sql`delete from auth.users where id = ${unlockUserId}`;
    await deleteUnlockFixtureSales(sql);
    await sql`
      insert into auth.users (
        id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
        created_at, updated_at, raw_app_meta_data, raw_user_meta_data
      ) values (
        ${unlockUserId}, '00000000-0000-0000-0000-000000000000',
        'authenticated', 'authenticated', 'concurrent-unlock@example.test', '',
        now(), now(), now(), '{}'::jsonb, '{}'::jsonb
      )
    `;
    for (const [index, saleId] of unlockSaleIds.entries()) {
      await sql`
        insert into public.auction_sales (id, source_name, source_url, title, status, sale_date)
        values (
          ${saleId}, 'concurrent-unlock-test', ${`https://example.test/concurrent-unlock/${index}`},
          ${`Concurrent unlock ${index}`}, 'upcoming', '2099-01-01 12:00:00Z'
        )
      `;
    }
  });

  const clients = unlockSaleIds.map(() =>
    postgres(authenticatorDatabaseUrl.toString(), { max: 1 }),
  );
  try {
    const unlockAsAccount = (client, saleId) =>
      client.begin(async (sql) => {
        await sql.unsafe("set local role authenticated");
        await sql`select set_config('request.jwt.claim.sub', ${unlockUserId}, true)`;
        const [row] = await sql`select public.unlock_sale(${saleId}::uuid) as result`;
        return row.result;
      });

    const outcomes = await Promise.allSettled(
      clients.map((client, index) => unlockAsAccount(client, unlockSaleIds[index])),
    );
    const fulfilled = outcomes.filter((outcome) => outcome.status === "fulfilled").length;
    const quotaRefusals = outcomes.filter(
      (outcome) =>
        outcome.status === "rejected" &&
        outcome.reason?.code === "P0001" &&
        outcome.reason?.detail === "sale_unlock_quota_reached",
    ).length;
    const [{ count }] = await admin`
      select count(*)::integer as count from public.user_sale_unlocks where user_id = ${unlockUserId}
    `;
    if (fulfilled !== 1 || quotaRefusals !== 5 || count !== 1) {
      throw new Error(
        `Concurrent unlock invariant failed: fulfilled=${fulfilled}, refused=${quotaRefusals}, rows=${count}`,
      );
    }

    const [{ saleId: unlockedSaleId }] = await admin`
      select sale_id as "saleId" from public.user_sale_unlocks
      where user_id = ${unlockUserId} order by unlocked_at limit 1
    `;
    const repeats = await Promise.allSettled(
      clients.slice(0, 4).map((client) => unlockAsAccount(client, unlockedSaleId)),
    );
    const [{ count: afterRepeat }] = await admin`
      select count(*)::integer as count from public.user_sale_unlocks where user_id = ${unlockUserId}
    `;
    if (repeats.some((outcome) => outcome.status !== "fulfilled") || afterRepeat !== 1) {
      throw new Error("Repeating an unlocked sale must consume nothing and never be refused.");
    }
    return { fulfilled, quotaRefusals, rows: count };
  } finally {
    await Promise.all(clients.map((client) => client.end()));
  }
}

/**
 * Credit of a unit purchase (20261122100000): after verifyConcurrentSaleUnlocks the account has used
 * its free unlock. One paid purchase that no unlock uses is one credit; five simultaneous
 * `redeem_sale_unlock_credit` calls on the five sales still locked must open exactly one of them (same
 * advisory lock as unlock_sale), every other call refused with the detail `sale_unlock_no_credit`.
 */
async function verifyConcurrentCreditRedeems() {
  await admin`
    insert into public.sale_unlock_purchases (
      user_id, payment_intent_id, amount_cents, currency, state, outcome, paid_at
    ) values (
      ${unlockUserId}, 'pi_concurrent_credit', 1900, 'eur', 'paid', 'credit', now()
    )
  `;
  const lockedSaleIds = (
    await admin`
      select id from public.auction_sales
      where id = any(${unlockSaleIds})
        and id not in (select sale_id from public.user_sale_unlocks where user_id = ${unlockUserId})
    `
  ).map((row) => row.id);
  const clients = lockedSaleIds.map(() =>
    postgres(authenticatorDatabaseUrl.toString(), { max: 1 }),
  );
  try {
    const outcomes = await Promise.allSettled(
      clients.map((client, index) =>
        client.begin(async (sql) => {
          await sql.unsafe("set local role authenticated");
          await sql`select set_config('request.jwt.claim.sub', ${unlockUserId}, true)`;
          const [row] =
            await sql`select public.redeem_sale_unlock_credit(${lockedSaleIds[index]}::uuid) as result`;
          return row.result;
        }),
      ),
    );
    const fulfilled = outcomes.filter((outcome) => outcome.status === "fulfilled").length;
    const noCredit = outcomes.filter(
      (outcome) =>
        outcome.status === "rejected" &&
        outcome.reason?.code === "P0001" &&
        outcome.reason?.detail === "sale_unlock_no_credit",
    ).length;
    const [{ count }] = await admin`
      select count(*)::integer as count from public.user_sale_unlocks
      where user_id = ${unlockUserId} and source = 'credit'
    `;
    if (fulfilled !== 1 || noCredit !== lockedSaleIds.length - 1 || count !== 1) {
      throw new Error(
        `Concurrent credit invariant failed: fulfilled=${fulfilled}, refused=${noCredit}, rows=${count}`,
      );
    }
    return { fulfilled, noCredit, rows: count };
  } finally {
    await Promise.all(clients.map((client) => client.end()));
  }
}

/**
 * Décompte des demandes d'IA (20261223100000) : deux écritures simultanées de la même clé, première
 * insertion comprise, ne lèvent rien et comptent deux demandes (`on conflict … do update`). Les lignes de la
 * clé à partir d'aujourd'hui sont mises de côté avant, et remises ensuite.
 */
async function verifyConcurrentAiRequestCount() {
  const [{ today }] = await admin`
    select (statement_timestamp() at time zone 'Europe/Paris')::date::text as today
  `;
  const keyRows = (sql) => sql`
    delete from public.dossier_ai_request_outcomes
    where day >= ${today}::date and operation = 'listing_gaps' and outcome = 'pending'
    returning day, count
  `;
  const saved = await keyRows(admin);
  try {
    const reasons = await writeTwiceAtOnce(
      (sql) => sql`select public.record_dossier_ai_request_outcome('listing_gaps', 'pending')`,
    );
    const [{ total }] = await admin`
      select coalesce(sum(count), 0)::integer as total from public.dossier_ai_request_outcomes
      where day >= ${today}::date and operation = 'listing_gaps' and outcome = 'pending'
    `;
    if (reasons.length || total !== 2) {
      throw new Error(
        `Concurrent AI request count failed: total=${total}, errors=${JSON.stringify(reasons)}`,
      );
    }
    return { total };
  } finally {
    await admin.begin(async (sql) => {
      await keyRows(sql);
      for (const row of saved) {
        await sql`
          insert into public.dossier_ai_request_outcomes (day, operation, outcome, count)
          values (${row.day}, 'listing_gaps', 'pending', ${row.count})
        `;
      }
    });
  }
}

/**
 * Cumul des jetons des lectures par IA (20270103150000) : deux appels enregistrés en même temps pour la même
 * clé, première insertion comprise, s'additionnent sans erreur et gardent chacun leur ligne. Le modèle fictif
 * isole les lignes du test.
 */
async function verifyConcurrentAiTokenUsage() {
  const model = "concurrent-test-model";
  const clear = async () => {
    await admin`delete from public.dossier_ai_token_usage_daily where model = ${model}`;
    await admin`delete from public.dossier_ai_call_outcomes where model = ${model}`;
  };
  await clear();
  try {
    const reasons = await writeTwiceAtOnce(
      (sql) => sql`
        select public.record_dossier_ai_call('listing_gaps', 'succeeded', null, ${model}, 100, 20, 3, 4)
      `,
    );
    const [usage] = await admin`
      select coalesce(sum(calls), 0)::integer as calls,
        coalesce(sum(input_tokens), 0)::integer as input,
        coalesce(sum(output_tokens), 0)::integer as output,
        coalesce(sum(cache_read_tokens), 0)::integer as "cacheRead",
        coalesce(sum(cache_write_tokens), 0)::integer as "cacheWrite",
        (select count(*)::integer from public.dossier_ai_call_outcomes where model = ${model}) as rows
      from public.dossier_ai_token_usage_daily where model = ${model}
    `;
    const found = JSON.stringify(usage);
    const expected = { calls: 2, input: 200, output: 40, cacheRead: 6, cacheWrite: 8, rows: 2 };
    if (reasons.length || found !== JSON.stringify(expected)) {
      throw new Error(
        `Concurrent AI token usage failed: usage=${found}, errors=${JSON.stringify(reasons)}`,
      );
    }
    return usage;
  } finally {
    await clear();
  }
}

/**
 * Lance `write` dans deux transactions du service_role : la première garde sa ligne non validée jusqu'à ce que
 * la seconde soit lancée. Rend les codes des erreurs levées.
 */
async function writeTwiceAtOnce(write) {
  const run = (client, afterWrite) =>
    client.begin(async (sql) => {
      await sql.unsafe("set local role service_role");
      await write(sql);
      await afterWrite(sql);
    });
  let written;
  const firstWritten = new Promise((resolve) => (written = resolve));
  const firstWrite = run(first, async (sql) => {
    written();
    await sql`select pg_sleep(0.5)`;
  });
  await Promise.race([firstWritten, firstWrite]);
  const outcomes = await Promise.allSettled([firstWrite, run(second, async () => undefined)]);
  return outcomes
    .filter((outcome) => outcome.status === "rejected")
    .map((outcome) => outcome.reason?.code ?? String(outcome.reason));
}

/**
 * Test-fixture teardown must not manufacture permanent Outcome bridges (pgTAP 120 and 160 count
 * every catalogue row). Same local/admin-only bypass as scripts/test-phase-2-db-concurrency.mjs:
 * the account is deleted first so its unlocks cascade, then the production deletion guard is
 * skipped for the six deterministic fixture IDs only.
 */
async function deleteUnlockFixtureSales(client) {
  const run = async (sql) => {
    await sql`delete from public.user_sale_unlocks where sale_id = any(${unlockSaleIds})`;
    await sql`delete from app_private.auction_sale_source_checks where sale_id = any(${unlockSaleIds})`;
    await sql.unsafe("set local session_replication_role = replica");
    await sql`delete from public.auction_sales where id = any(${unlockSaleIds})`;
    await sql.unsafe("set local session_replication_role = origin");
  };
  // Inside admin.begin() the client is already a transaction; otherwise open one so that
  // "set local" stays scoped to the teardown.
  return typeof client.savepoint === "function" ? run(client) : client.begin(run);
}

// Exerce les gardes de la migration 20261219100000 (suppression de public.user_api_keys) sur la base Supabase
// LOCALE, où le rejeu des migrations a déjà supprimé la table : la garde « clé active » n'y est jamais parcourue.
//
// Dans UNE transaction, annulée à la fin quoi qu'il arrive :
//   1. le script de retour arrière (supabase/maintenance/…_restore_user_api_keys.sql) recrée la table et la
//      branche du quota ;
//   2. une clé active est insérée : la migration refuse (55000) et la table reste ;
//   3. la clé est révoquée : la migration supprime la table ;
//   4. un message commun du quota est modifié à la main : la migration et le script de retour arrière refusent
//      tous deux de réécrire la fonction (55000).
// Les deux fichiers sont exécutés tels quels, sans recopier leur SQL : seuls `begin;`, `commit;` et la commande
// psql `\set` qui les entourent sont retirés, la transaction du test les remplaçant.
//
// Il refuse toute base qui n'est pas sur la machine locale. À retirer, avec son étape de CI, une fois la
// migration appliquée en production : il n'a alors plus rien à prouver.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import postgres from "postgres";

const VERSION = "20261219100000";
const databaseUrl =
  process.env.SUPABASE_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const supabaseDirectory = join(dirname(dirname(fileURLToPath(import.meta.url))), "supabase");

/** Corps d'un fichier SQL sans la transaction qui l'entoure (ni la commande psql `\set`). */
function transactionBody(path) {
  const text = readFileSync(join(supabaseDirectory, path), "utf8").replace(
    /^\\set ON_ERROR_STOP on\n/m,
    "",
  );
  const match = /(?:^|\n)begin;\n([\s\S]*)\ncommit;\s*$/.exec(text);
  if (!match) throw new Error(`${path} : transaction begin; … commit; introuvable`);
  return match[1];
}

const migration = transactionBody(`migrations/${VERSION}_drop_user_api_keys.sql`);
const restore = transactionBody(`maintenance/${VERSION}_restore_user_api_keys.sql`);

// Même garde que scripts/test-drop-lovable-readonly-role.mjs : les hôtes que le pilote a retenus, aucun socket.
const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
const hosts = [sql.options.host].flat();
if (
  sql.options.path ||
  hosts.length === 0 ||
  !hosts.every((host) => ["127.0.0.1", "localhost", "::1"].includes(host))
) {
  console.error(
    "[api-keys-drop-test] Refusé : ce test recrée puis supprime une table, il ne tourne que sur une base locale (127.0.0.1, localhost ou ::1).",
  );
  process.exit(1);
}

class Rollback extends Error {}

const tableExists = async (tx) =>
  (await tx`select pg_catalog.to_regclass('public.user_api_keys') is not null as present`)[0]
    .present;

/** Exécute `body` sous un point de sauvegarde et rend l'erreur levée (annulée), ou null. */
async function failureOf(tx, body) {
  try {
    await tx.savepoint((savepoint) => savepoint.unsafe(body));
    return null;
  } catch (error) {
    return error;
  }
}

function expectRefusal(error, fragment, step) {
  if (error?.code !== "55000" || !String(error.message).includes(fragment)) {
    throw new Error(
      `${step} : refus 55000 « ${fragment} » attendu, obtenu ${error?.code ?? "aucune erreur"} (${error?.message ?? "-"})`,
    );
  }
}

const steps = [];
try {
  await sql.begin(async (tx) => {
    if (await tableExists(tx)) {
      throw new Error("public.user_api_keys existe déjà : la migration n'est pas appliquée ici.");
    }

    await tx.unsafe(restore);
    if (!(await tableExists(tx))) throw new Error("le retour arrière n'a pas recréé la table");
    steps.push("restored");

    const [{ id: userId }] = await tx`
      insert into auth.users (
        id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
        created_at, updated_at, raw_app_meta_data, raw_user_meta_data
      ) values (
        gen_random_uuid(), '00000000-0000-0000-0000-000000000000',
        'authenticated', 'authenticated', 'api-keys-drop-guard@example.test', '',
        now(), now(), now(), '{}'::jsonb, '{}'::jsonb
      )
      returning id
    `;
    await tx`
      insert into public.user_api_keys (user_id, name, key_prefix, key_hash)
      values (${userId}, 'Clé de test', 'ij_test_guard_0001', ${"0".repeat(64)})
    `;

    expectRefusal(await failureOf(tx, migration), "active key", "clé active");
    if (!(await tableExists(tx))) throw new Error("la table a disparu malgré le refus");
    steps.push("refused with an active key");

    await tx`update public.user_api_keys set revoked_at = now() where user_id = ${userId}`;
    await tx.unsafe(migration);
    if (await tableExists(tx)) throw new Error("la table reste après la migration");
    steps.push("dropped once revoked");

    await tx.unsafe(`
      do $edit$
      begin
        execute replace(
          pg_catalog.pg_get_functiondef('app_private.enforce_finite_resource_quota()'::regprocedure),
          'Quota de 25 alertes actives atteint.',
          'Quota modifié à la main.'
        );
      end;
      $edit$;
    `);
    expectRefusal(await failureOf(tx, migration), "changed since 20260909121643", "migration");
    expectRefusal(await failureOf(tx, restore), `changed since ${VERSION}`, "retour arrière");
    steps.push("quota function edited by hand: both refuse");

    throw new Rollback();
  });
} catch (error) {
  if (!(error instanceof Rollback)) {
    console.error(
      `[api-keys-drop-test] ÉCHEC après [${steps.join(", ")}] : ${error?.message ?? error}`,
    );
    process.exitCode = 1;
  }
} finally {
  await sql.end({ timeout: 5 });
}
if (!process.exitCode) console.log(JSON.stringify({ ok: true, version: VERSION, steps }));

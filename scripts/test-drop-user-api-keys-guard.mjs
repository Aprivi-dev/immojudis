// Exerce les gardes de la migration 20261219100000 (suppression de public.user_api_keys) sur la base Supabase
// LOCALE, où le rejeu des migrations a déjà supprimé la table : la garde « clé active » n'y est jamais parcourue.
//
// Les gardes de la fonction de quota comparent l'empreinte md5 de son corps (pg_proc.prosrc) à deux constantes
// écrites dans la migration et dans le script de retour arrière : celle du corps de 20260909121643 et celle du
// corps de 20261219100000. Une constante fausse ferait refuser la migration en production : le test les confronte
// d'abord aux définitions réelles, avec un message qui dit laquelle corriger.
//
// Dans UNE transaction, annulée à la fin quoi qu'il arrive :
//   1. le corps en place (rejeu) a l'empreinte « 20261219100000 » ; la définition de 20260909121643, exécutée
//      depuis son fichier sous un point de sauvegarde annulé, a l'empreinte « 20260909121643 » ;
//   2. le script de retour arrière (supabase/maintenance/…_restore_user_api_keys.sql) recrée la table et remet
//      le corps de 20260909121643 ;
//   3. une clé active est insérée : la migration refuse (55000), la table et la fonction restent intactes ;
//   4. la clé expire sans être révoquée : la migration passe (point de sauvegarde annulé) ;
//   5. la clé est révoquée : la migration supprime la table et pose son corps ; rejouée, elle ne change rien ;
//   6. une limite du quota est modifiée à la main, messages intacts : la migration et le script de retour
//      arrière refusent tous deux de réécrire la fonction (55000).
// Les deux fichiers sont exécutés tels quels, sans recopier leur SQL : seuls `begin;`, `commit;` et la commande
// psql `\set` qui les entourent sont retirés, la transaction du test les remplaçant.
//
// Il refuse toute base qui n'est pas sur la machine locale, au port de `supabase start` (54322). À retirer, avec
// son étape de CI, une fois la migration appliquée en production : il n'a alors plus rien à prouver.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import postgres from "postgres";

const VERSION = "20261219100000";
const ORIGINAL = "20260909121643";
const LOCAL_PORT = 54322;
const databaseUrl =
  process.env.SUPABASE_DB_URL ?? `postgresql://postgres:postgres@127.0.0.1:${LOCAL_PORT}/postgres`;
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

/** Empreintes déclarées par la garde d'un fichier, par version du corps : `'<md5>', -- corps de <version>`. */
function declaredFingerprints(body, path) {
  const found = {};
  for (const [, md5, version] of body.matchAll(/'([0-9a-f]{32})',?\s*-- corps de (\d{14})/g)) {
    found[version] = md5;
  }
  if (Object.keys(found).sort().join() !== [ORIGINAL, VERSION].sort().join()) {
    throw new Error(
      `${path} : empreintes attendues pour ${ORIGINAL} et ${VERSION}, trouvées ${JSON.stringify(found)}`,
    );
  }
  return found;
}

const migrationPath = `migrations/${VERSION}_drop_user_api_keys.sql`;
const restorePath = `maintenance/${VERSION}_restore_user_api_keys.sql`;
const migration = transactionBody(migrationPath);
const restore = transactionBody(restorePath);
const expected = declaredFingerprints(migration, migrationPath);
const restoreExpected = declaredFingerprints(restore, restorePath);
if (
  expected[ORIGINAL] !== restoreExpected[ORIGINAL] ||
  expected[VERSION] !== restoreExpected[VERSION]
) {
  console.error(
    `[api-keys-drop-test] La migration (${JSON.stringify(expected)}) et le retour arrière (${JSON.stringify(restoreExpected)}) ne déclarent pas les mêmes empreintes.`,
  );
  process.exit(1);
}

// La définition de la fonction telle que 20260909121643 l'a posée, lue dans le fichier de cette migration.
const originalDefinition =
  /\ncreate or replace function app_private\.enforce_finite_resource_quota\(\)\n[\s\S]*?\n\$\$;\n/.exec(
    readFileSync(
      join(supabaseDirectory, "migrations", `${ORIGINAL}_free_saved_comparisons_and_sharing.sql`),
      "utf8",
    ),
  )?.[0];
if (!originalDefinition) {
  console.error(`[api-keys-drop-test] Définition de la fonction introuvable dans ${ORIGINAL}.`);
  process.exit(1);
}

// Même garde que scripts/test-drop-lovable-readonly-role.mjs : les hôtes que le pilote a retenus, aucun socket ;
// en plus, le port de la base locale de `supabase start` (celui de la CI).
const sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
const hosts = [sql.options.host].flat();
const ports = [sql.options.port].flat();
if (
  sql.options.path ||
  hosts.length === 0 ||
  !hosts.every((host) => ["127.0.0.1", "localhost", "::1"].includes(host)) ||
  !ports.every((port) => Number(port) === LOCAL_PORT)
) {
  console.error(
    `[api-keys-drop-test] Refusé : ce test recrée puis supprime une table, il ne tourne que sur une base locale (127.0.0.1, localhost ou ::1, port ${LOCAL_PORT}).`,
  );
  process.exit(1);
}

class Rollback extends Error {}

const tableExists = async (tx) =>
  (await tx`select pg_catalog.to_regclass('public.user_api_keys') is not null as present`)[0]
    .present;

const fingerprintInPlace = async (tx) =>
  (
    await tx`
      select pg_catalog.md5(p.prosrc) as md5
      from pg_catalog.pg_proc p
      where p.oid = 'app_private.enforce_finite_resource_quota()'::regprocedure
    `
  )[0].md5;

async function expectFingerprint(tx, version, step) {
  const actual = await fingerprintInPlace(tx);
  if (actual !== expected[version]) {
    throw new Error(
      `${step} : le corps en place a l'empreinte ${actual}, les gardes attendent ${expected[version]} pour le corps de ${version}. Si le corps est bien celui de ${version}, corriger cette constante dans ${migrationPath} et ${restorePath} : en l'état, la garde refuserait en production.`,
    );
  }
}

/** Exécute `body` sous un point de sauvegarde et rend l'erreur levée (annulée), ou null. */
async function failureOf(tx, body) {
  try {
    await tx.savepoint((savepoint) => savepoint.unsafe(body));
    return null;
  } catch (error) {
    return error;
  }
}

/** Exécute `check` sous un point de sauvegarde, annulé ensuite même s'il réussit. */
async function insideRolledBackSavepoint(tx, check) {
  try {
    await tx.savepoint(async (savepoint) => {
      await check(savepoint);
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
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
    await expectFingerprint(tx, VERSION, "base rejouée");
    await insideRolledBackSavepoint(tx, async (savepoint) => {
      await savepoint.unsafe(originalDefinition);
      await expectFingerprint(savepoint, ORIGINAL, `définition de ${ORIGINAL}`);
    });
    steps.push("fingerprints match both definitions");

    await tx.unsafe(restore);
    if (!(await tableExists(tx))) throw new Error("le retour arrière n'a pas recréé la table");
    await expectFingerprint(tx, ORIGINAL, "après le retour arrière");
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
    await expectFingerprint(tx, ORIGINAL, "clé active (redéfinition annulée avec le refus)");
    steps.push("refused with an active key");

    await tx`
      update public.user_api_keys set expires_at = now() - interval '1 day' where user_id = ${userId}
    `;
    await insideRolledBackSavepoint(tx, async (savepoint) => {
      await savepoint.unsafe(migration);
      if (await tableExists(savepoint)) throw new Error("clé expirée : la table reste");
      await expectFingerprint(savepoint, VERSION, "clé expirée");
    });
    steps.push("dropped with an expired, unrevoked key");

    await tx`
      update public.user_api_keys set revoked_at = now(), expires_at = null where user_id = ${userId}
    `;
    await tx.unsafe(migration);
    if (await tableExists(tx)) throw new Error("la table reste après la migration");
    await expectFingerprint(tx, VERSION, "clé révoquée");
    steps.push("dropped once revoked");

    await tx.unsafe(migration);
    if (await tableExists(tx)) throw new Error("rejeu : la table est revenue");
    await expectFingerprint(tx, VERSION, "rejeu");
    steps.push("replay changes nothing");

    await tx.unsafe(`
      do $edit$
      begin
        execute replace(
          pg_catalog.pg_get_functiondef('app_private.enforce_finite_resource_quota()'::regprocedure),
          'then 20 else 1 end',
          'then 21 else 1 end'
        );
      end;
      $edit$;
    `);
    if ((await fingerprintInPlace(tx)) === expected[VERSION]) {
      throw new Error(
        "la limite à modifier est introuvable : le cas « corps modifié » ne prouve rien",
      );
    }
    expectRefusal(await failureOf(tx, migration), `changed since ${ORIGINAL}`, "migration");
    expectRefusal(await failureOf(tx, restore), `changed since ${VERSION}`, "retour arrière");
    steps.push("quota limit edited by hand, messages intact: both refuse");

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

import { afterAll, describe, expect, it, vi } from "vitest";
import { removeSandboxes, runInvariants } from "./check-security-invariants-harness.mjs";
import { viewOpeningFailures } from "./check-security-invariants-views.mjs";

// Le dernier test lance le script d'invariants sur un dépôt factice : 20 s pour tout le fichier.
vi.setConfig({ testTimeout: 20_000, hookTimeout: 20_000 });

afterAll(removeSandboxes);

const FILE = "99990101000000_view.sql";
const PAST = [
  "20260101000000_past.sql",
  `create view public.v_open with (security_invoker = true) as select 1;
   create view public.v_auction_sales_app with (security_invoker = false, security_barrier = true) as select 1;
   create view app_private.internal as select 1;
   create view public.v_auction_sales_app_preview with (security_invoker = true) as select 1;`,
];
const failuresOf = (sql, file = FILE) => viewOpeningFailures([PAST, [file, sql]]);

describe("invariants de sécurité : ouverture d'une vue du schéma public", () => {
  it.each([
    ["sans option", "create view public.v_new as select 1;"],
    ["sans schéma écrit", "create or replace view v_new as select 1;"],
    ["entre guillemets", 'CREATE VIEW "public"."v_new" AS SELECT 1;'],
    ["avec une liste de colonnes", "create view public.v_new (a, b) as select 1, 2;"],
    ["definer", "create view public.v_new with (security_invoker = false) as select 1;"],
    ["à l'option illisible", "create view public.v_new with (security_invoker = %s) as select 1;"],
    ["barrière seule", "create view public.v_new with (security_barrier = true) as select 1;"],
    ["matérialisée", "create materialized view public.v_new as select 1;"],
    ["récursive", "create recursive view public.v_new (a) as select 1;"],
    ["en SQL dynamique", "do $$ begin execute 'create view public.v_new as select 1'; end $$;"],
    [
      "au nom calculé",
      "do $$ begin execute format('create view public.%I as select 1', v); end $$;",
    ],
    [
      "au nom ajouté",
      "do $$ begin execute 'create or replace view ' || v || ' as select 1'; end $$;",
    ],
    [
      "definer sans barrière",
      "create or replace view public.v_auction_sales_app with (security_invoker = false) as select 1;",
    ],
    [
      "definer redevenue invoker",
      "create or replace view public.v_auction_sales_app with (security_invoker) as select 1;",
    ],
  ])("refuse une vue %s", (_label, sql) => {
    expect(failuresOf(sql)).toEqual([expect.stringContaining(`${FILE} creates the view`)]);
  });

  it.each([
    ["l'option retirée", "alter view public.v_open set (security_invoker = false);"],
    ["l'option remise à zéro", "alter view if exists v_open reset (security_invoker);"],
    ["un autre propriétaire", "alter view public.v_open owner to postgres;"],
    ["un nouveau nom", "alter view public.v_open rename to v_other;"],
    ["par alter table", "alter table public.v_open set (security_invoker = off);"],
    ["la barrière retirée", "alter view public.v_auction_sales_app reset (security_barrier);"],
    [
      "en SQL dynamique",
      "do $$ begin execute 'alter view public.v_open set (security_invoker = false)'; end $$;",
    ],
    ["une vue interne rendue publique", "alter view app_private.internal set schema public;"],
    ["une autre, par alter table", "alter table app_private.internal set schema public;"],
    [
      "vers un schéma calculé",
      "do $$ begin execute format('alter view app_private.internal set schema %I', v); end $$;",
    ],
    [
      "au nom calculé",
      "do $$ begin execute format('alter table public.%I set (security_invoker = true)', v); end $$;",
    ],
  ])("refuse une vue modifiée : %s", (_label, sql) => {
    expect(failuresOf(sql)).toEqual([expect.stringContaining(`${FILE} alters the view`)]);
  });

  it.each([
    ["à anon", "grant select on public.v_open to anon;"],
    ["à public, sans schéma écrit", "grant select on table v_open to public;"],
    [
      "dans une liste",
      "grant select on public.auction_sales, public.v_open to authenticated, anon;",
    ],
    ["par colonnes", "grant select (id) on public.v_open to anon;"],
    ["en écriture", "grant select, update on public.v_auction_sales_app to authenticated;"],
    ["en entier", "grant all on public.v_open to authenticated;"],
    ["avec tout le schéma", "grant select on all tables in schema public to authenticated;"],
    [
      "par défaut",
      "alter default privileges in schema public grant select on tables to authenticated;",
    ],
    [
      "par un nom calculé",
      "do $$ begin execute format('grant select on public.%I to authenticated', v); end $$;",
    ],
    [
      "par un nom joint",
      "do $$ begin execute 'grant select on table ' || v || ' to anon'; end $$;",
    ],
    [
      "à un rôle calculé",
      "do $$ begin execute format('grant select on public.v_open to service_role, %I', v); end $$;",
    ],
    ["à un rôle joint", "do $$ begin execute 'grant select on public.v_open to ' || r; end $$;"],
    [
      "sur un schéma calculé",
      "do $$ begin execute format('grant select on all tables in schema %I to anon', v); end $$;",
    ],
  ])("refuse une vue donnée %s", (_label, sql) => {
    expect(failuresOf(sql)).toEqual([expect.stringMatching(/ (?:grants|opens) /)]);
  });

  it.each([
    "create view public.v_new with (security_invoker = true) as select 1;",
    "create view public.v_new with (security_barrier, security_invoker = on) as select 1;",
    "create or replace view public.v_auction_sales_app with (security_invoker = false, security_barrier = true) as select 1;",
    "create view app_private.internal as select 1;",
    "alter view public.v_open set (security_invoker = true);",
    "alter table public.auction_sales add column note text;",
    "grant select on public.v_open to authenticated, service_role;",
    "grant select on public.v_auction_sales_app_preview to anon;",
    "grant all on public.v_open to service_role;",
    "alter view app_private.internal set schema archive;",
    "alter table public.auction_sales set schema archive;",
    "do $$ begin execute format('grant execute on function %s to authenticated', v); end $$;",
    "do $$ begin execute format('grant select on public.%I to service_role', v); end $$;",
    "do $$ begin execute format('alter table public.%I enable row level security', v); end $$;",
    "-- create view public.v_new as select 1;",
  ])("accepte : %s", (sql) => {
    expect(failuresOf(sql)).toEqual([]);
  });

  it("le script refuse une telle migration", () => {
    const { status, stderr } = runInvariants({ [FILE]: "create view public.v_new as select 1;\n" });
    expect(status).toBe(1);
    expect(stderr).toContain(`${FILE} creates the view v_new without its security options`);
  });
});

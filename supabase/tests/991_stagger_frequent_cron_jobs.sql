-- 20270104235900 : trois tâches pg_cron fréquentes ne partent plus à la même minute ; rien d'autre ne change.
begin;

select plan(11);

-- Minutes de départ d'un horaire à cinq champs : « * », « */n », « n », « a-b », « a-b/n », et leurs listes « x,y ».
-- Toute autre forme échoue : une tâche mal lue ne serait pas comptée.
create function pg_temp.minutes(p_schedule text) returns setof integer
language plpgsql as $function$
declare
  part text;
  bounds text[];
begin
  if p_schedule !~ '^\S+( \S+){4}$' then
    raise exception 'Horaire pg_cron non pris en charge par ce test : %', p_schedule;
  end if;
  foreach part in array string_to_array(split_part(p_schedule, ' ', 1), ',') loop
    if part !~ '^(\*(/[1-9]\d*)?|\d+|\d+-\d+(/[1-9]\d*)?)$' then
      raise exception 'Champ des minutes non pris en charge par ce test : % (horaire %)', part, p_schedule;
    end if;
    bounds := regexp_split_to_array(replace(split_part(part, '/', 1), '*', '0-59'), '-');
    return query select generate_series(
      bounds[1]::integer, bounds[cardinality(bounds)]::integer, coalesce(nullif(split_part(part, '/', 2), ''), '1')::integer
    );
  end loop;
end;
$function$;

select results_eq(
  $$select form, array(select distinct minute from pg_temp.minutes(form || ' * * * *') as minute order by minute)
      from unnest(array['5,35', '0-4', '*/20', '3-59/20,7', '12']) with ordinality as forms(form, rank) order by rank$$,
  $$values ('5,35', array[5, 35]), ('0-4', array[0, 1, 2, 3, 4]), ('*/20', array[0, 20, 40]),
           ('3-59/20,7', array[3, 7, 23, 43]), ('12', array[12])$$,
  'le test lit les listes, les intervalles et les pas'
);
select throws_ok(
  $$select pg_temp.minutes('5/10 * * * *')$$, 'P0001',
  'Champ des minutes non pris en charge par ce test : 5/10 (horaire 5/10 * * * *)', 'une autre forme échoue clairement'
);
select throws_ok(
  $$select pg_temp.minutes('30 seconds')$$, 'P0001',
  'Horaire pg_cron non pris en charge par ce test : 30 seconds', 'un horaire en secondes échoue clairement'
);

select results_eq(
  $$select jobname::text, schedule::text from cron.job
     where jobname in ('immojudis-sale-retention', 'immojudis-market-valuations', 'immojudis-information-agent-autopilot')
     order by jobname$$,
  $$values ('immojudis-information-agent-autopilot', '3-59/10 * * * *'),
           ('immojudis-market-valuations', '2-59/5 * * * *'),
           ('immojudis-sale-retention', '1-59/5 * * * *')$$,
  'les trois tâches ont leur nouvel horaire, une seule fois chacune'
);
select results_eq(
  $$select jobname::text, command::text from cron.job
     where jobname in ('immojudis-sale-retention', 'immojudis-market-valuations', 'immojudis-information-agent-autopilot')
     order by jobname$$,
  $$values ('immojudis-information-agent-autopilot', 'select app_private.invoke_information_agent_autopilot_endpoint();'),
           ('immojudis-market-valuations', 'select app_private.invoke_market_valuation_precompute_endpoint();'),
           ('immojudis-sale-retention', 'select app_private.invoke_sale_retention_endpoint();')$$,
  'leur commande n''a pas changé'
);
select results_eq(
  $$select jobname::text, active from cron.job
     where jobname in ('immojudis-sale-retention', 'immojudis-market-valuations', 'immojudis-information-agent-autopilot')
     order by jobname$$,
  $$values ('immojudis-information-agent-autopilot', true), ('immojudis-market-valuations', false),
           ('immojudis-sale-retention', true)$$,
  'une tâche active le reste, une tâche désactivée aussi'
);

-- Fréquence : même nombre de passages, espacés du même écart, d'une heure à l'autre comprise.
create temporary table spacing_991 on commit drop as
select job.jobname::text as jobname, count(*) as passes,
       min(gap) as shortest, max(gap) as longest
  from cron.job as job
  cross join lateral (
    select coalesce(lead(minute) over (order by minute), 60 + min(minute) over ()) - minute as gap
      from pg_temp.minutes(job.schedule) as minute
  ) as gaps
 where job.jobname in ('immojudis-sale-retention', 'immojudis-market-valuations', 'immojudis-information-agent-autopilot')
 group by job.jobname;
select results_eq(
  $$select jobname, passes, shortest, longest from spacing_991 order by jobname$$,
  $$values ('immojudis-information-agent-autopilot', 6::bigint, 10, 10), ('immojudis-market-valuations', 12::bigint, 5, 5),
           ('immojudis-sale-retention', 12::bigint, 5, 5)$$,
  'la fréquence est la même : toutes les 5 et 10 minutes, sans trou au changement d''heure'
);

-- Répartition : toutes les tâches Immojudis, y compris les calculs d'estimation, sauf la reprise retirée.
create temporary table starts_991 on commit drop as
select minute, count(*) as jobs, string_agg(job.jobname::text, ', ' order by job.jobname) as names
  from cron.job as job cross join lateral (select distinct minute from pg_temp.minutes(job.schedule) as minute) as starts
 where job.jobname like 'immojudis-%' and job.jobname <> 'immojudis-licitor-resume'
   -- Hors comptage : les tâches qui ne partent qu'à une heure donnée.
   and split_part(job.schedule, ' ', 2) !~ '^\d'
 group by minute;
select is(
  (select string_agg(minute || ' : ' || names, ' ; ' order by minute) from starts_991 where jobs > 2),
  null, 'aucune minute ne lance plus de deux tâches'
);
select is(
  (select count(*) from starts_991 where jobs > 1 and names like '%autopilot%'),
  0::bigint, 'le pilote part seul'
);

-- Règle de la migration sur d'autres états : horaire choisi à la main, tâche absente -----------------------------------
select cron.alter_job(job_id => jobid, schedule => '4-59/20 * * * *') from cron.job where jobname = 'immojudis-sale-retention';
select cron.unschedule(jobid) from cron.job where jobname = 'immojudis-market-valuations';
create temporary table jobs_991 on commit drop as select jobname::text, schedule::text, command::text, active from cron.job;
select cron.alter_job(job_id => job.jobid, schedule => plan.new_schedule)
from cron.job as job
join (values
  ('immojudis-sale-retention', '*/5 * * * *', '1-59/5 * * * *'),
  ('immojudis-market-valuations', '*/5 * * * *', '2-59/5 * * * *'),
  ('immojudis-information-agent-autopilot', '*/10 * * * *', '3-59/10 * * * *')
) as plan(name, old_schedule, new_schedule)
  on plan.name = job.jobname and plan.old_schedule = job.schedule;
select set_eq(
  $$select jobname::text, schedule::text, command::text, active from cron.job$$, $$select * from jobs_991$$,
  'rejouée : un horaire choisi à la main reste, une tâche absente n''est pas créée'
);
select is(
  (select count(*) from cron.job where jobname = 'immojudis-market-valuations'), 0::bigint, 'la tâche absente reste absente'
);

select * from finish();
rollback;

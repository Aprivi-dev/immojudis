begin;

set local lock_timeout = '5s';

-- Répartir sur l'heure trois tâches pg_cron fréquentes qui partaient à la même minute.
--
--   tâche                                    avant           après
--   immojudis-sale-retention                 */5 * * * *     1-59/5 * * * *    (minutes 1, 6, 11… 56)
--   immojudis-market-valuations              */5 * * * *     2-59/5 * * * *    (minutes 2, 7, 12… 57)
--   immojudis-information-agent-autopilot    */10 * * * *    3-59/10 * * * *   (minutes 3, 13, 23… 53)
--
-- RÈGLE. Seul l'horaire change : fréquence, nom, commande et état (active ou non) restent ceux de la tâche. Une tâche
-- absente n'est pas créée, une tâche désactivée le reste. Un horaire différent de la colonne « avant » a été choisi à la
-- main : il n'est pas touché, ce qui rend aussi la migration rejouable. La lecture des réponses (minutes paires), la santé
-- (0, 15, 30, 45) et les tâches horaires (20, 25, 35) gardent leur minute. Une minute ne lance ainsi jamais plus de deux
-- de ces tâches.
--
-- RÈGLE LIÉE : AUTOPILOT_RUN_MINUTE (src/lib/information-agent/autopilot-rules.ts) annonce le prochain passage du pilote.
--
-- VERROU : une ligne de cron.job par tâche. RETOUR ARRIÈRE : même instruction, colonnes « avant » et « après » échangées.

select cron.alter_job(job_id => job.jobid, schedule => plan.new_schedule)
from cron.job as job
join (values
  ('immojudis-sale-retention', '*/5 * * * *', '1-59/5 * * * *'),
  ('immojudis-market-valuations', '*/5 * * * *', '2-59/5 * * * *'),
  ('immojudis-information-agent-autopilot', '*/10 * * * *', '3-59/10 * * * *')
) as plan(name, old_schedule, new_schedule)
  on plan.name = job.jobname and plan.old_schedule = job.schedule;

commit;

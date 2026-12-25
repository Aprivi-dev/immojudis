begin;

set local lock_timeout = '5s';

-- Supprime la copie de sauvegarde de la reprise des textes de pièces, outil à usage unique retiré avec cette migration.
--
-- POURQUOI. La copie porte des données personnelles (lignes de vente et textes de pièces entiers) que la purge des
-- ventes n'atteint pas. Le résultat de la reprise est contrôlé : elle ne sert plus.
--
-- « if exists » : l'outil créait la table à l'exécution, aucune migration ne la crée. Sans « cascade » : rien ne doit
-- en dépendre, et un objet imprévu doit arrêter la migration.
--
-- RETOUR ARRIÈRE : aucun, les données sont effacées définitivement.

drop table if exists app_private.restored_document_texts_backup;

commit;

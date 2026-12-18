# Alerte `dvf.freshness` (avertissement ou critique)

**En une phrase** : la base des ventes de référence DVF (« Demandes de valeurs foncières géolocalisées »,
data.gouv.fr) est vide ou trop ancienne, ou son dernier import a échoué ou est resté bloqué.

Dans l'administration, l'alerte s'affiche « Données de ventes de référence (DVF) à actualiser » (bloc « Alertes
ouvertes »), avec un lien vers Configuration.

À quoi sert DVF : les ventes comparables autour d'une vente, la tendance de marché par commune lue par les pépites,
et l'entraînement du modèle d'estimation. Des données anciennes ne cassent rien, mais elles vieillissent ces
repères.

Public : le propriétaire. L'import **écrit en production**. Le développeur intervient sur les échecs et les
réparations.

## Ce que mesure l'alerte

La santé opérationnelle la calcule toutes les 30 minutes environ, à partir des tables `dvf_transactions` et
`dvf_import_batches` (un « lot » par fichier importé).

| Cas                                                                                    | Champ du détail                 | Gravité       | À traiter           |
| -------------------------------------------------------------------------------------- | ------------------------------- | ------------- | ------------------- |
| Table des ventes vide                                                                  | `transaction_count` = 0         | critique      | le jour même        |
| Import en échec dans les 24 dernières heures, plus récent que le dernier import réussi | `failed_since_last_success` > 0 | critique      | sous quelques jours |
| Import commencé il y a plus de 6 heures et jamais terminé                              | `stuck_running` > 0             | critique      | sous quelques jours |
| Aucun import réussi, ou dernier import réussi il y a plus de 220 jours                 | `last_completed_at`             | avertissement | dans la semaine     |

**L'import est manuel** : le workflow « Immojudis DVF Import » n'a aucun planning. Le seuil de 220 jours sert de
rappel : sans import, l'alerte s'ouvre environ sept mois après le dernier.

## Vérifications, dans l'ordre (propriétaire, lecture seule)

1. Dans l'éditeur SQL de Supabase, lire l'alerte :

   ```sql
   select severity, first_seen_at, details
   from public.operational_alerts
   where alert_key = 'dvf.freshness';
   ```

2. Lire les derniers lots d'import :

   ```sql
   select id, status, file_name, imported_rows, period_start, period_end,
          created_at, completed_at, updated_at, left(error_message, 300) as erreur
   from public.dvf_import_batches
   order by created_at desc
   limit 10;
   ```

   `period_end` est la date de la vente la plus récente du fichier importé. Un import crée un lot par fichier :
   le dernier lot n'est pas forcément le plus récent en données. La date la plus récente chargée se lit ainsi :

   ```sql
   select max(period_end) from public.dvf_import_batches where status = 'completed';
   ```

3. GitHub → Actions → « Immojudis DVF Import » : lire les derniers passages et leur journal.
4. Sur data.gouv.fr, page du jeu « Demandes de valeurs foncières géolocalisées » : relever la date de la dernière
   mise à jour, et la comparer au résultat de la seconde requête de l'étape 2.

## Causes probables

- **Personne n'a lancé l'import** depuis plus de 220 jours.
- **Erreur de la base pendant l'import** : le lot passe en `failed`, avec son message dans `erreur`.
- **Workflow arrêté de force** (sa limite de 6 heures atteinte, ou une annulation) : le lot peut rester `running`
  sans jamais se refermer. L'alerte critique ne se fermera alors pas seule.
- Un import qui échoue **avant d'écrire** (téléchargement, somme de contrôle, secret absent) ne crée aucun lot et
  n'ouvre donc pas cette alerte : seul le résultat du workflow dans GitHub le montre.

## Remise en état

### Données anciennes (propriétaire)

1. Vérifier sur data.gouv.fr qu'une édition plus récente que le dernier import est publiée (comparer avec
   `max(period_end)`, seconde requête de l'étape 2 des vérifications).
2. GitHub → Actions → « Immojudis DVF Import » : lancer le workflow sur la branche `main` (il refuse de tourner
   depuis une autre branche), avec `dry_run` coché. Laisser `resource_url` et `limit` vides.
3. Lire le journal de ce passage : ressources trouvées, aucune erreur.
4. Relancer le workflow sur `main`, `dry_run` décoché. Le choix de `replace_existing` se fait avec le développeur :
   - sans lui, les ventes du fichier sont ajoutées ou mises à jour dans la table existante ;
   - avec lui, la table est remplacée en une seule fois, à la fin ; un import interrompu laisse l'ancienne table
     en place.
5. Attendre la fin : l'import peut durer jusqu'à 6 heures. Il recalcule ensuite la tendance de marché par
   commune. Un second lancement pendant ce temps attend son tour.
6. Relancer la requête de l'étape 2 des vérifications.

### Import en échec (propriétaire, avec le développeur)

1. Lire `erreur` dans la requête et le journal du workflow dans GitHub.
2. Faire corriger la cause par le développeur.
3. Relancer l'import une seule fois.

### Lot resté en `running` (développeur, sur décision du propriétaire)

Le lot ne se refermera pas seul, et l'alerte reste critique tant qu'il est `running`, même après un import
réussi. Le développeur prépare une réparation relue (dossier `supabase/repairs/`) qui passe le lot en `failed` ;
le propriétaire décide de l'appliquer. Toute modification du lot remet sa date de mise à jour à l'heure de la
réparation : il compte alors comme un échec récent et l'alerte reste critique jusqu'à 24 heures, sauf si un
import réussi se termine après la réparation. Ordre à suivre : réparation, puis import.

## Critères d'arrêt

- **Table vide** : ne pas relancer en boucle, ne rien vider ni échanger à la main, appeler le développeur.
- **Deux échecs de suite** : arrêter et demander de l'aide.

## Ce qu'il ne faut surtout pas faire

- Lancer un second import pendant que le premier tourne.
- Combiner `replace_existing` et `limit` (le workflow le refuse de toute façon).
- Modifier à la main `dvf_import_batches` ou `dvf_transactions`.

## Fin de l'incident

1. Les requêtes de l'étape 2 montrent un lot `completed` récent, avec `imported_rows` supérieur à 0, et une date
   `max(period_end)` récente.
2. Dans le détail de l'alerte, `transaction_count` est supérieur à 0 (c'est une estimation).
3. L'alerte se ferme seule environ 2 heures après.

Attention : un import en échec ne compte que 24 heures. L'alerte peut donc se fermer seule sans qu'aucun import
n'ait réussi : relire la requête avant de considérer l'incident clos.

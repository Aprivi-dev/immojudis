/**
 * Clé réservée du détail d'une alerte (`operational_alerts.details`) : tout ce qui porte un identifiant (compte,
 * abonnement, session, événement…) vit sous elle, et sous elle seule. Elle n'est jamais notifiée (ni l'email ni le
 * webhook ne la portent ; le reste du détail, nombres, noms de tâches et dates, l'est). La base la retire du détail
 * à la résolution (`app_private.sync_operational_alert`) et 90 jours après le dernier passage d'une alerte que plus
 * rien n'évalue (`app_private.purge_expired_operational_data`) ; un test compare les deux fonctions à cette
 * constante. Elle se lit en base tant que l'alerte est ouverte et évaluée.
 */
export const OPERATIONAL_ALERT_IDENTIFIERS_KEY = "sample";

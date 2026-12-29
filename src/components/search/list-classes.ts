/**
 * Marges de ce qui n'est pas une annonce dans la colonne des résultats de /sales (barre, messages,
 * pagination, aide) : celles des lignes à fond perdu de `ListingCard`. La page donne les deux valeurs
 * (`--lot-start`, `--lot-end`) à toute la colonne.
 */
export const LIST_INSET_CLASSES = "pl-(--lot-start) pr-(--lot-end)";

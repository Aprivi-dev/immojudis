/**
 * Plafond des montants enregistrés (enchère plafond, prix final, apport) et des calculs du simulateur de frais :
 * dix milliards d'euros, très au-delà de toute vente immobilière réelle. Les champs du simulateur s'arrêtent
 * avant (`MAX_AMOUNT_EUR`).
 *
 * Il existe pour que les calculs restent exacts et bornés : au-delà de ~9e15, les nombres entiers
 * ne sont plus représentables un à un en virgule flottante, et la recherche par dichotomie du mode
 * budget ne convergerait plus. Au-delà du plafond, les calculs rendent un résultat « trop élevé »
 * (budget) ou `null` (surenchère).
 */
export const MAX_SIMULATOR_AMOUNT_EUR = 10_000_000_000;

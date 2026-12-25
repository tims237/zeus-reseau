// Réglage de vitesse des animations (lent, normal, rapide), retenu dans le navigateur.
// Partagé par la carte 3D et la localisation 3D : un seul réglage pour tout.
const CLE_VITESSE = 'zeus.vitesse3d';
export const VITESSES = ['0.5', '1', '2'];

/** La vitesse retenue ('0.5', '1' ou '2') ; '1' si rien n'est retenu ou si le stockage est bloqué. */
export function lireVitesse() {
  try {
    const v = window.localStorage.getItem(CLE_VITESSE);
    return VITESSES.includes(v) ? v : '1';
  } catch {
    return '1';
  }
}

/** Retient la vitesse ; sans stockage possible, le réglage ne vaut que pour cette page. */
export function ecrireVitesse(v) {
  try {
    window.localStorage.setItem(CLE_VITESSE, v);
  } catch {
    // stockage bloqué : tant pis
  }
}

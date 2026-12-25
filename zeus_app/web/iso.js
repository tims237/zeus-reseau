// Calculs PURS de la carte 3D isométrique : aucun accès à la page ni à Three.js.
// Ils sont vérifiés dans le navigateur ; monde3d.js ne fait que dessiner leurs résultats.
//
// Le monde : le sol est le plan (x, z), y monte. Un site occupe une parcelle carrée de
// TAILLE_PARCELLE unités, posée au centre de sa case (colonne, ligne) de la grille de sites.

export const PAS_SITE = 12; // distance entre deux cases de sites
export const TAILLE_PARCELLE = 10;
export const BATIMENT = { x: -2.9, z: -3.1, cote: 3.2 }; // le bâtiment, au fond à gauche de la parcelle

/** Les couleurs de la maquette « supervision », une par type d'équipement. */
export const COULEUR_TYPE = {
  routeur: '#2F5BEA',
  switch: '#12A19E',
  'pare-feu': '#EF6238',
  serveur: '#5A6B7E',
  'borne-wifi': '#8B5CF6',
  camera: '#D19300',
  inconnu: '#8A96A3',
};

/** La forme dessinée pour chaque type : { forme: 'boite' | 'disque', l, h, p, y }. */
export function formeDuType(type) {
  switch (type) {
    case 'routeur': return { forme: 'boite', l: 1.2, h: 0.4, p: 0.9, y: 0 };
    case 'switch': return { forme: 'boite', l: 1.5, h: 0.28, p: 0.8, y: 0 };
    case 'pare-feu': return { forme: 'boite', l: 1.0, h: 0.6, p: 0.9, y: 0 };
    case 'serveur': return { forme: 'boite', l: 0.7, h: 1.4, p: 0.8, y: 0 }; // une tour
    case 'borne-wifi': return { forme: 'disque', l: 1.0, h: 0.14, p: 1.0, y: 0.9 }; // un disque en hauteur
    case 'camera': return { forme: 'boite', l: 0.45, h: 0.4, p: 0.6, y: 0.9 };
    default: return { forme: 'boite', l: 0.8, h: 0.5, p: 0.8, y: 0 };
  }
}

/** La case (colonne, ligne) d'un site → son centre dans le monde. */
export function positionVersMonde(position, pas = PAS_SITE) {
  return { x: position.colonne * pas, z: position.ligne * pas };
}

/** L'état d'un site : « down » l'emporte sur « lent », qui l'emporte sur « ok ». */
export function etatDuSite(equipements) {
  if (equipements.some((e) => e.etat === 'down')) return 'down';
  if (equipements.some((e) => e.etat === 'lent')) return 'lent';
  return 'ok';
}

/** Hauteur du bâtiment : plus le site a d'équipements, plus il est haut (plafonné). */
export function hauteurBatiment(nombreEquipements) {
  return 1.6 + Math.min(nombreEquipements, 8) * 0.35;
}

/**
 * Place les équipements d'un site dans sa parcelle. Renvoie une Map id → { x, z } relative
 * au centre de la parcelle. Les écarts se resserrent pour que tout reste dans la parcelle.
 */
export function placerDansParcelle(equipements) {
  const colMax = Math.max(1, ...equipements.map((e) => Math.abs(e.position.colonne)));
  const ligMax = Math.max(1, ...equipements.map((e) => e.position.ligne));
  const ecartX = Math.min(2.2, 4.2 / colMax);
  const ecartZ = Math.min(2.0, 5.0 / ligMax);
  return new Map(
    equipements.map((e) => [e.id, { x: e.position.colonne * ecartX, z: -0.8 + e.position.ligne * ecartZ }]),
  );
}

/** Le rectangle du sol qui contient toutes les parcelles : { minX, maxX, minZ, maxZ }. */
export function boiteDuMonde(sites, pas = PAS_SITE) {
  const demi = TAILLE_PARCELLE / 2;
  const centres = sites.map((s) => positionVersMonde(s.position, pas));
  if (centres.length === 0) return { minX: -demi, maxX: demi, minZ: -demi, maxZ: demi };
  return {
    minX: Math.min(...centres.map((c) => c.x)) - demi,
    maxX: Math.max(...centres.map((c) => c.x)) + demi,
    minZ: Math.min(...centres.map((c) => c.z)) - demi,
    maxZ: Math.max(...centres.map((c) => c.z)) + demi,
  };
}

/** Le vecteur unitaire qui va du point visé vers la caméra, pour un angle isométrique. */
export function directionIso(lacetDeg = 45, tangageDeg = 35.264) {
  const lacet = (lacetDeg * Math.PI) / 180;
  const tangage = (tangageDeg * Math.PI) / 180;
  return {
    x: Math.cos(tangage) * Math.sin(lacet),
    y: Math.sin(tangage),
    z: Math.cos(tangage) * Math.cos(lacet),
  };
}

/** Adoucit un avancement de 0 à 1 (départ et arrivée doux). */
export function adoucir(p) {
  const x = Math.min(1, Math.max(0, p));
  return x * x * (3 - 2 * x);
}

/** Passe de a à b (nombres) selon l'avancement p, de 0 à 1. */
export function melanger(a, b, p) {
  return a + (b - a) * p;
}

/**
 * Le zoom de la caméra (1 = tout le réseau) qui fait tenir un site dans la vue.
 * `visibleTout` : hauteur du monde visible à zoom 1 ; `visibleSite` : hauteur voulue autour du site.
 */
export function zoomPourSite(visibleTout, visibleSite = 17) {
  return visibleTout / visibleSite;
}

/** Les bornes de zoom : de la vue d'ensemble (1) à un zoom assez fort pour cadrer un site. */
export function bornesZoom(visibleTout) {
  return { min: 0.5, max: Math.max(4, zoomPourSite(visibleTout) * 1.6) };
}

/** Facteur de zoom pour un cran de molette (zoom avant si deltaY est négatif). */
export function facteurMolette(deltaY, deltaMode = 0) {
  return Math.exp(-deltaY * (deltaMode === 1 ? 16 : 1) * 0.0015);
}

/** Borne une valeur. */
export function borner(valeur, min, max) {
  return Math.min(max, Math.max(min, valeur));
}

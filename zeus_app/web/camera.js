// Caméra 2D : zoom et déplacement d'un dessin SVG, indépendante de ce qu'on dessine.
//
// L'état est { x, y, echelle } : un point du monde (xm, ym) apparaît à l'écran en
// (xm * echelle + x, ym * echelle + y). On applique cet état à UN groupe SVG (#monde) ;
// la carte actuelle, ou une future carte isométrique, se dessine dans ce groupe sans rien changer ici.
//
// La première moitié du fichier ne contient que des fonctions PURES (aucun accès à la page) :
// elles sont vérifiées dans le navigateur. La seconde moitié, `brancherCamera`, relie la caméra
// à la souris, au doigt, au clavier et aux boutons.

export const ECHELLE_MIN = 0.4;
export const ECHELLE_MAX = 4;
const SEUIL_GLISSER_PX = 6; // en dessous, c'est un clic, pas un glisser
const PAS_CLAVIER_PX = 60;
const FACTEUR_BOUTON = 1.25;

// ---------- Fonctions pures ----------

/** L'état de départ : rien décalé, échelle 1. */
export function etatInitial() {
  return { x: 0, y: 0, echelle: 1 };
}

/** Les bornes de zoom. On peut toujours dézoomer jusqu'à la vue d'ensemble (`fit`), même si elle est plus petite que 0,4. */
export function bornesPour(fit = ECHELLE_MIN) {
  return { min: Math.min(ECHELLE_MIN, fit), max: ECHELLE_MAX };
}

function borner(echelle, bornes = bornesPour()) {
  return Math.min(bornes.max, Math.max(bornes.min, echelle));
}

/** Un point du monde → sa position à l'écran. */
export function mondeVersEcran(etat, xm, ym) {
  return { x: xm * etat.echelle + etat.x, y: ym * etat.echelle + etat.y };
}

/** Une position à l'écran → le point du monde dessous. */
export function ecranVersMonde(etat, xe, ye) {
  return { x: (xe - etat.x) / etat.echelle, y: (ye - etat.y) / etat.echelle };
}

/** Zoome d'un facteur autour d'un point de l'écran : ce point du monde ne bouge pas. */
export function zoomer(etat, facteur, centreEcran, bornes = bornesPour()) {
  const echelle = borner(etat.echelle * facteur, bornes);
  const vrai = echelle / etat.echelle; // le facteur réellement appliqué, après les bornes
  return {
    x: centreEcran.x - (centreEcran.x - etat.x) * vrai,
    y: centreEcran.y - (centreEcran.y - etat.y) * vrai,
    echelle,
  };
}

/** Déplace le dessin de (dx, dy) pixels d'écran. */
export function deplacer(etat, dx, dy) {
  return { ...etat, x: etat.x + dx, y: etat.y + dy };
}

/** Place un point du monde au centre de la vue, à l'échelle demandée. */
export function centrerSur(xMonde, yMonde, echelle, vue, bornes = bornesPour()) {
  const e = borner(echelle, bornes);
  return { x: vue.largeur / 2 - xMonde * e, y: vue.hauteur / 2 - yMonde * e, echelle: e };
}

/** L'échelle qui fait tenir une boîte du monde dans la vue, avec une marge en pixels. */
export function echellePourTenir(boite, vue, marge = 0) {
  const l = Math.max(1, vue.largeur - 2 * marge);
  const h = Math.max(1, vue.hauteur - 2 * marge);
  return Math.min(l / Math.max(1, boite.largeur), h / Math.max(1, boite.hauteur));
}

/** Cadre une boîte du monde ({x, y, largeur, hauteur}) au centre de la vue. */
export function recentrer(boite, vue, marge = 16, bornes = bornesPour()) {
  const echelle = echellePourTenir(boite, vue, marge);
  return centrerSur(boite.x + boite.largeur / 2, boite.y + boite.hauteur / 2, echelle, vue, bornes);
}

/**
 * Passe de l'état a à l'état b (p de 0 à 1) : le centre de la vue glisse en ligne droite
 * et l'échelle change en proportion (zoom régulier à l'œil).
 */
export function interpoler(a, b, p, vue) {
  const ca = ecranVersMonde(a, vue.largeur / 2, vue.hauteur / 2);
  const cb = ecranVersMonde(b, vue.largeur / 2, vue.hauteur / 2);
  const echelle = a.echelle * (b.echelle / a.echelle) ** p;
  const cx = ca.x + (cb.x - ca.x) * p;
  const cy = ca.y + (cb.y - ca.y) * p;
  return { x: vue.largeur / 2 - cx * echelle, y: vue.hauteur / 2 - cy * echelle, echelle };
}

/** La valeur de l'attribut transform du groupe SVG. */
export function transformation(etat) {
  return `translate(${etat.x} ${etat.y}) scale(${etat.echelle})`;
}

// ---------- Branchement sur la page ----------

/**
 * Relie la caméra à la page.
 * - `svg` reçoit les gestes ; `monde` est le groupe qui porte la transformation ;
 * - `zone` reçoit le clavier ; `boutons` : { plus, moins, maison } (facultatifs) ;
 * - `lireBoite()` renvoie la boîte du monde à cadrer ({x, y, largeur, hauteur}) ou null.
 * Renvoie { lire, fixer, ajuster, vue, bornes }.
 */
export function brancherCamera({ svg, monde, zone, boutons = {}, lireBoite }) {
  let etat = etatInitial();
  let vue = { largeur: 1, hauteur: 1 };
  let auto = true; // tant que personne n'a bougé la vue, on la garde cadrée sur toute la carte
  let aGlisse = false; // le dernier geste a déplacé la carte : le clic qui suit n'est pas un vrai clic
  const pointeurs = new Map(); // id du doigt ou de la souris → position
  let depart = null;

  const appliquer = () => monde.setAttribute('transform', transformation(etat));
  const bornes = () => {
    const boite = lireBoite();
    return bornesPour(boite ? echellePourTenir(boite, vue, 16) : ECHELLE_MIN);
  };
  const position = (evenement) => {
    const r = svg.getBoundingClientRect();
    return { x: evenement.clientX - r.left, y: evenement.clientY - r.top };
  };
  const agir = (nouvelEtat) => {
    auto = false;
    etat = nouvelEtat;
    appliquer();
  };
  const ajuster = () => {
    const boite = lireBoite();
    if (!boite) return;
    auto = true;
    etat = recentrer(boite, vue, 16, bornes());
    appliquer();
  };
  const centreVue = () => ({ x: vue.largeur / 2, y: vue.hauteur / 2 });

  // Taille de la vue : on recadre tout seul tant que personne n'a bougé la carte.
  const mesurer = () => {
    const r = svg.getBoundingClientRect();
    vue = { largeur: Math.max(1, r.width), hauteur: Math.max(1, r.height) };
    if (auto) ajuster();
  };
  new ResizeObserver(mesurer).observe(svg);
  mesurer();

  // Souris et doigts (Pointer Events : un seul code pour les deux).
  svg.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (pointeurs.size === 0) aGlisse = false;
    pointeurs.set(e.pointerId, position(e));
    depart = position(e);
  });
  svg.addEventListener('pointermove', (e) => {
    if (!pointeurs.has(e.pointerId)) return;
    const avant = pointeurs.get(e.pointerId);
    const apres = position(e);
    if (pointeurs.size === 1) {
      if (!aGlisse && Math.hypot(apres.x - depart.x, apres.y - depart.y) < SEUIL_GLISSER_PX) return;
      if (!aGlisse) {
        aGlisse = true;
        svg.setPointerCapture(e.pointerId); // seulement une fois le glisser commencé : un clic garde sa cible
        svg.classList.add('deplacement');
      }
      agir(deplacer(etat, apres.x - avant.x, apres.y - avant.y));
    } else if (pointeurs.size === 2) {
      const autre = [...pointeurs].find(([id]) => id !== e.pointerId)[1];
      const milieuAvant = { x: (avant.x + autre.x) / 2, y: (avant.y + autre.y) / 2 };
      const milieuApres = { x: (apres.x + autre.x) / 2, y: (apres.y + autre.y) / 2 };
      const ecartAvant = Math.hypot(avant.x - autre.x, avant.y - autre.y);
      const ecartApres = Math.hypot(apres.x - autre.x, apres.y - autre.y);
      aGlisse = true;
      let suivant = deplacer(etat, milieuApres.x - milieuAvant.x, milieuApres.y - milieuAvant.y);
      if (ecartAvant > 0) suivant = zoomer(suivant, ecartApres / ecartAvant, milieuApres, bornes());
      agir(suivant);
    }
    pointeurs.set(e.pointerId, apres);
  });
  const lacher = (e) => {
    pointeurs.delete(e.pointerId);
    if (pointeurs.size === 0) svg.classList.remove('deplacement');
  };
  svg.addEventListener('pointerup', lacher);
  svg.addEventListener('pointercancel', lacher);
  // Un clic qui suit un glisser ne doit pas ouvrir la fiche d'un équipement.
  svg.addEventListener(
    'click',
    (e) => {
      if (!aGlisse) return;
      aGlisse = false;
      e.stopPropagation();
      e.preventDefault();
    },
    true,
  );

  // Molette (et pincement du pavé tactile, qui arrive comme une molette avec Ctrl).
  svg.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const ligne = e.deltaMode === 1 ? 16 : 1;
      agir(zoomer(etat, Math.exp(-e.deltaY * ligne * 0.0015), position(e), bornes()));
    },
    { passive: false },
  );

  // Clavier : flèches, + et −, 0 pour recentrer.
  zone.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
    const fleches = {
      ArrowLeft: [PAS_CLAVIER_PX, 0],
      ArrowRight: [-PAS_CLAVIER_PX, 0],
      ArrowUp: [0, PAS_CLAVIER_PX],
      ArrowDown: [0, -PAS_CLAVIER_PX],
    };
    if (fleches[e.key]) agir(deplacer(etat, ...fleches[e.key]));
    else if (e.key === '+' || e.key === '=') agir(zoomer(etat, FACTEUR_BOUTON, centreVue(), bornes()));
    else if (e.key === '-' || e.key === '_') agir(zoomer(etat, 1 / FACTEUR_BOUTON, centreVue(), bornes()));
    else if (e.key === '0') ajuster();
    else return;
    e.preventDefault();
  });

  // Boutons + − ⌂.
  boutons.plus?.addEventListener('click', () => agir(zoomer(etat, FACTEUR_BOUTON, centreVue(), bornes())));
  boutons.moins?.addEventListener('click', () => agir(zoomer(etat, 1 / FACTEUR_BOUTON, centreVue(), bornes())));
  boutons.maison?.addEventListener('click', ajuster);

  return {
    lire: () => ({ ...etat }),
    /** Impose un état (la localisation 3D s'en sert) sans compter comme un geste de l'utilisateur. */
    fixer: (nouvelEtat) => {
      etat = { ...nouvelEtat };
      appliquer();
    },
    ajuster,
    vue: () => ({ ...vue }),
    bornes,
  };
}

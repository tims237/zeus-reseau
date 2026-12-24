// Localisation 3D d'un équipement : plan-séquence en vue éclatée (Three.js).
// Une seule horloge `t` (en secondes à vitesse normale) pilote tout : le zoom de la carte 2D,
// le fondu, puis la scène 3D. « Passer », la vitesse et le mode sans animation n'ont donc
// qu'une chose à faire : choisir `t`. Les données de l'API entrent par textContent seulement.
import * as THREE from './vendor/three.module.min.js';
import {
  dureeTotale,
  etageDessine,
  etapesDeLocalisation,
  legendeFinale,
  nombreEtages,
} from './etapes.js';

const CLE_VITESSE = 'zeus.vitesse3d';
const VITESSES = ['0.5', '1', '2'];

// Les couleurs viennent des variables CSS (palette claire ou sombre), lues à chaque ouverture.
let P = null;
function lirePalette() {
  const style = getComputedStyle(document.documentElement);
  const c = (nom) => new THREE.Color(style.getPropertyValue(nom).trim() || '#888888');
  const brand = c('--brand');
  const plot = c('--plot');
  return {
    ok: c('--ok'), lent: c('--warn'), down: c('--down'), off: c('--off'),
    brand, plot, ink: c('--ink'), ink2: c('--ink-2'), line: c('--line'),
    cible: plot.clone().lerp(brand, 0.22), // dalle de l'étage de l'équipement
  };
}
const couleurEtat = (etat) => P[etat] ?? P.off;

// Dimensions de la scène (unités arbitraires).
const H = 3.0; // hauteur d'un étage
const LARGEUR = 9;
const PROFONDEUR = 6;
const RACK = { l: 1.1, h: 2.6, p: 1.1 };
const PLAQUE = { l: 0.95, h: 0.09, p: 0.9 };
const SOULEVEMENT_TOIT = 4.5;
const DECALAGE_ETAGE = 6.5;
const NB_PORTS = 8;
const SORTIE_PLAQUE = RACK.p / 2 + PLAQUE.p / 2 + 0.3; // jusqu'où la plaque sort de la baie
const SOL_ETAGE = 0.16; // épaisseur de la dalle

let session = null; // la localisation en cours, ou null

/** Vrai tant que la vue 3D est ouverte (carte.js s'en sert pour Échap). */
export function localisationActive() {
  return session !== null;
}

function lireVitesse() {
  try {
    const v = window.localStorage.getItem(CLE_VITESSE);
    return VITESSES.includes(v) ? v : '1';
  } catch {
    return '1'; // stockage bloqué : on garde la vitesse normale
  }
}

function ecrireVitesse(v) {
  try {
    window.localStorage.setItem(CLE_VITESSE, v);
  } catch {
    // stockage bloqué : la vitesse ne sera pas retenue, ce n'est pas grave
  }
}

const borne = (x) => Math.min(1, Math.max(0, x));
const adoucir = (x) => x * x * (3 - 2 * x); // départ et arrivée en douceur
const melanger = (a, b, w) => a + (b - a) * w;

/** Numéro de case du port à allumer, d'après les chiffres de son nom (« e1-3 » donne 2). */
function indexDuPort(nom) {
  const chiffres = /(\d+)\s*$/.exec(nom ?? '');
  return chiffres ? (Number(chiffres[1]) + NB_PORTS - 1) % NB_PORTS : 0;
}

/** Contour d'une boîte (arêtes seulement). */
function contour(l, h, p, couleur, opacite = 1) {
  const aretes = new THREE.EdgesGeometry(new THREE.BoxGeometry(l, h, p));
  const matiere = new THREE.LineBasicMaterial({ color: couleur, transparent: true, opacity: opacite });
  return new THREE.LineSegments(aretes, matiere);
}

/** Boîte translucide (murs, halo). */
function verre(l, h, p, couleur, opacite) {
  return new THREE.Mesh(
    new THREE.BoxGeometry(l, h, p),
    new THREE.MeshBasicMaterial({
      color: couleur,
      transparent: true,
      opacity: opacite,
      depthWrite: false,
    }),
  );
}

/** Un étage : dalle, murs de verre, arêtes (en bleu pour l'étage de l'équipement). */
function creerEtage(cible) {
  const g = new THREE.Group();
  const dalle = new THREE.Mesh(
    new THREE.BoxGeometry(LARGEUR, SOL_ETAGE, PROFONDEUR),
    new THREE.MeshLambertMaterial({ color: cible ? P.cible : P.plot }),
  );
  dalle.position.y = SOL_ETAGE / 2;
  const murs = verre(LARGEUR, H - 0.2, PROFONDEUR, cible ? P.brand : P.plot, cible ? 0.08 : 0.1);
  murs.position.y = H / 2;
  const aretes = contour(LARGEUR, H - 0.2, PROFONDEUR, cible ? P.brand : P.ink2);
  aretes.position.y = H / 2;
  g.add(dalle, murs, aretes);
  return g;
}

/** La baie : cadre, graduations en U, porte à charnière. */
function creerBaie() {
  const baie = new THREE.Group();
  const corps = verre(RACK.l, RACK.h, RACK.p, P.ink, 0.1);
  const aretes = contour(RACK.l, RACK.h, RACK.p, P.ink);
  const positions = [];
  for (let u = 0; u <= 60; u += 1) {
    const y = -RACK.h / 2 + (u * RACK.h) / 60;
    const demi = u % 10 === 0 ? RACK.l / 2 : RACK.l / 2.8;
    positions.push(-demi, y, RACK.p / 2, demi, y, RACK.p / 2);
  }
  const graduations = new THREE.BufferGeometry();
  graduations.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  const traits = new THREE.LineSegments(
    graduations,
    new THREE.LineBasicMaterial({ color: P.ink2, transparent: true, opacity: 0.55 }),
  );
  const charniere = new THREE.Group(); // la porte pivote autour de son bord gauche
  charniere.position.set(-RACK.l / 2, 0, RACK.p / 2);
  const porte = new THREE.Mesh(
    new THREE.BoxGeometry(RACK.l, RACK.h, 0.04),
    new THREE.MeshLambertMaterial({ color: P.line, transparent: true, opacity: 0.7 }),
  );
  porte.position.set(RACK.l / 2, 0, 0.02);
  charniere.add(porte);
  baie.add(corps, aretes, traits, charniere);
  return { baie, charniere };
}

/** L'équipement : une plaque colorée par son état, avec une rangée de ports. */
function creerPlaque(etat, indexPort) {
  const plaque = new THREE.Mesh(
    new THREE.BoxGeometry(PLAQUE.l, PLAQUE.h, PLAQUE.p),
    new THREE.MeshLambertMaterial({ color: couleurEtat(etat) }),
  );
  const ports = [];
  for (let i = 0; i < NB_PORTS; i += 1) {
    const port = new THREE.Mesh(
      new THREE.BoxGeometry(0.07, 0.05, 0.03),
      new THREE.MeshBasicMaterial({ color: P.ink }),
    );
    port.position.set(-0.36 + i * 0.1, 0, PLAQUE.p / 2 + 0.015);
    plaque.add(port);
    ports.push(port);
  }
  const halo = verre(0.2, 0.16, 0.05, P.down, 0);
  halo.position.copy(ports[indexPort].position);
  halo.position.z += 0.02;
  plaque.add(halo);
  // Un liseré blanc : la plaque d'un équipement en panne est déjà rouge, le port doit ressortir.
  const liseré = contour(0.2, 0.16, 0.05, 0xffffff, 0);
  liseré.position.copy(halo.position);
  plaque.add(liseré);
  return { plaque, ports, halo, liseré };
}

/** Construit toute la scène pour une localisation. */
function construireScene({ emplacement, etat }, indexPort) {
  const scene = new THREE.Scene();
  scene.add(new THREE.AmbientLight(0xffffff, 1.4));
  const soleil = new THREE.DirectionalLight(0xffffff, 1.2);
  soleil.position.set(6, 12, 9);
  scene.add(soleil);

  const n = nombreEtages(emplacement.etage);
  const cible = etageDessine(emplacement.etage); // sans étage connu : le rez-de-chaussée
  const pile = new THREE.Group(); // les étages restés en place
  const toit = new THREE.Group(); // le toit et les étages au-dessus : ils se soulèvent
  const etageCible = creerEtage(true);
  etageCible.position.y = cible * H;
  for (let i = 0; i < n; i += 1) {
    if (i === cible) continue;
    const etage = creerEtage(false);
    etage.position.y = i * H;
    (i > cible ? toit : pile).add(etage);
  }
  const couvercle = new THREE.Mesh(
    new THREE.BoxGeometry(LARGEUR + 0.5, 0.22, PROFONDEUR + 0.5),
    new THREE.MeshLambertMaterial({ color: P.line }),
  );
  couvercle.position.y = n * H;
  toit.add(couvercle);
  scene.add(pile, toit, etageCible);

  // La salle : un volume dans l'étage de l'équipement (affiché seulement si on connaît son nom).
  const salle = contour(4.2, H - 0.4, 4.4, P.brand, 0);
  salle.position.set(-2.0, H / 2, 0);
  etageCible.add(salle);

  const { baie, charniere } = creerBaie();
  baie.position.set(-2.6, SOL_ETAGE + RACK.h / 2, 0);
  etageCible.add(baie);

  const { plaque, ports, halo, liseré } = creerPlaque(etat, indexPort);
  baie.add(plaque);
  return { scene, n, cible, toit, etageCible, salle, charniere, plaque, ports, halo, liseré };
}

/** Les quatre positions de caméra : vue d'ensemble, étage détaché, baie, plaque sortie. */
function creerCles(n, cible, u) {
  const yEtage = cible * H;
  const xBaie = DECALAGE_ETAGE - 2.6;
  const yBaie = yEtage + SOL_ETAGE + RACK.h / 2; // centre de la baie
  const yPlaque = yBaie - RACK.h / 2 + ((u ?? 30) - 0.5) * (RACK.h / 60);
  const distance = 14 + n * 2.5;
  const V = (x, y, z) => new THREE.Vector3(x, y, z);
  return [
    { pos: V(distance * 0.8, (n * H) / 2 + 6, distance), vise: V(0, n * H * 0.45, 0) },
    { pos: V(DECALAGE_ETAGE + 9, yEtage + 6, 14), vise: V(DECALAGE_ETAGE - 1, yEtage + 1.5, 0) },
    { pos: V(xBaie + 3.6, yBaie + 1.2, 6), vise: V(xBaie, yBaie, 0.3) },
    { pos: V(xBaie + 1.2, yPlaque + 1.3, 5.2), vise: V(xBaie - 0.1, yPlaque, SORTIE_PLAQUE * 0.7) },
  ];
}

/**
 * Ouvre la localisation 3D.
 * `options` : { equipementId, etat, emplacement, incident, vue2d, declencheur }
 * `vue2d` : { zoomer(site, p), reinitialiser() }, fourni par carte.js.
 * Renvoie { ok: true } ou { ok: false, raison } (WebGL absent, emplacement inconnu).
 */
export function lancerLocalisation(options) {
  const { equipementId, etat, emplacement, incident, vue2d, declencheur } = options;
  if (session) return { ok: false, raison: 'deja-ouverte' };
  const etapes = etapesDeLocalisation(emplacement, incident);
  if (etapes.length === 0) return { ok: false, raison: 'emplacement-inconnu' };

  const vue = document.querySelector('#vue3d');
  const conteneur = document.querySelector('#scene3d');
  const legende = document.querySelector('#legende3d');
  const boutonPasser = document.querySelector('#passer3d');
  const choixVitesse = document.querySelector('#vitesse3d');
  const boutonRetour = document.querySelector('#retour3d');

  let renderer;
  P = lirePalette();
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  } catch {
    return { ok: false, raison: 'webgl' };
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  conteneur.replaceChildren(renderer.domElement);
  renderer.domElement.setAttribute('aria-hidden', 'true'); // la légende dit la même chose

  const interfacePort = incident?.interface ?? null;
  const indexPort = indexDuPort(interfacePort);
  const monde = construireScene({ emplacement, etat }, indexPort);
  const parType = Object.fromEntries(etapes.map((e) => [e.type, e]));
  const total = dureeTotale(etapes);
  const cles = creerCles(monde.n, monde.cible, parType.equipement?.u);
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 200);
  const vise = new THREE.Vector3();

  // Avancement (0 à 1, adouci) d'une étape. Une étape absente est « déjà jouée » : son état
  // final s'applique tout de suite, sans animation (sinon la scène ne tiendrait pas ensemble).
  const progres = (type, t) => {
    const e = parType[type];
    return e ? adoucir(borne((t - e.debut) / e.duree)) : 1;
  };

  monde.plaque.visible = Boolean(parType.equipement);
  monde.halo.visible = Boolean(parType.port);
  monde.liseré.visible = Boolean(parType.port);

  let t = 0;
  let vitesse = Number(lireVitesse());
  let image = 0;
  let dernierTemps = performance.now();
  let derniereLegende = '';
  const controleur = new AbortController();
  const { signal } = controleur;

  /** Met la scène (et la carte 2D, et le fondu) dans l'état du temps t, puis dessine. */
  function appliquer(temps) {
    t = temps;
    vue2d.zoomer(parType.zoom.site, progres('zoom', t));
    conteneur.style.opacity = String(progres('fondu', t));

    monde.toit.position.y = SOULEVEMENT_TOIT * progres('toit', t);
    monde.etageCible.position.x = DECALAGE_ETAGE * progres('etage', t);
    monde.salle.material.opacity = parType.salle ? progres('salle', t) : 0;
    monde.charniere.rotation.y = -1.9 * progres('baie', t);
    const u = parType.equipement?.u ?? 1;
    monde.plaque.position.set(
      0,
      -RACK.h / 2 + (u - 0.5) * (RACK.h / 60),
      SORTIE_PLAQUE * progres('equipement', t),
    );
    if (parType.port) {
      const p = progres('port', t);
      const pulsation = 1 + 0.5 * Math.sin(t * 6) * p;
      const allume = monde.ports[indexPort];
      allume.material.color.copy(p > 0 ? P.down : P.ink);
      allume.scale.setScalar(1 + p * 0.8);
      monde.halo.material.opacity = 0.55 * p * pulsation;
      monde.liseré.material.opacity = p;
    }

    const w1 = progres('etage', t);
    const w2 = progres('baie', t);
    const w3 = progres('equipement', t);
    for (const axe of ['x', 'y', 'z']) {
      const mix = (cle) =>
        melanger(
          melanger(melanger(cles[0][cle][axe], cles[1][cle][axe], w1), cles[2][cle][axe], w2),
          cles[3][cle][axe],
          w3,
        );
      camera.position[axe] = mix('pos');
      vise[axe] = mix('vise');
    }
    camera.lookAt(vise);
    renderer.render(monde.scene, camera);

    const texte =
      t >= total
        ? legendeFinale(equipementId, emplacement, incident)
        : ([...etapes].reverse().find((e) => e.debut <= t)?.legende ?? '');
    if (texte !== derniereLegende) {
      derniereLegende = texte;
      legende.textContent = texte; // aria-live : la phrase est annoncée une fois par étape
    }
  }

  function boucle() {
    image = 0;
    const maintenant = performance.now();
    const ecoule = (maintenant - dernierTemps) / 1000;
    dernierTemps = maintenant;
    appliquer(Math.min(total, t + ecoule * vitesse));
    if (t < total) image = window.requestAnimationFrame(boucle); // fini : la boucle s'arrête
  }

  function arreterBoucle() {
    if (image) window.cancelAnimationFrame(image);
    image = 0;
  }

  function redimensionner() {
    const { width, height } = conteneur.getBoundingClientRect();
    renderer.setSize(Math.max(1, width), Math.max(1, height));
    camera.aspect = Math.max(1, width) / Math.max(1, height);
    camera.updateProjectionMatrix();
    renderer.render(monde.scene, camera);
  }

  /** Ferme la 3D et libère tout : boucle, écouteurs, géométries, matières, contexte WebGL. */
  function fermer() {
    if (session === null) return;
    session = null;
    arreterBoucle();
    controleur.abort(); // retire tous les écouteurs d'un coup
    monde.scene.traverse((objet) => {
      objet.geometry?.dispose();
      const matieres = Array.isArray(objet.material) ? objet.material : [objet.material];
      for (const m of matieres) m?.dispose();
    });
    renderer.dispose();
    renderer.forceContextLoss();
    renderer.domElement.remove();
    vue2d.reinitialiser();
    vue.hidden = true;
    for (const id of ['#zone-carte', '#panneau']) document.querySelector(id).inert = false;
    document.body.classList.remove('localisation');
    legende.textContent = '';
    if (declencheur && declencheur.isConnected) declencheur.focus();
  }

  session = { fermer };
  vue.hidden = false;
  document.body.classList.add('localisation');
  for (const id of ['#zone-carte', '#panneau']) document.querySelector(id).inert = true;
  choixVitesse.value = String(vitesse);
  redimensionner();

  window.addEventListener('resize', redimensionner, { signal });
  window.addEventListener(
    'keydown',
    (evenement) => {
      if (evenement.key !== 'Escape') return;
      evenement.preventDefault();
      evenement.stopPropagation(); // carte.js ne doit pas fermer la fiche en même temps
      fermer();
    },
    { signal, capture: true },
  );
  boutonRetour.addEventListener('click', fermer, { signal });
  boutonPasser.addEventListener(
    'click',
    () => {
      arreterBoucle();
      appliquer(total);
    },
    { signal },
  );
  choixVitesse.addEventListener(
    'change',
    () => {
      vitesse = Number(choixVitesse.value);
      ecrireVitesse(choixVitesse.value);
    },
    { signal },
  );
  // Pour les essais dans le navigateur : se placer à un instant précis, sans animation.
  vue.addEventListener(
    'zeus:temps',
    (evenement) => {
      arreterBoucle();
      appliquer(Math.min(total, Math.max(0, Number(evenement.detail))));
    },
    { signal },
  );

  boutonPasser.focus();
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    appliquer(total); // pas d'animation : on montre tout de suite l'état final
  } else {
    appliquer(0);
    dernierTemps = performance.now();
    image = window.requestAnimationFrame(boucle);
  }
  return { ok: true };
}

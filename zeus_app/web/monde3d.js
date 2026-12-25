// La carte du réseau en 3D isométrique, « mode jeu » : une seule scène Three.js.
// Décor repris du prototype « supervision » : grand plateau quadrillé, parcelles en dalles, bâtiments
// (murs, porte de quai, toit coloré selon l'état), équipements « jouets » à trois teintes fixes,
// routes WAN en bande épaisse, pastilles d'état. La caméra est orthographique, angle isométrique.
//
// Honnêteté des données : tout ce qui est dessiné vient de /carte (sites, équipements, états, câbles).
// Il n'y a volontairement ni point qui circule sur les liens ni camionnette de technicien : l'API
// n'a aucune donnée de trafic ni d'intervention, on ne montre donc rien qui puisse le laisser croire.
// Les étages en verre du bâtiment (au clic sur un site) sont une MAQUETTE, pas une donnée.
//
// Rendu à la demande : la boucle ne tourne que pendant une animation (vol de caméra, scan d'arrivée,
// toit qui se soulève, pulsation d'une panne) ; elle s'arrête si l'onglet est caché.
// Sécurité : les noms venus de l'API n'entrent dans la page que par textContent et setAttribute.
import * as THREE from './vendor/three.module.min.js';
import { cleCable } from './comparaison.js';
import {
  adoucir,
  BATIMENT,
  boiteDuMonde,
  borner,
  bornesZoom,
  COULEUR_TYPE,
  directionIso,
  etatDuSite,
  facteurMolette,
  formeDuType,
  hauteurBatiment,
  melanger,
  placerDansParcelle,
  positionVersMonde,
  TAILLE_PARCELLE,
} from './iso.js';
import {
  dureeTotale,
  etageDessine,
  etapesDescente,
  filAriane,
  legendeDescente,
  nombreEtages,
} from './etapes.js';
import { lireVitesse } from './vitesse.js';

const DUREE_VOL_MS = 1200;
const HAUTEUR_MONDE = 3.6; // pour cadrer : les bâtiments les plus hauts
const SEUIL_CLIC_PX = 6;
const PAS_PAN_CLAVIER_PX = 60;
const INTERVALLE_PULSATION_MS = 40;
const MARGE_PLATEAU = 3; // le plateau dépasse des parcelles de 3 unités
const EPAISSEUR_PLATEAU = 0.7;
const HAUT_PARCELLE = 0.3;
const SOULEVEMENT_TOIT = 2.6;
const DUREE_ECLAT_S = 0.8;
const NOMBRE_ETAGES_MAQUETTE = 3;
const GRIS_PANNE = '#8E99A5';

const sansAnimation = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const borne01 = (p) => Math.min(1, Math.max(0, p));
/** Apparition avec un petit rebond : monte à 1, dépasse un peu, revient. */
const rebond = (p) => {
  const x = borne01(p);
  return 1 - (1 - x) ** 3 + Math.sin(x * Math.PI) * 0.12;
};

/** Éclaircit ou assombrit une couleur « #RRGGBB » (comme `shade` du prototype). */
function shade(hex, f) {
  const h = String(hex).replace('#', '').trim();
  if (h.length !== 6) return hex;
  const n = parseInt(h, 16);
  const c = (v) => Math.max(0, Math.min(255, Math.round(v * f)));
  return `rgb(${c(n >> 16)},${c((n >> 8) & 255)},${c(n & 255)})`;
}

/**
 * Crée la carte 3D dans `conteneur` (un élément vide) ; les étiquettes vont dans `couche`.
 * Renvoie null si WebGL est indisponible (la page garde alors la carte SVG).
 * `rappels` : { equipement(id), site(nom), focus(nom|null) }.
 */
export function creerMonde3d({ conteneur, couche, zone, rappels }) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  } catch {
    return null;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  const canvas = renderer.domElement;
  canvas.setAttribute('aria-hidden', 'true'); // les étiquettes (boutons) sont la version accessible
  conteneur.append(canvas);

  const arret = new AbortController();
  const { signal } = arret;
  const aLiberer = []; // géométries, matières et textures à libérer à la fermeture
  const suivre = (objet) => {
    aLiberer.push(objet);
    return objet;
  };

  // ---------- Scène et matières « jouet » ----------
  const scene = new THREE.Scene(); // pas de lumière : chaque face a sa teinte fixe, comme `prism` du prototype
  const P = {}; // la palette lue dans les variables CSS
  const colorations = []; // { jouet, couleur() } : ce qu'il faut recolorer quand le thème change

  /** Trois matières (dessus, côté gauche +z, côté droit +x) pour un volume à teintes fixes. */
  function creerJouet(facteurs = [1.12, 0.86, 0.66], transparent = false) {
    const m = () => suivre(new THREE.MeshBasicMaterial({ transparent }));
    const haut = m();
    const gauche = m();
    const droite = m();
    return {
      haut,
      gauche,
      droite,
      faces: [droite, droite, haut, haut, gauche, gauche], // ordre de BoxGeometry : +x -x +y -y +z -z
      cyl: [gauche, haut, droite], // ordre de CylinderGeometry : flanc, dessus, dessous
      colorer(hex) {
        haut.color.set(shade(hex, facteurs[0]));
        gauche.color.set(shade(hex, facteurs[1]));
        droite.color.set(shade(hex, facteurs[2]));
      },
      opacite(o) {
        for (const x of [haut, gauche, droite]) x.opacity = o;
      },
      profondeur(ecrire) {
        for (const x of [haut, gauche, droite]) x.depthWrite = ecrire;
      },
    };
  }
  /** Un jouet recoloré à chaque changement de thème. */
  function jouetThematique(facteurs, couleur, transparent = false) {
    const jouet = creerJouet(facteurs, transparent);
    colorations.push({ jouet, couleur });
    if (P.ground) jouet.colorer(couleur());
    return jouet;
  }

  const jouetPlateau = jouetThematique([1, 0.88, 0.78], () => P.ground);
  const jouetParcelle = jouetThematique([1, 0.86, 0.76], () => P.plot);
  const jouetToit = {
    ok: jouetThematique([1, 0.8, 0.68], () => P.roof, true),
    lent: jouetThematique([1, 0.8, 0.68], () => P.warn, true),
    down: jouetThematique([1, 0.8, 0.68], () => P.down, true),
  };
  const jouetType = Object.fromEntries(
    Object.entries(COULEUR_TYPE).map(([type, c]) => {
      const j = creerJouet();
      j.colorer(c);
      return [type, j];
    }),
  );
  const jouetPanne = creerJouet();
  jouetPanne.colorer(GRIS_PANNE);

  const matBordure = suivre(new THREE.LineBasicMaterial());
  const matGrille = suivre(new THREE.LineBasicMaterial({ transparent: true, opacity: 0.1 }));
  const matPorte = suivre(new THREE.MeshBasicMaterial({ transparent: true }));
  const matPoteau = suivre(new THREE.MeshBasicMaterial());
  const matRainure = suivre(new THREE.MeshBasicMaterial({ color: '#FFFFFF', transparent: true, opacity: 0.4 }));
  const matVoyant = suivre(new THREE.MeshBasicMaterial({ color: '#FFFFFF', transparent: true, opacity: 0.7 }));
  const matLentille = suivre(new THREE.MeshBasicMaterial({ color: '#1B232C' }));
  const matVerre = suivre(new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.3, depthWrite: false }));
  const matVerreContour = suivre(new THREE.LineBasicMaterial({ transparent: true, opacity: 0.8 }));
  const matPick = suivre(new THREE.MeshBasicMaterial({ visible: false }));
  // Liens : route WAN (bord + bande), trait LAN, trait bleu au centre d'une route, pointillé rouge si coupé.
  const liensMat = {
    routeBord: suivre(new THREE.MeshBasicMaterial({ transparent: true })),
    route: suivre(new THREE.MeshBasicMaterial({ transparent: true })),
    ok: suivre(new THREE.MeshBasicMaterial({ transparent: true })),
    lan: suivre(new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.6 })),
    coupe: suivre(new THREE.MeshBasicMaterial({ transparent: true })),
  };
  const opaciteDeBase = { routeBord: 1, route: 1, ok: 1, lan: 0.6, coupe: 1 };
  const reglerOpaciteLiens = (p) => {
    for (const [nom, m] of Object.entries(liensMat)) m.opacity = opaciteDeBase[nom] * p;
  };

  /** Relit les variables CSS (thème clair ou sombre) et recolore tout ce qui en dépend. */
  function appliquerPalette() {
    const style = getComputedStyle(document.documentElement);
    for (const nom of [
      'bg', 'ground', 'plot', 'plot-edge', 'ink', 'ink-2', 'line', 'brand',
      'ok', 'warn', 'down', 'off', 'roof', 'wall', 'wan', 'wan-edge',
    ]) {
      P[nom] = style.getPropertyValue(`--${nom}`).trim() || '#888888';
    }
    for (const { jouet, couleur } of colorations) jouet.colorer(couleur());
    matBordure.color.set(P['plot-edge']);
    matGrille.color.set(P.ink);
    matPorte.color.set(shade(P.wall, 0.62));
    matPoteau.color.set(P['ink-2']);
    matVerre.color.set(P.brand);
    matVerreContour.color.set(P.brand);
    liensMat.routeBord.color.set(P['wan-edge']);
    liensMat.route.color.set(P.wan);
    liensMat.ok.color.set(P.brand);
    liensMat.lan.color.set(P.brand);
    liensMat.coupe.color.set(P.down);
    demander();
  }

  // Géométries partagées (un seul exemplaire chacune, mises à l'échelle par les maillages).
  const geoBoite = suivre(new THREE.BoxGeometry(1, 1, 1));
  const geoDisque = suivre(new THREE.CylinderGeometry(0.5, 0.5, 1, 28));
  const geoParcelle = suivre(new THREE.BoxGeometry(TAILLE_PARCELLE, HAUT_PARCELLE, TAILLE_PARCELLE).translate(0, HAUT_PARCELLE / 2, 0));
  const geoMur = suivre(new THREE.BoxGeometry(BATIMENT.cote, 1, BATIMENT.cote).translate(0, 0.5, 0));
  const geoToit = suivre(new THREE.BoxGeometry(BATIMENT.cote + 0.3, 0.2, BATIMENT.cote + 0.3));
  const geoEtage = suivre(new THREE.BoxGeometry(BATIMENT.cote, 0.06, BATIMENT.cote));
  const geoEtageContour = suivre(new THREE.EdgesGeometry(geoEtage));
  const geoPorte = suivre(new THREE.BoxGeometry(0.9, 1.0, 0.03));
  const geoPoteau = suivre(new THREE.CylinderGeometry(0.04, 0.04, 1, 8).translate(0, 0.5, 0));
  const geoAntenne = suivre(new THREE.CylinderGeometry(0.03, 0.03, 0.5, 8).translate(0, 0.25, 0));
  const geoPlan = suivre(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2));
  const geoContourParcelle = suivre(
    new THREE.BufferGeometry().setFromPoints(
      [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => new THREE.Vector3((a * TAILLE_PARCELLE) / 2, HAUT_PARCELLE + 0.004, (b * TAILLE_PARCELLE) / 2)),
    ),
  );
  const geoContourMarque = suivre(
    new THREE.BufferGeometry().setFromPoints([[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => new THREE.Vector3(a / 2, 0, b / 2))),
  );

  // Ombre portée douce : un dégradé radial noir transparent, posé sous chaque équipement.
  const texOmbre = (() => {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const g = c.getContext('2d');
    const degrade = g.createRadialGradient(32, 32, 2, 32, 32, 31);
    degrade.addColorStop(0, 'rgba(0,0,0,.34)');
    degrade.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = degrade;
    g.fillRect(0, 0, 64, 64);
    return suivre(new THREE.CanvasTexture(c));
  })();
  const matOmbre = suivre(
    new THREE.MeshBasicMaterial({ map: texOmbre, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }),
  );

  // ---------- Caméra isométrique ----------
  const dir = new THREE.Vector3(...Object.values(directionIso()));
  const camera = new THREE.OrthographicCamera(-10, 10, 10, -10, -300, 300);
  const vue = { cible: new THREE.Vector3(), zoom: 1 };
  let visibleTout = 40; // hauteur de monde visible quand le zoom vaut 1 (tout le réseau)
  let boite = boiteDuMonde([]);
  let largeurPx = 1;
  let hauteurPx = 1;

  function placerCamera() {
    const ratio = largeurPx / hauteurPx;
    camera.left = (-visibleTout * ratio) / 2;
    camera.right = (visibleTout * ratio) / 2;
    camera.top = visibleTout / 2;
    camera.bottom = -visibleTout / 2;
    camera.zoom = vue.zoom;
    camera.position.copy(vue.cible).addScaledVector(dir, 80);
    camera.lookAt(vue.cible);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }

  /** Cadre tout le réseau (plateau compris) : renvoie l'état de caméra « vue d'ensemble ». */
  function vueEnsemble() {
    const b = {
      minX: boite.minX - MARGE_PLATEAU,
      maxX: boite.maxX + MARGE_PLATEAU,
      minZ: boite.minZ - MARGE_PLATEAU,
      maxZ: boite.maxZ + MARGE_PLATEAU,
    };
    const cible = new THREE.Vector3((b.minX + b.maxX) / 2, 0.6, (b.minZ + b.maxZ) / 2);
    const test = new THREE.OrthographicCamera(-1, 1, 1, -1, -300, 300);
    test.position.copy(cible).addScaledVector(dir, 80);
    test.lookAt(cible);
    test.updateMatrixWorld();
    const inverse = test.matrixWorldInverse;
    let [minX, maxX, minY, maxY] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const x of [b.minX, b.maxX]) {
      for (const z of [b.minZ, b.maxZ]) {
        for (const y of [-EPAISSEUR_PLATEAU, HAUTEUR_MONDE]) {
          const p = new THREE.Vector3(x, y, z).applyMatrix4(inverse);
          minX = Math.min(minX, p.x);
          maxX = Math.max(maxX, p.x);
          minY = Math.min(minY, p.y);
          maxY = Math.max(maxY, p.y);
        }
      }
    }
    const ratio = largeurPx / hauteurPx;
    visibleTout = Math.max((maxY - minY) * 1.1, ((maxX - minX) * 1.1) / ratio, 12);
    return { cible, zoom: 1 };
  }

  function redimensionner() {
    const r = conteneur.getBoundingClientRect();
    largeurPx = Math.max(1, r.width);
    hauteurPx = Math.max(1, r.height);
    renderer.setSize(largeurPx, hauteurPx);
    if (!aBouge && sites.size > 0) {
      const v = vueEnsemble();
      vue.cible.copy(v.cible);
      vue.zoom = v.zoom;
    }
    placerCamera();
    demander();
  }
  new ResizeObserver(redimensionner).observe(conteneur);

  // ---------- Éléments affichés ----------
  const sites = new Map(); // nom → { groupe, parcelle, mur, toit, …, etiquette, centre, etat, eclat, donnees }
  const equipements = new Map(); // id → { groupe, corpsGroupe, corpsMesh, pick, ombre, pastille, etiquette, site, type, etat }
  const liens = new Map(); // clé → { groupe, signature }
  const coucheLiens = new THREE.Group();
  scene.add(coucheLiens);

  // Plateau épais + quadrillage : il couvre toutes les parcelles avec une marge.
  const plateau = new THREE.Mesh(geoBoite, jouetPlateau.faces);
  scene.add(plateau);
  let grille = null;
  let signaturePlateau = '';
  function majPlateau() {
    const signature = `${boite.minX},${boite.maxX},${boite.minZ},${boite.maxZ}`;
    if (signature === signaturePlateau) return;
    signaturePlateau = signature;
    const x0 = boite.minX - MARGE_PLATEAU;
    const x1 = boite.maxX + MARGE_PLATEAU;
    const z0 = boite.minZ - MARGE_PLATEAU;
    const z1 = boite.maxZ + MARGE_PLATEAU;
    plateau.scale.set(x1 - x0, EPAISSEUR_PLATEAU, z1 - z0);
    plateau.position.set((x0 + x1) / 2, -EPAISSEUR_PLATEAU / 2, (z0 + z1) / 2);
    const points = [];
    for (let x = Math.ceil(x0 / 2) * 2; x <= x1; x += 2) points.push(new THREE.Vector3(x, 0.004, z0), new THREE.Vector3(x, 0.004, z1));
    for (let z = Math.ceil(z0 / 2) * 2; z <= z1; z += 2) points.push(new THREE.Vector3(x0, 0.004, z), new THREE.Vector3(x1, 0.004, z));
    if (grille) {
      scene.remove(grille);
      grille.geometry.dispose();
    }
    grille = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(points), matGrille);
    scene.add(grille);
  }

  // Losanges au sol : un léger au survol, un marqué sur l'équipement sélectionné.
  function creerMarque() {
    const matFond = suivre(new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.2, depthWrite: false, side: THREE.DoubleSide }));
    const matContour = suivre(new THREE.LineBasicMaterial());
    const groupe = new THREE.Group();
    const fond = new THREE.Mesh(geoPlan, matFond);
    const contour = new THREE.LineLoop(geoContourMarque, matContour);
    groupe.add(fond, contour);
    groupe.visible = false;
    scene.add(groupe);
    return { groupe, matFond, matContour };
  }
  const marqueSurvol = creerMarque();
  const marqueSelection = creerMarque();
  const marquesRecherche = []; // losanges ambre sous les résultats de la recherche (réserve réutilisée)
  let surlignes = [];

  let aBouge = false; // l'utilisateur a déplacé la vue : on ne recadre plus tout seul
  let siteFocus = null;
  let siteEtiquete = null; // le site dont on affiche les équipements (après le vol)
  let vueAvantFocus = null;
  let survol = null;
  let selection = null;

  function bouton(classe, texte, etiquetteAria, auClic) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = classe;
    b.textContent = texte;
    b.setAttribute('aria-label', etiquetteAria);
    b.addEventListener('click', auClic, { signal });
    couche.append(b);
    return b;
  }

  function creerSite(nom) {
    const groupe = new THREE.Group();
    const parcelle = new THREE.Mesh(geoParcelle, jouetParcelle.faces);
    const contour = new THREE.LineLoop(geoContourParcelle, matBordure);
    // Le bâtiment : murs (matières propres au site, pour devenir translucides au clic), porte, toit séparé.
    const jouetMur = creerJouet([1, 0.9, 0.8], true);
    jouetMur.colorer(P.wall);
    colorations.push({ jouet: jouetMur, couleur: () => P.wall });
    const mur = new THREE.Mesh(geoMur, jouetMur.faces);
    mur.position.set(BATIMENT.x, HAUT_PARCELLE, BATIMENT.z);
    const porte = new THREE.Mesh(geoPorte, matPorte);
    porte.position.set(BATIMENT.x, HAUT_PARCELLE + 0.5, BATIMENT.z + BATIMENT.cote / 2 + 0.016);
    const toit = new THREE.Mesh(geoToit, jouetToit.ok.faces);
    // Étages en verre de la maquette : cachés tant que le site n'est pas ouvert.
    const etages = [];
    for (let i = 0; i < NOMBRE_ETAGES_MAQUETTE; i += 1) {
      const etage = new THREE.Group();
      etage.add(new THREE.Mesh(geoEtage, matVerre), new THREE.LineSegments(geoEtageContour, matVerreContour));
      etage.visible = false;
      groupe.add(etage);
      etages.push(etage);
    }
    for (const objet of [parcelle, mur, toit, porte]) objet.userData.site = nom;
    groupe.add(parcelle, contour, mur, porte, toit);
    scene.add(groupe);
    const etiquette = bouton('etiquette etiquette-site', nom, `Zoomer sur le site ${nom}`, () => rappels.site(nom));
    const entree = {
      groupe, parcelle, mur, jouetMur, porte, toit, etages, etiquette,
      centre: { x: 0, z: 0 }, etat: 'ok', donnees: null, hauteur: 2, yToit: 0,
      eclat: { v: 0, cible: 0 },
    };
    sites.set(nom, entree);
    return entree;
  }

  /** Toit qui se soulève, murs qui deviennent du verre, étages qui se détachent : v va de 0 à 1. */
  function appliquerEclat(s) {
    const e = adoucir(s.eclat.v);
    s.toit.position.set(BATIMENT.x, s.yToit + SOULEVEMENT_TOIT * e, BATIMENT.z);
    s.jouetMur.opacite(1 - 0.78 * e);
    s.jouetMur.profondeur(e < 0.01);
    s.porte.visible = e < 0.15;
    s.etages.forEach((etage, i) => {
      etage.visible = !s.descente && e > 0.02; // pendant la descente, ce sont les vrais étages
      etage.position.set(
        BATIMENT.x,
        HAUT_PARCELLE + (s.hauteur * (i + 1)) / (NOMBRE_ETAGES_MAQUETTE + 1) + i * 0.5 * e,
        BATIMENT.z,
      );
    });
  }

  function viserEclat(nom, cible) {
    const s = sites.get(nom);
    if (!s) return;
    s.eclat.cible = cible;
    if (sansAnimation()) {
      s.eclat.v = cible;
      appliquerEclat(s);
    }
    demander();
  }

  /** Fait avancer les éclatements en cours ; renvoie vrai s'il en reste un. */
  function animerEclats(dt) {
    let reste = false;
    for (const s of sites.values()) {
      const { eclat } = s;
      if (eclat.pilote || eclat.v === eclat.cible) continue; // la descente pilote elle-même
      const pas = dt / DUREE_ECLAT_S;
      eclat.v = eclat.v < eclat.cible ? Math.min(eclat.cible, eclat.v + pas) : Math.max(eclat.cible, eclat.v - pas);
      appliquerEclat(s);
      if (eclat.v !== eclat.cible) reste = true;
    }
    return reste;
  }

  /** Le corps d'un équipement : un jouet par type, avec ses détails (rainures, voyants, antennes). */
  function creerCorps(id, type) {
    const f = formeDuType(type);
    const jouet = jouetType[type] ?? jouetType.inconnu;
    const g = new THREE.Group();
    const disque = f.forme === 'disque';
    const mesh = new THREE.Mesh(disque ? geoDisque : geoBoite, disque ? jouet.cyl : jouet.faces);
    mesh.scale.set(f.l, f.h, f.p);
    mesh.position.y = f.y + f.h / 2;
    g.add(mesh);
    const ajouter = (geo, mat, x, y, z, ex = 1, ey = 1, ez = 1) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.scale.set(ex, ey, ez);
      g.add(m);
    };
    if (type === 'serveur') {
      for (let k = 1; k < 5; k += 1) ajouter(geoBoite, matRainure, 0, f.y + (f.h * k) / 5, f.p / 2 + 0.01, f.l * 1.02, 0.025, 0.03);
    } else if (type === 'switch') {
      for (let k = 0; k < 6; k += 1) {
        ajouter(geoBoite, matVoyant, -f.l / 2 + 0.17 + (k * (f.l - 0.34)) / 5, f.y + f.h * 0.45, f.p / 2 + 0.012, 0.09, 0.09, 0.03);
      }
    } else if (type === 'routeur') {
      for (const sens of [-1, 1]) ajouter(geoAntenne, matPoteau, sens * (f.l / 2 - 0.22), f.y + f.h, -f.p / 2 + 0.2);
    } else if (type === 'camera') {
      ajouter(geoBoite, matLentille, 0, f.y + f.h * 0.5, f.p / 2 + 0.02, 0.2, 0.2, 0.05);
    }
    for (const enfant of g.children) enfant.userData.equipement = id;
    return { groupe: g, mesh, f, disque };
  }

  function creerEquipement(id) {
    const groupe = new THREE.Group();
    const ombre = new THREE.Mesh(geoPlan, matOmbre);
    ombre.position.set(0.12, 0.012, 0.16);
    ombre.renderOrder = -1;
    const poteau = new THREE.Mesh(geoPoteau, matPoteau);
    poteau.visible = false;
    const pick = new THREE.Mesh(geoBoite, matPick); // une boîte invisible un peu plus grande : cible de clic
    pick.userData.equipement = id;
    groupe.add(ombre, poteau, pick);
    scene.add(groupe);
    const pastille = document.createElement('span');
    pastille.className = 'pastille';
    pastille.setAttribute('aria-hidden', 'true');
    couche.append(pastille);
    const etiquette = bouton('etiquette etiquette-eq', id, `Fiche de ${id}`, () => rappels.equipement(id));
    const entree = {
      groupe, corpsGroupe: null, corpsMesh: null, disque: false, pick, ombre, poteau, pastille, etiquette,
      site: null, type: null, etat: 'ok', donnees: null,
    };
    equipements.set(id, entree);
    return entree;
  }

  function colorerCorps(e) {
    if (!e.corpsMesh) return;
    const jouet = e.etat === 'down' ? jouetPanne : (jouetType[e.type] ?? jouetType.inconnu);
    e.corpsMesh.material = e.disque ? jouet.cyl : jouet.faces;
  }

  function poserCorps(id, entree, type) {
    if (entree.type === type) return;
    if (entree.corpsGroupe) entree.groupe.remove(entree.corpsGroupe);
    const corps = creerCorps(id, type);
    entree.corpsGroupe = corps.groupe;
    entree.corpsMesh = corps.mesh;
    entree.disque = corps.disque;
    entree.groupe.add(corps.groupe);
    const { f } = corps;
    entree.poteau.visible = f.y > 0;
    entree.poteau.scale.y = f.y;
    entree.ombre.scale.set(f.l * 1.5, 1, f.p * 1.5);
    entree.pick.scale.set(f.l + 0.3, f.y + f.h + 0.3, f.p + 0.3);
    entree.pick.position.y = (f.y + f.h) / 2;
    entree.type = type;
  }

  function supprimerSite(nom) {
    const s = sites.get(nom);
    if (!s) return;
    scene.remove(s.groupe);
    s.etiquette.remove();
    sites.delete(nom);
  }

  function supprimerEquipement(id) {
    const e = equipements.get(id);
    if (!e) return;
    scene.remove(e.groupe);
    e.etiquette.remove();
    e.pastille.remove();
    equipements.delete(id);
  }

  // ---------- Liens : routes WAN et traits LAN posés au sol ----------
  function tracerLien(cle, a, b, wan, coupe) {
    const signature = `${a.x},${a.z}|${b.x},${b.z}|${wan}|${coupe}`;
    let l = liens.get(cle);
    if (l && l.signature === signature) return;
    if (!l) {
      l = { groupe: new THREE.Group(), signature: '', a, b, wan, coupe };
      coucheLiens.add(l.groupe);
      liens.set(cle, l);
    }
    l.groupe.clear(); // les géométries sont partagées : rien à libérer
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const longueur = Math.hypot(dx, dz);
    const angle = Math.atan2(dx, dz);
    const milieu = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
    const bande = (largeur, haut, mat, decalage = 0, long = longueur) => {
      const m = new THREE.Mesh(geoBoite, mat);
      m.scale.set(largeur, haut, long);
      m.position.set(milieu.x + Math.sin(angle) * decalage, haut / 2, milieu.z + Math.cos(angle) * decalage);
      m.rotation.y = angle;
      l.groupe.add(m);
    };
    const pointille = (largeur, haut) => {
      for (let t = 0; t < longueur; t += 1) {
        const long = Math.min(0.5, longueur - t);
        bande(largeur, haut, liensMat.coupe, -longueur / 2 + t + long / 2, long);
      }
    };
    if (wan) {
      bande(0.95, HAUT_PARCELLE + 0.012, liensMat.routeBord);
      bande(0.75, HAUT_PARCELLE + 0.018, liensMat.route);
      if (coupe) pointille(0.14, HAUT_PARCELLE + 0.024);
      else bande(0.1, HAUT_PARCELLE + 0.024, liensMat.ok);
    } else if (coupe) {
      pointille(0.16, HAUT_PARCELLE + 0.018);
    } else {
      bande(0.14, HAUT_PARCELLE + 0.018, liensMat.lan);
    }
    l.signature = signature;
    Object.assign(l, { a, b, wan, coupe });
  }

  // ---------- Mise à jour par identifiant ----------
  /** Applique la carte : ajoute, déplace, recolore et retire seulement ce qui a changé. */
  function mettreAJour(carte, diff, premier) {
    boite = boiteDuMonde(carte.sites);
    majPlateau();
    for (const nom of diff.sites.retires) supprimerSite(nom);
    for (const id of diff.equipements.retires) supprimerEquipement(id);
    const nouveaux = [];
    const pointsEquipements = new Map();

    for (const donneesSite of carte.sites) {
      const existait = sites.has(donneesSite.nom);
      const s = sites.get(donneesSite.nom) ?? creerSite(donneesSite.nom);
      if (!existait) nouveaux.push({ type: 'site', nom: donneesSite.nom, objet: s.groupe });
      s.donnees = donneesSite;
      s.centre = positionVersMonde(donneesSite.position);
      s.groupe.position.set(s.centre.x, 0, s.centre.z);
      s.etat = etatDuSite(donneesSite.equipements);
      s.toit.material = jouetToit[s.etat].faces;
      s.etiquette.dataset.etat = s.etat;
      s.hauteur = hauteurBatiment(donneesSite.equipements.length);
      s.mur.scale.y = s.hauteur;
      s.yToit = HAUT_PARCELLE + s.hauteur + 0.1;
      appliquerEclat(s);

      const places = placerDansParcelle(donneesSite.equipements);
      for (const donnees of donneesSite.equipements) {
        const dejaLa = equipements.has(donnees.id);
        const e = equipements.get(donnees.id) ?? creerEquipement(donnees.id);
        if (!dejaLa) nouveaux.push({ type: 'equipement', site: donneesSite.nom, objet: e.groupe });
        poserCorps(donnees.id, e, donnees.type);
        e.site = donneesSite.nom;
        e.donnees = donnees;
        e.etat = donnees.etat;
        e.pastille.dataset.etat = donnees.etat;
        colorerCorps(e);
        const p = places.get(donnees.id);
        e.groupe.position.set(s.centre.x + p.x, HAUT_PARCELLE, s.centre.z + p.z);
        pointsEquipements.set(donnees.id, { x: s.centre.x + p.x, z: s.centre.z + p.z });
        e.etiquette.setAttribute('aria-label', `Fiche de ${donnees.id}, ${donnees.type}, état ${donnees.etat}`);
      }
    }

    const voulus = new Set();
    for (const lien of carte.liens) {
      const a = pointsEquipements.get(lien.equipement_a);
      const b = pointsEquipements.get(lien.equipement_b);
      if (!a || !b) continue;
      const ea = equipements.get(lien.equipement_a);
      const eb = equipements.get(lien.equipement_b);
      const cle = cleCable(lien);
      voulus.add(cle);
      tracerLien(cle, a, b, ea.site !== eb.site, ea.etat === 'down' || eb.etat === 'down' || lien.etat === 'coupe');
    }
    for (const [cle, l] of liens) {
      if (voulus.has(cle)) continue;
      coucheLiens.remove(l.groupe);
      liens.delete(cle);
    }

    if (premier || (!aBouge && vue.zoom === 1)) {
      const v = vueEnsemble();
      vue.cible.copy(v.cible);
      vue.zoom = v.zoom;
    }
    placerCamera();
    if (premier && !sansAnimation() && !document.hidden) demarrerScan(nouveaux);
    demander();
  }

  // ---------- Scan d'arrivée (premier chargement seulement) ----------
  // Les sites sortent du plateau un par un (petit rebond de 0,4 s), puis leurs équipements, puis les liens.
  let scan = null; // { t0, elements: [{ objet, debut, duree, mode }], fin }
  function demarrerScan(nouveaux) {
    const elements = [];
    const debutSite = new Map();
    nouveaux
      .filter((n) => n.type === 'site')
      .forEach((n, k) => {
        n.objet.scale.y = 0;
        debutSite.set(n.nom, k * 450);
        elements.push({ objet: n.objet, debut: k * 450, duree: 420, mode: 'hauteur' });
      });
    const compte = new Map();
    for (const n of nouveaux.filter((x) => x.type === 'equipement')) {
      n.objet.scale.setScalar(0);
      const j = compte.get(n.site) ?? 0;
      compte.set(n.site, j + 1);
      elements.push({ objet: n.objet, debut: (debutSite.get(n.site) ?? 0) + 280 + j * 70, duree: 420, mode: 'tout' });
    }
    const finObjets = Math.max(0, ...elements.map((e) => e.debut + e.duree));
    reglerOpaciteLiens(0);
    elements.push({ objet: null, debut: finObjets, duree: 500, mode: 'liens' });
    scan = { t0: performance.now(), elements, fin: finObjets + 500 };
    document.querySelector('#passer-animation').hidden = false;
  }

  function appliquerScan(ecoule) {
    for (const e of scan.elements) {
      const p = (ecoule - e.debut) / e.duree;
      if (e.mode === 'hauteur') e.objet.scale.y = rebond(p);
      else if (e.mode === 'tout') e.objet.scale.setScalar(rebond(p));
      else reglerOpaciteLiens(borne01(p));
    }
  }

  function finirScan() {
    if (!scan) return;
    appliquerScan(scan.fin + 1000);
    scan = null;
    document.querySelector('#passer-animation').hidden = true;
    demander();
  }

  // ---------- Vol de caméra ----------
  let vol = null; // { de, vers, t0, duree, apres }
  const copie = () => ({ x: vue.cible.x, y: vue.cible.y, z: vue.cible.z, zoom: vue.zoom });

  function volerVers(etat, apres) {
    const duree = sansAnimation() ? 0 : DUREE_VOL_MS / Number(lireVitesse());
    if (duree === 0) {
      vue.cible.set(etat.x, etat.y, etat.z);
      vue.zoom = etat.zoom;
      vol = null;
      placerCamera();
      apres?.();
      demander();
      return;
    }
    vol = { de: copie(), vers: etat, t0: performance.now(), duree, apres };
    demander();
  }

  function avancerVol(maintenant) {
    const p = adoucir((maintenant - vol.t0) / vol.duree);
    vue.cible.set(
      melanger(vol.de.x, vol.vers.x, p),
      melanger(vol.de.y, vol.vers.y, p),
      melanger(vol.de.z, vol.vers.z, p),
    );
    vue.zoom = vol.de.zoom * (vol.vers.zoom / vol.de.zoom) ** p; // zoom régulier à l'œil
    placerCamera();
    if (maintenant - vol.t0 >= vol.duree) {
      const { apres } = vol;
      vol = null;
      apres?.();
    }
  }

  function finirVol() {
    if (!vol) return;
    const { vers, apres } = vol;
    vol = null;
    vue.cible.set(vers.x, vers.y, vers.z);
    vue.zoom = vers.zoom;
    placerCamera();
    apres?.();
    demander();
  }

  /**
   * Cadre toute la parcelle (sol + bâtiment, toit soulevé compris) avec une marge : on projette les
   * 8 coins de la boîte du site sur les axes de l'écran, puis on choisit le zoom d'après le canvas.
   */
  const etatSite = (nom) => {
    const s = sites.get(nom);
    const nb = s.donnees?.equipements.length ?? 0;
    const haut = HAUT_PARCELLE + hauteurBatiment(nb) + 0.2 + SOULEVEMENT_TOIT;
    const droite = new THREE.Vector3(dir.z, 0, -dir.x).normalize();
    const vertical = new THREE.Vector3().crossVectors(dir, droite).normalize();
    const centre = new THREE.Vector3(s.centre.x, haut / 2, s.centre.z);
    const demi = TAILLE_PARCELLE / 2;
    let [minR, maxR, minU, maxU] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const dx of [-demi, demi]) {
      for (const dz of [-demi, demi]) {
        for (const y of [0, haut]) {
          const d = new THREE.Vector3(s.centre.x + dx, y, s.centre.z + dz).sub(centre);
          const r = d.dot(droite);
          const u = d.dot(vertical);
          [minR, maxR] = [Math.min(minR, r), Math.max(maxR, r)];
          [minU, maxU] = [Math.min(minU, u), Math.max(maxU, u)];
        }
      }
    }
    const ratio = largeurPx / hauteurPx;
    const zoom = Math.min(
      (visibleTout * ratio) / ((maxR - minR) * 1.2), // marge de 20 % en largeur
      visibleTout / ((maxU - minU) * 1.3), // un peu plus en hauteur : étiquettes au-dessus
    );
    const cible = centre
      .addScaledVector(droite, (minR + maxR) / 2)
      .addScaledVector(vertical, (minU + maxU) / 2);
    const bornes = bornesZoom(visibleTout);
    return { x: cible.x, y: cible.y, z: cible.z, zoom: borner(zoom, bornes.min, bornes.max) };
  };

  function focaliser(nom) {
    if (!sites.has(nom) || siteFocus === nom) return;
    finDescente();
    if (siteFocus === null) vueAvantFocus = copie();
    else viserEclat(siteFocus, 0); // on passe d'un site à un autre : l'ancien se referme
    siteFocus = nom;
    siteEtiquete = null;
    aBouge = true;
    rappels.focus(nom);
    volerVers(etatSite(nom), () => {
      siteEtiquete = nom;
      viserEclat(nom, 1); // une fois la caméra arrivée : le toit se soulève, les étages se détachent
      demander();
    });
  }

  function retourReseau() {
    finDescente();
    if (siteFocus === null) return;
    viserEclat(siteFocus, 0);
    siteFocus = null;
    siteEtiquete = null;
    rappels.focus(null);
    const v = vueEnsemble();
    volerVers(vueAvantFocus ?? { x: v.cible.x, y: v.cible.y, z: v.cible.z, zoom: 1 });
    vueAvantFocus = null;
  }

  // ---------- Descente jusqu'au port, dans la même scène ----------
  // Une seule horloge `t` (secondes à vitesse normale) pilote tout : vol vers le site, toit soulevé, étage,
  // baie qui s'ouvre, équipement qui sort à son U, port qui clignote. « Passer » et le mode sans animation
  // ne font que choisir `t`. Les étages sont dessinés d'après le vrai numéro d'étage ; une donnée absente
  // (étage, baie, U, port) saute l'étape : la scène ne dit que ce que l'API sait.
  const RACK = { l: 1.1, h: 2.6, p: 1.1 };
  const PLAQUE = { l: 0.95, h: 0.09, p: 0.9 };
  const NB_PORTS = 8;
  const SORTIE_PLAQUE = RACK.p / 2 + PLAQUE.p / 2 + 0.3;
  let desc = null;

  /** Case du port à allumer d'après les chiffres de son nom (schématique, comme l'ancienne localisation). */
  const indexDuPort = (nom) => {
    const chiffres = /(\d+)\s*$/.exec(nom ?? '');
    return chiffres ? (Number(chiffres[1]) + NB_PORTS - 1) % NB_PORTS : 0;
  };
  const melangerCle = (a, b, w) => ({
    x: melanger(a.x, b.x, w),
    y: melanger(a.y, b.y, w),
    z: melanger(a.z, b.z, w),
    zoom: a.zoom * (b.zoom / a.zoom) ** w,
  });

  function descendre({ equipementId, emplacement, incident, etat }) {
    const etapes = etapesDescente(emplacement, incident);
    if (etapes.length === 0 || !sites.has(emplacement.site)) return { ok: false, raison: 'emplacement-inconnu' };
    finDescente();
    finirScan();
    const nom = emplacement.site;
    const s = sites.get(nom);
    if (siteFocus === null) vueAvantFocus = copie();
    else if (siteFocus !== nom) viserEclat(siteFocus, 0);
    siteFocus = nom;
    siteEtiquete = null;
    aBouge = true;
    vol = null;
    rappels.focus(nom);

    const n = nombreEtages(emplacement.etage);
    const cible = etageDessine(emplacement.etage);
    const hEtage = s.hauteur / n;
    const echelle = (hEtage * 0.8) / RACK.h; // le rack tient dans la hauteur de l'étage
    const geos = [];
    const mats = [];
    const geo = (g) => {
      geos.push(g);
      return g;
    };
    const mat = (m) => {
      mats.push(m);
      return m;
    };
    const groupe = new THREE.Group();
    groupe.position.set(BATIMENT.x, HAUT_PARCELLE, BATIMENT.z);
    s.groupe.add(groupe);

    const matCible = mat(new THREE.MeshBasicMaterial({ color: P.brand, transparent: true, opacity: 0.5, depthWrite: false }));
    const dalles = [];
    for (let i = 0; i < n; i += 1) {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(geoEtage, i === cible ? matCible : matVerre), new THREE.LineSegments(geoEtageContour, matVerreContour));
      groupe.add(g);
      dalles.push(g);
    }

    // La baie (cadre translucide, graduations en U, porte à charnière) et la plaque de l'équipement.
    const matInk = mat(new THREE.MeshBasicMaterial({ color: P.ink, transparent: true, opacity: 0.14, depthWrite: false }));
    const matTrait = mat(new THREE.LineBasicMaterial({ color: P.ink }));
    const matGrad = mat(new THREE.LineBasicMaterial({ color: P['ink-2'], transparent: true, opacity: 0.55 }));
    const matPorte2 = mat(new THREE.MeshBasicMaterial({ color: P.line, transparent: true, opacity: 0.7 }));
    const detail = new THREE.Group();
    detail.position.set(-0.55, cible * hEtage + 0.06, 0);
    detail.scale.setScalar(echelle);
    groupe.add(detail);
    const baie = new THREE.Group();
    baie.position.y = RACK.h / 2;
    const gradPos = [];
    for (let u = 0; u <= 60; u += 1) {
      const y = -RACK.h / 2 + (u * RACK.h) / 60;
      const demi = u % 10 === 0 ? RACK.l / 2 : RACK.l / 2.8;
      gradPos.push(-demi, y, RACK.p / 2, demi, y, RACK.p / 2);
    }
    const geoGrad = geo(new THREE.BufferGeometry());
    geoGrad.setAttribute('position', new THREE.Float32BufferAttribute(gradPos, 3));
    const geoRack = geo(new THREE.BoxGeometry(RACK.l, RACK.h, RACK.p));
    const geoRackAretes = geo(new THREE.EdgesGeometry(geoRack));
    const geoPorteRack = geo(new THREE.BoxGeometry(RACK.l, RACK.h, 0.04));
    const charniere = new THREE.Group(); // la porte pivote autour de son bord gauche
    charniere.position.set(-RACK.l / 2, 0, RACK.p / 2);
    const porteRack = new THREE.Mesh(geoPorteRack, matPorte2);
    porteRack.position.set(RACK.l / 2, 0, 0.02);
    charniere.add(porteRack);
    baie.add(
      new THREE.Mesh(geoRack, matInk),
      new THREE.LineSegments(geoRackAretes, matTrait),
      new THREE.LineSegments(geoGrad, matGrad),
      charniere,
    );
    detail.add(baie);

    const aRack = etapes.some((e) => e.type === 'baie' || e.type === 'equipement');
    detail.visible = aRack;
    const jouetPlaque = creerJouet();
    jouetPlaque.colorer(etat === 'down' ? P.down : etat === 'lent' ? P.warn : P.ok);
    jouetPlaque.profondeur(true);
    for (const j of [jouetPlaque.haut, jouetPlaque.gauche, jouetPlaque.droite]) mats.push(j);
    const plaque = new THREE.Group();
    const corps = new THREE.Mesh(geoBoite, jouetPlaque.faces);
    corps.scale.set(PLAQUE.l, PLAQUE.h, PLAQUE.p);
    plaque.add(corps);
    const matPortOff = mat(new THREE.MeshBasicMaterial({ color: P.ink }));
    const matPortOn = mat(new THREE.MeshBasicMaterial({ color: P.ink }));
    const matHalo = mat(new THREE.MeshBasicMaterial({ color: P.down, transparent: true, opacity: 0, depthWrite: false }));
    const indexPort = indexDuPort(incident?.interface);
    let portActif = null;
    let halo = null;
    for (let i = 0; i < NB_PORTS; i += 1) {
      const port = new THREE.Mesh(geoBoite, i === indexPort ? matPortOn : matPortOff);
      port.scale.set(0.07, 0.05, 0.03);
      port.position.set(-0.36 + i * 0.1, 0, PLAQUE.p / 2 + 0.015);
      plaque.add(port);
      if (i === indexPort) {
        portActif = port;
        halo = new THREE.Mesh(geoBoite, matHalo);
        halo.scale.set(0.2, 0.16, 0.05);
        halo.position.set(port.position.x, 0, port.position.z + 0.02);
        plaque.add(halo);
      }
    }
    const u = emplacement.position_u;
    const yU = (Number.isFinite(u) ? u : 1) - 0.5;
    plaque.visible = etapes.some((e) => e.type === 'equipement');
    baie.add(plaque);

    // Positions de caméra : campus, étage, baie, plaque (en coordonnées du monde).
    const base = { x: s.centre.x + BATIMENT.x - 0.55 * echelle, z: s.centre.z + BATIMENT.z };
    const yEtage = HAUT_PARCELLE + cible * hEtage + 0.06;
    const zoomRack = Math.max(0.5 * visibleTout / (RACK.h * echelle), 1);
    const K1 = etatSite(nom);
    const K2 = { x: s.centre.x + BATIMENT.x, y: yEtage + hEtage / 2, z: s.centre.z + BATIMENT.z, zoom: Math.sqrt(K1.zoom * zoomRack) };
    const K3 = { x: base.x, y: yEtage + (RACK.h * echelle) / 2, z: base.z, zoom: zoomRack };
    const yPlaque = yEtage + ((yU * RACK.h) / 60) * echelle;
    const K4 = { x: base.x, y: yPlaque, z: base.z + SORTIE_PLAQUE * echelle * 0.7, zoom: zoomRack * 1.6 };

    desc = {
      nom, s, etapes, total: dureeTotale(etapes), t: 0, fini: false, equipementId, emplacement, incident,
      v0: s.eclat.v, K0: copie(), K1, K2, K3, K4, n, cible, hEtage, groupe, dalles, charniere, plaque,
      yU, echelle, portActif, matPortOn, matHalo, halo, aPort: etapes.some((e) => e.type === 'port'),
      geos, mats, derniereCle: '',
    };
    s.descente = true;
    s.eclat.pilote = true;
    for (const x of s.etages) x.visible = false;
    document.querySelector('#passer-animation').hidden = false;
    appliquerDescente(0);
    if (sansAnimation()) passerDescente();
    else demander();
    return { ok: true };
  }

  const progresDescente = (type, t) => {
    const e = desc.etapes.find((x) => x.type === type);
    return e ? adoucir(borne01((t - e.debut) / e.duree)) : 1;
  };

  function appliquerDescente(t) {
    const d = desc;
    d.t = t;
    const pc = progresDescente('campus', t);
    const pe = progresDescente('etage', t);
    const pb = progresDescente('baie', t);
    const pq = progresDescente('equipement', t);
    d.s.eclat.v = Math.max(d.v0, pc);
    appliquerEclat(d.s);
    d.dalles.forEach((g, i) => {
      g.position.y = i * d.hEtage + 0.03 + (i > d.cible ? d.hEtage * 1.3 * pe : 0); // l'étage cible se dégage
    });
    d.charniere.rotation.y = -1.9 * pb;
    d.plaque.position.set(0, -RACK.h / 2 + (d.yU * RACK.h) / 60, SORTIE_PLAQUE * pq);
    if (d.aPort) {
      const p = progresDescente('port', t);
      const pulse = sansAnimation() ? 1 : 1 + 0.5 * Math.sin(t * 6) * p;
      d.matPortOn.color.set(p > 0 ? P.down : P.ink);
      d.portActif.scale.set(0.07 * (1 + p * 0.8), 0.05 * (1 + p * 0.8), 0.03);
      d.matHalo.opacity = 0.55 * p * pulse;
    }
    let k = melangerCle(d.K1, d.K2, pe);
    k = melangerCle(k, d.K3, pb);
    k = melangerCle(k, d.K4, pq);
    k = melangerCle(d.K0, k, pc);
    vue.cible.set(k.x, k.y, k.z);
    vue.zoom = k.zoom;
    placerCamera();
    const fil = filAriane(d.equipementId, d.etapes, t);
    const legende = legendeDescente(d.equipementId, d.emplacement, d.incident, d.etapes, t);
    const cle = `${fil.join('>')}|${legende}`;
    if (cle !== d.derniereCle) {
      d.derniereCle = cle;
      rappels.fil?.({ fil, legende, fini: t >= d.total });
    }
    sale = true;
  }

  /** Va au bout de la descente (bouton « Passer », geste de l'utilisateur, mode sans animation). */
  function passerDescente() {
    if (!desc || desc.fini) return;
    desc.fini = true;
    appliquerDescente(desc.total);
    document.querySelector('#passer-animation').hidden = true;
    demander();
  }

  /** Défait la descente : retire étages et baie, libère les matières, rend la main à l'éclatement du site. */
  function finDescente() {
    if (!desc) return;
    const d = desc;
    desc = null;
    d.s.groupe.remove(d.groupe);
    for (const g of d.geos) g.dispose();
    for (const m of d.mats) m.dispose();
    d.s.descente = false;
    d.s.eclat.pilote = false;
    d.s.eclat.cible = d.s.eclat.v;
    document.querySelector('#passer-animation').hidden = true;
    rappels.fil?.(null);
    demander();
  }

  // ---------- Déplacement et zoom à la main ----------
  const plan = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  const rayon = new THREE.Raycaster();

  function pointDuSol(px, py) {
    rayon.setFromCamera(new THREE.Vector2((px / largeurPx) * 2 - 1, -(py / hauteurPx) * 2 + 1), camera);
    return rayon.ray.intersectPlane(plan, new THREE.Vector3());
  }

  function limiter() {
    vue.cible.x = borner(vue.cible.x, boite.minX - 6, boite.maxX + 6);
    vue.cible.z = borner(vue.cible.z, boite.minZ - 6, boite.maxZ + 6);
  }

  function agir() {
    passerDescente(); // un geste de l'utilisateur va au bout de la descente en cours
    vol = null; // et coupe un vol en cours
    aBouge = true;
  }

  function deplacerEcran(dx, dy) {
    agir();
    const echelle = visibleTout / vue.zoom / hauteurPx; // unités de monde par pixel
    const droite = new THREE.Vector3(dir.z, 0, -dir.x).normalize();
    const avant = new THREE.Vector3(-dir.x, 0, -dir.z).normalize();
    vue.cible.addScaledVector(droite, -dx * echelle);
    vue.cible.addScaledVector(avant, (dy * echelle) / dir.y);
    limiter();
    placerCamera();
    demander();
  }

  function zoomerEn(facteur, px = largeurPx / 2, py = hauteurPx / 2) {
    agir();
    const bornes = bornesZoom(visibleTout);
    const avant = pointDuSol(px, py);
    vue.zoom = borner(vue.zoom * facteur, bornes.min, bornes.max);
    placerCamera();
    const apres = pointDuSol(px, py);
    if (avant && apres) vue.cible.add(avant.sub(apres));
    limiter();
    placerCamera();
    demander();
  }

  function recentrer() {
    if (siteFocus !== null) {
      retourReseau();
      return;
    }
    aBouge = false;
    const v = vueEnsemble();
    volerVers({ x: v.cible.x, y: v.cible.y, z: v.cible.z, zoom: 1 });
  }

  // ---------- Pointeur : glisser, pincer, cliquer, survoler ----------
  const pointeurs = new Map();
  let depart = null;
  let aGlisse = false;

  const position = (e) => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  function toucher(px, py) {
    rayon.setFromCamera(new THREE.Vector2((px / largeurPx) * 2 - 1, -(py / hauteurPx) * 2 + 1), camera);
    const cibles = [];
    for (const e of equipements.values()) cibles.push(e.pick);
    for (const s of sites.values()) cibles.push(s.parcelle, s.mur, s.toit, s.porte);
    const touche = rayon.intersectObjects(cibles, false)[0];
    if (!touche) return null;
    const { equipement, site } = touche.object.userData;
    return equipement ? { equipement } : { site };
  }

  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (pointeurs.size === 0) aGlisse = false;
      pointeurs.set(e.pointerId, position(e));
      depart = position(e);
    },
    { signal },
  );
  canvas.addEventListener(
    'pointermove',
    (e) => {
      const apres = position(e);
      if (!pointeurs.has(e.pointerId)) {
        survoler(apres);
        return;
      }
      const avant = pointeurs.get(e.pointerId);
      if (pointeurs.size === 1) {
        if (!aGlisse && Math.hypot(apres.x - depart.x, apres.y - depart.y) < SEUIL_CLIC_PX) return;
        if (!aGlisse) {
          aGlisse = true;
          canvas.setPointerCapture(e.pointerId);
          canvas.classList.add('deplacement');
        }
        deplacerEcran(apres.x - avant.x, apres.y - avant.y);
      } else if (pointeurs.size === 2) {
        const autre = [...pointeurs].find(([id]) => id !== e.pointerId)[1];
        const ecartAvant = Math.hypot(avant.x - autre.x, avant.y - autre.y);
        const ecartApres = Math.hypot(apres.x - autre.x, apres.y - autre.y);
        aGlisse = true;
        deplacerEcran((apres.x - avant.x) / 2, (apres.y - avant.y) / 2);
        if (ecartAvant > 0) zoomerEn(ecartApres / ecartAvant, (apres.x + autre.x) / 2, (apres.y + autre.y) / 2);
      }
      pointeurs.set(e.pointerId, apres);
    },
    { signal },
  );
  const lacher = (e) => {
    const p = position(e);
    const etaitUnClic = pointeurs.has(e.pointerId) && pointeurs.size === 1 && !aGlisse && e.type === 'pointerup';
    pointeurs.delete(e.pointerId);
    if (pointeurs.size === 0) canvas.classList.remove('deplacement');
    if (!etaitUnClic) return;
    const cible = toucher(p.x, p.y);
    if (cible?.equipement) rappels.equipement(cible.equipement);
    else if (cible?.site) rappels.site(cible.site);
  };
  canvas.addEventListener('pointerup', lacher, { signal });
  canvas.addEventListener('pointercancel', lacher, { signal });
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const p = position(e);
      zoomerEn(facteurMolette(e.deltaY, e.deltaMode), p.x, p.y);
    },
    { passive: false, signal },
  );

  let dernierSurvol = 0;
  function survoler(p) {
    const maintenant = performance.now();
    if (maintenant - dernierSurvol < 60) return;
    dernierSurvol = maintenant;
    const cible = toucher(p.x, p.y);
    const nouveau = cible?.equipement ?? null;
    canvas.style.cursor = cible ? 'pointer' : 'grab';
    if (nouveau !== survol) {
      survol = nouveau;
      demander();
    }
  }

  // Clavier : flèches, + et −, 0 ; Échap est géré par carte.js (fiche d'abord, puis retour au réseau).
  zone.addEventListener(
    'keydown',
    (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
      const fleches = {
        ArrowLeft: [PAS_PAN_CLAVIER_PX, 0],
        ArrowRight: [-PAS_PAN_CLAVIER_PX, 0],
        ArrowUp: [0, PAS_PAN_CLAVIER_PX],
        ArrowDown: [0, -PAS_PAN_CLAVIER_PX],
      };
      if (fleches[e.key]) deplacerEcran(...fleches[e.key]);
      else if (e.key === '+' || e.key === '=') zoomerEn(1.25);
      else if (e.key === '-' || e.key === '_') zoomerEn(1 / 1.25);
      else if (e.key === '0') recentrer();
      else return;
      e.preventDefault();
    },
    { signal },
  );

  // ---------- Losanges au sol (survol et sélection) ----------
  function placerMarque(marque, id, couleur, opaciteFond) {
    const e = id ? equipements.get(id) : null;
    marque.groupe.visible = Boolean(e) && e.groupe.scale.x > 0.5;
    if (!marque.groupe.visible) return;
    const f = formeDuType(e.type);
    const cote = Math.max(f.l, f.p) + 0.5;
    marque.groupe.position.set(e.groupe.position.x, HAUT_PARCELLE + 0.02, e.groupe.position.z);
    marque.groupe.scale.set(cote, 1, cote);
    marque.matFond.color.set(couleur);
    marque.matFond.opacity = opaciteFond;
    marque.matContour.color.set(couleur);
  }

  // ---------- Pastilles et étiquettes (HTML posé sur la scène) ----------
  const temp = new THREE.Vector3();
  const PAS_ETIQUETTE_PX = 24; // décalage vertical entre deux étiquettes qui se touchent
  const ECART_PASTILLE_PX = 12; // l'étiquette d'un équipement flotte au-dessus de sa pastille
  const rectangles = []; // les étiquettes déjà posées dans cette image : { x0, x1, y0, y1 }

  const seChevauchent = (a, b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

  function ecran(x, y, z) {
    temp.set(x, y, z).project(camera);
    return { px: (temp.x * 0.5 + 0.5) * largeurPx, py: (-temp.y * 0.5 + 0.5) * hauteurPx };
  }

  /** Pose l'étiquette au-dessus du point ; si elle en touche une autre, la monte d'un cran, puis la descend. */
  function placerEtiquette(etiquette, x, y, z, visible, indispensable = true, ecart = 0) {
    if (!visible) {
      etiquette.hidden = true;
      return;
    }
    const { px, py: py0 } = ecran(x, y, z);
    const py = py0 - ecart;
    etiquette.hidden = false; // il faut qu'elle soit affichée pour mesurer sa taille
    const l = etiquette.offsetWidth;
    const h = etiquette.offsetHeight;
    for (const cran of [0, -1, 1, -2, 2, -3, 3]) {
      const dy = cran * PAS_ETIQUETTE_PX;
      const r = { x0: px - l / 2, x1: px + l / 2, y0: py - h + dy, y1: py + dy };
      if (rectangles.some((autre) => seChevauchent(r, autre))) continue;
      rectangles.push(r);
      etiquette.style.transform = `translate(${px}px, ${py + dy}px) translate(-50%, -100%)`;
      return;
    }
    // Plus de place : une panne reste visible (elle se superpose), le reste est masqué.
    etiquette.hidden = !indispensable;
    etiquette.style.transform = `translate(${px}px, ${py}px) translate(-50%, -100%)`;
  }

  function mettreAJourEtiquettes() {
    rectangles.length = 0;
    placerMarque(marqueSurvol, survol && survol !== selection ? survol : null, P.brand, 0.1);
    placerMarque(marqueSelection, selection, P.brand, 0.22);
    while (marquesRecherche.length < surlignes.length) marquesRecherche.push(creerMarque());
    marquesRecherche.forEach((m, i) => placerMarque(m, surlignes[i] ?? null, P.warn, 0.35));
    // Pastilles : toujours là, un anneau pulse (CSS) si l'équipement est lent ou en panne.
    for (const e of equipements.values()) {
      const f = formeDuType(e.type);
      const p = e.groupe.position;
      const apparu = e.groupe.scale.x > 0.3;
      e.pastille.hidden = !apparu;
      if (!apparu) continue;
      const { px, py } = ecran(p.x, p.y + f.y + f.h + 0.32, p.z);
      e.pastille.style.transform = `translate(${px}px, ${py}px)`;
    }
    // Étiquettes, par priorité : pannes, puis sélection et survol, puis le reste ; les sites en dernier.
    const rang = (id, e) => (e.etat === 'down' ? 0 : id === selection ? 1 : id === survol ? 2 : 3);
    const liste = [...equipements].sort((a, b) => rang(...a) - rang(...b));
    for (const [id, e] of liste) {
      const f = formeDuType(e.type);
      const visible =
        e.groupe.scale.x > 0.3 &&
        (e.etat === 'down' || id === survol || id === selection || (siteEtiquete !== null && e.site === siteEtiquete));
      const p = e.groupe.position;
      placerEtiquette(e.etiquette, p.x, p.y + f.y + f.h + 0.32, p.z, visible, rang(id, e) < 3, ECART_PASTILLE_PX);
      e.etiquette.classList.toggle('actif', id === selection);
      e.etiquette.dataset.etat = e.etat;
    }
    for (const s of sites.values()) {
      placerEtiquette(s.etiquette, s.centre.x + 5, 0.5, s.centre.z + 5, s.groupe.scale.y > 0.3);
      s.etiquette.classList.toggle('actif', siteFocus === s.donnees?.nom);
    }
  }

  // ---------- Boucle de rendu à la demande ----------
  let image = 0;
  let sale = true;
  const extensions = []; // décors ajoutés de l'extérieur (démo seulement) : { animer(ms, dt) → bool, detruire() }
  let dernierePulsation = 0;
  let dernierImage = 0;

  function pulsants() {
    if (sansAnimation()) return false;
    return [...sites.values()].some((s) => s.etat === 'down') || [...equipements.values()].some((e) => e.etat === 'down');
  }

  function demander() {
    sale = true;
    if (image === 0 && !document.hidden) image = requestAnimationFrame(boucle);
  }

  function boucle(maintenant) {
    image = 0;
    if (document.hidden) return;
    const dt = Math.min(0.1, Math.max(0, (maintenant - dernierImage) / 1000));
    dernierImage = maintenant;
    if (vol) {
      avancerVol(maintenant);
      sale = true;
    }
    if (scan) {
      const ecoule = maintenant - scan.t0;
      appliquerScan(ecoule);
      sale = true;
      if (ecoule >= scan.fin) finirScan();
    }
    if (desc && !desc.fini) {
      appliquerDescente(Math.min(desc.total, desc.t + dt * Number(lireVitesse())));
      if (desc.t >= desc.total) passerDescente();
    } else if (desc?.aPort && !sansAnimation()) {
      // descente finie : seul le port continue de clignoter (la caméra reste à l'utilisateur)
      desc.matHalo.opacity = 0.55 * (1 + 0.5 * Math.sin(maintenant / 160));
      sale = true;
    }
    let extensionEnCours = false;
    for (const ext of extensions) if (ext.animer(maintenant, dt)) extensionEnCours = true;
    if (extensionEnCours) sale = true;
    const eclatEnCours = animerEclats(dt);
    if (eclatEnCours) sale = true;
    const pulse = pulsants();
    if (pulse && maintenant - dernierePulsation > INTERVALLE_PULSATION_MS) {
      dernierePulsation = maintenant;
      const onde = 0.5 + 0.5 * Math.sin(maintenant / 260);
      jouetToit.down.opacite(0.62 + 0.38 * onde);
      sale = true;
    } else if (!pulse) {
      jouetToit.down.opacite(1);
    }
    if (sale) {
      sale = false;
      renderer.render(scene, camera);
      mettreAJourEtiquettes();
    }
    const descEnCours = desc && (!desc.fini || (desc.aPort && !sansAnimation()));
    if (vol || scan || pulse || eclatEnCours || descEnCours || extensionEnCours) image = requestAnimationFrame(boucle);
  }

  document.addEventListener('visibilitychange', () => demander(), { signal });
  const themeSombre = window.matchMedia('(prefers-color-scheme: dark)');
  themeSombre.addEventListener('change', appliquerPalette, { signal });
  appliquerPalette();
  redimensionner();

  const api = {
    mettreAJour,
    /** Résultats de la recherche : un losange ambre sous chaque équipement de la liste. */
    surligner(ids) {
      surlignes = ids.filter((id) => equipements.has(id));
      demander();
    },
    /**
     * Branche un décor extérieur (la démonstration seulement, jamais de vraies données). Il reçoit THREE, la scène,
     * `liens()` (les liens tracés : { a, b, wan, coupe }, a et b en x/z) et `demander()`.
     */
    etendre(fabrique) {
      const ext = fabrique({
        THREE,
        scene,
        hauteurSol: HAUT_PARCELLE,
        liens: () => [...liens.values()].map(({ a, b, wan, coupe }) => ({ a, b, wan, coupe })),
        sites: () => [...sites].map(([nom, s]) => ({ nom, x: s.centre.x, z: s.centre.z })),
        demander,
        sansAnimation,
      });
      extensions.push(ext);
      demander();
      return ext;
    },
    /** Relit les couleurs du thème (après un changement manuel clair/sombre). */
    rafraichirPalette: () => appliquerPalette(),
    focaliser,
    retourReseau,
    siteFocus: () => siteFocus,
    zoomer: (facteur) => zoomerEn(facteur),
    recentrer,
    selectionner(id) {
      selection = id;
      demander();
    },
    /** Termine tout de suite le scan et le vol de caméra en cours (bouton « Passer »). */
    finirAnimations() {
      finirScan();
      finirVol();
      passerDescente();
    },
    animationEnCours: () => scan !== null || vol !== null || Boolean(desc && !desc.fini),
    /** Descente jusqu'au port dans la scène : { equipementId, emplacement, incident, etat }. */
    descendre,
    descenteActive: () => desc !== null,
    /** Pour la localisation 3D : zoom de la caméra sur un site (p de 0 à 1), puis retour. */
    vueLocalisation: (() => {
      let avant = null;
      return {
        zoomer(nom, p) {
          if (!sites.has(nom)) return;
          avant ??= copie();
          const vers = etatSite(nom);
          vue.cible.set(melanger(avant.x, vers.x, p), melanger(avant.y, vers.y, p), melanger(avant.z, vers.z, p));
          vue.zoom = avant.zoom * (vers.zoom / avant.zoom) ** p;
          placerCamera();
          demander();
        },
        reinitialiser() {
          if (!avant) return;
          vue.cible.set(avant.x, avant.y, avant.z);
          vue.zoom = avant.zoom;
          avant = null;
          placerCamera();
          demander();
        },
      };
    })(),
    /** Pour les essais : se placer à un instant précis de la descente, sans animation. */
    placerDescente(t) {
      if (!desc) return;
      desc.fini = true;
      appliquerDescente(Math.min(desc.total, Math.max(0, Number(t))));
      demander();
    },
    /** Pour les essais : l'état de la caméra et quelques compteurs. */
    diagnostic: () => ({
      zoom: vue.zoom,
      cible: vue.cible.toArray(),
      sites: sites.size,
      equipements: equipements.size,
      liens: liens.size,
      image,
      siteFocus,
      descente: desc ? { t: desc.t, total: desc.total, fini: desc.fini, etages: desc.n, cible: desc.cible } : null,
      projeter: (x, y, z) => {
        const p = new THREE.Vector3(x, y, z).project(camera);
        const r = canvas.getBoundingClientRect();
        return { x: r.left + (p.x * 0.5 + 0.5) * largeurPx, y: r.top + (-p.y * 0.5 + 0.5) * hauteurPx };
      },
      sitesCentres: Object.fromEntries([...sites].map(([n, s]) => [n, s.centre])),
      equipementsPos: Object.fromEntries([...equipements].map(([id, e]) => [id, e.groupe.position.toArray()])),
      eclats: Object.fromEntries([...sites].map(([n, s]) => [n, s.eclat.v])),
      etages: Object.fromEntries([...sites].map(([n, s]) => [n, s.etages.filter((x) => x.visible).length])),
    }),
    detruire() {
      finDescente();
      for (const ext of extensions) ext.detruire();
      arret.abort();
      if (image) cancelAnimationFrame(image);
      grille?.geometry.dispose();
      for (const objet of aLiberer) objet.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
      couche.replaceChildren();
    },
  };
  conteneur.zeusDiagnostic = api.diagnostic;
  conteneur.zeusPlacerDescente = api.placerDescente; // pour les essais : se placer à l'instant t // lecture seule, pour les essais dans le navigateur
  return api;
}

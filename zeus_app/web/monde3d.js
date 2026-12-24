// La carte du réseau en 3D isométrique : une seule scène Three.js.
// Un site = une parcelle au sol + un bâtiment ; un équipement = une forme posée dans la parcelle ;
// un câble = un tube. La caméra (orthographique, angle isométrique) glisse du réseau vers un site.
//
// Rendu à la demande : la boucle ne tourne que pendant une animation (vol de caméra, scan
// d'arrivée, pulsation d'une panne) ou après un changement ; elle s'arrête si l'onglet est caché.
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
import { lireVitesse } from './vitesse.js';

const DUREE_VOL_MS = 1200;
const HAUTEUR_MONDE = 3.6; // pour cadrer : les bâtiments les plus hauts
const SEUIL_CLIC_PX = 6;
const PAS_PAN_CLAVIER_PX = 60;
const INTERVALLE_PULSATION_MS = 40;

const sansAnimation = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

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

  // ---------- Scène, lumières, matières ----------
  const scene = new THREE.Scene();
  scene.add(new THREE.AmbientLight(0xffffff, 1.5));
  const soleil = new THREE.DirectionalLight(0xffffff, 1.1);
  soleil.position.set(-6, 14, 9);
  scene.add(soleil);

  const matParcelle = new THREE.MeshLambertMaterial();
  const matBordure = new THREE.LineBasicMaterial();
  const matMur = new THREE.MeshLambertMaterial();
  const matCable = new THREE.MeshBasicMaterial({ transparent: true });
  const matPoteau = new THREE.MeshBasicMaterial();
  const matToit = {
    ok: new THREE.MeshLambertMaterial({ transparent: true }),
    lent: new THREE.MeshLambertMaterial({ transparent: true }),
    down: new THREE.MeshLambertMaterial({ transparent: true }),
  };
  const matHalo = {
    ok: new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.9, side: THREE.DoubleSide }),
    lent: new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.9, side: THREE.DoubleSide }),
    down: new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.9, side: THREE.DoubleSide }),
  };
  const matType = Object.fromEntries(
    Object.entries(COULEUR_TYPE).map(([type, c]) => [type, new THREE.MeshLambertMaterial({ color: c })]),
  );
  /** Relit les variables CSS (thème clair ou sombre) et recolore les matières partagées. */
  function appliquerPalette() {
    const style = getComputedStyle(document.documentElement);
    const c = (nom) => new THREE.Color(style.getPropertyValue(nom).trim() || '#888888');
    const plot = c('--plot');
    const line = c('--line');
    matParcelle.color.copy(plot).lerp(line, 0.25);
    matBordure.color.copy(line).lerp(c('--ink-2'), 0.3);
    matMur.color.copy(plot).lerp(line, 0.7);
    matCable.color.copy(c('--ink-2'));
    matPoteau.color.copy(c('--ink-2'));
    matToit.ok.color.copy(c('--brand'));
    matToit.lent.color.copy(c('--warn'));
    matToit.down.color.copy(c('--down'));
    matHalo.ok.color.copy(c('--ok'));
    matHalo.lent.color.copy(c('--warn'));
    matHalo.down.color.copy(c('--down'));
    demander();
  }

  const geoParcelle = new THREE.BoxGeometry(TAILLE_PARCELLE, 0.3, TAILLE_PARCELLE).translate(0, 0.15, 0);
  const geoBordure = new THREE.EdgesGeometry(geoParcelle);
  const geoMur = new THREE.BoxGeometry(BATIMENT.cote, 1, BATIMENT.cote).translate(0, 0.5, 0);
  const geoToit = new THREE.BoxGeometry(BATIMENT.cote + 0.3, 0.25, BATIMENT.cote + 0.3);
  const geoHalo = new THREE.RingGeometry(0.75, 0.95, 40).rotateX(-Math.PI / 2);
  const geoPoteau = new THREE.CylinderGeometry(0.04, 0.04, 1, 8).translate(0, 0.5, 0);
  const geoBoite = new THREE.BoxGeometry(1, 1, 1);
  const geoDisque = new THREE.CylinderGeometry(0.5, 0.5, 1, 28);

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

  /** Cadre tout le réseau : renvoie l'état de caméra « vue d'ensemble ». */
  function vueEnsemble() {
    const cible = new THREE.Vector3((boite.minX + boite.maxX) / 2, 0.6, (boite.minZ + boite.maxZ) / 2);
    const test = new THREE.OrthographicCamera(-1, 1, 1, -1, -300, 300);
    test.position.copy(cible).addScaledVector(dir, 80);
    test.lookAt(cible);
    test.updateMatrixWorld();
    const inverse = test.matrixWorldInverse;
    let [minX, maxX, minY, maxY] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const x of [boite.minX, boite.maxX]) {
      for (const z of [boite.minZ, boite.maxZ]) {
        for (const y of [0, HAUTEUR_MONDE]) {
          const p = new THREE.Vector3(x, y, z).applyMatrix4(inverse);
          minX = Math.min(minX, p.x);
          maxX = Math.max(maxX, p.x);
          minY = Math.min(minY, p.y);
          maxY = Math.max(maxY, p.y);
        }
      }
    }
    const ratio = largeurPx / hauteurPx;
    visibleTout = Math.max((maxY - minY) * 1.18, ((maxX - minX) * 1.18) / ratio, 12);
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
  const sites = new Map(); // nom → { groupe, mur, toit, etiquette, centre, etat, donnees }
  const equipements = new Map(); // id → { groupe, corps, poteau, halo, etiquette, site, type, etat, donnees }
  const cables = new Map(); // clé → { mesh, signature }
  const coucheCables = new THREE.Group();
  scene.add(coucheCables);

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
    const parcelle = new THREE.Mesh(geoParcelle, matParcelle);
    const bordure = new THREE.LineSegments(geoBordure, matBordure);
    const mur = new THREE.Mesh(geoMur, matMur);
    mur.position.set(BATIMENT.x, 0.3, BATIMENT.z);
    const toit = new THREE.Mesh(geoToit, matToit.ok);
    for (const objet of [parcelle, mur, toit]) objet.userData.site = nom;
    groupe.add(parcelle, bordure, mur, toit);
    scene.add(groupe);
    const etiquette = bouton('etiquette etiquette-site', nom, `Zoomer sur le site ${nom}`, () => rappels.site(nom));
    const entree = { groupe, parcelle, mur, toit, etiquette, centre: { x: 0, z: 0 }, etat: 'ok', donnees: null };
    sites.set(nom, entree);
    return entree;
  }

  function creerCorps(type) {
    const f = formeDuType(type);
    const corps = new THREE.Mesh(f.forme === 'disque' ? geoDisque : geoBoite, matType[type] ?? matType.inconnu);
    corps.scale.set(f.l, f.h, f.p);
    corps.position.y = f.y + f.h / 2;
    return corps;
  }

  function creerEquipement(id) {
    const groupe = new THREE.Group();
    const halo = new THREE.Mesh(geoHalo, matHalo.ok);
    halo.position.y = 0.04;
    const poteau = new THREE.Mesh(geoPoteau, matPoteau);
    poteau.visible = false;
    groupe.add(halo, poteau);
    scene.add(groupe);
    const etiquette = bouton('etiquette etiquette-eq', id, `Fiche de ${id}`, () => rappels.equipement(id));
    const entree = { groupe, corps: null, poteau, halo, etiquette, site: null, type: null, etat: 'ok', donnees: null };
    halo.userData.equipement = id;
    equipements.set(id, entree);
    return entree;
  }

  function poserCorps(id, entree, type) {
    if (entree.type === type) return;
    if (entree.corps) entree.groupe.remove(entree.corps);
    entree.corps = creerCorps(type);
    entree.corps.userData.equipement = id;
    entree.groupe.add(entree.corps);
    const f = formeDuType(type);
    entree.poteau.visible = f.y > 0;
    entree.poteau.scale.y = f.y;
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
    equipements.delete(id);
  }

  // ---------- Câbles ----------
  function tracerCable(cle, a, b, memeSite) {
    const signature = `${a.x},${a.y},${a.z}|${b.x},${b.y},${b.z}`;
    let c = cables.get(cle);
    if (c && c.signature === signature) return;
    if (!c) {
      c = { mesh: new THREE.Mesh(undefined, matCable), signature: '' };
      coucheCables.add(c.mesh);
      cables.set(cle, c);
    }
    c.mesh.geometry?.dispose();
    const milieu = a.clone().add(b).multiplyScalar(0.5);
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const controle = memeSite
      ? milieu.clone().setY(milieu.y + 0.15)
      : new THREE.Vector3(milieu.x - dz * 0.18, milieu.y + 2.4, milieu.z + dx * 0.18);
    const courbe = new THREE.QuadraticBezierCurve3(a, controle, b);
    c.mesh.geometry = new THREE.TubeGeometry(courbe, 28, 0.055, 6);
    c.signature = signature;
  }

  // ---------- Mise à jour par identifiant ----------
  /** Applique la carte : ajoute, déplace, recolore et retire seulement ce qui a changé. */
  function mettreAJour(carte, diff, premier) {
    boite = boiteDuMonde(carte.sites);
    for (const nom of diff.sites.retires) supprimerSite(nom);
    for (const id of diff.equipements.retires) supprimerEquipement(id);
    const nouveaux = [];
    const pointsEquipements = new Map();

    for (const donneesSite of carte.sites) {
      const existait = sites.has(donneesSite.nom);
      const s = sites.get(donneesSite.nom) ?? creerSite(donneesSite.nom);
      if (!existait) nouveaux.push({ type: 'site', objet: s.groupe });
      s.donnees = donneesSite;
      s.centre = positionVersMonde(donneesSite.position);
      s.groupe.position.set(s.centre.x, 0, s.centre.z);
      s.etat = etatDuSite(donneesSite.equipements);
      s.toit.material = matToit[s.etat];
      const h = hauteurBatiment(donneesSite.equipements.length);
      s.mur.scale.y = h;
      s.toit.position.set(BATIMENT.x, 0.3 + h + 0.125, BATIMENT.z);

      const places = placerDansParcelle(donneesSite.equipements);
      for (const donnees of donneesSite.equipements) {
        const dejaLa = equipements.has(donnees.id);
        const e = equipements.get(donnees.id) ?? creerEquipement(donnees.id);
        if (!dejaLa) nouveaux.push({ type: 'equipement', objet: e.groupe });
        poserCorps(donnees.id, e, donnees.type);
        e.site = donneesSite.nom;
        e.donnees = donnees;
        e.etat = donnees.etat;
        e.halo.material = matHalo[donnees.etat] ?? matHalo.ok;
        const p = places.get(donnees.id);
        e.groupe.position.set(s.centre.x + p.x, 0.3, s.centre.z + p.z);
        pointsEquipements.set(donnees.id, new THREE.Vector3(s.centre.x + p.x, 0.75, s.centre.z + p.z));
        e.etiquette.setAttribute('aria-label', `Fiche de ${donnees.id}, ${donnees.type}, état ${donnees.etat}`);
      }
    }

    const voulus = new Set();
    const siteDe = new Map([...equipements].map(([id, e]) => [id, e.site]));
    for (const lien of carte.liens) {
      const a = pointsEquipements.get(lien.equipement_a);
      const b = pointsEquipements.get(lien.equipement_b);
      if (!a || !b) continue;
      const cle = cleCable(lien);
      voulus.add(cle);
      tracerCable(cle, a, b, siteDe.get(lien.equipement_a) === siteDe.get(lien.equipement_b));
    }
    for (const [cle, c] of cables) {
      if (voulus.has(cle)) continue;
      c.mesh.geometry?.dispose();
      coucheCables.remove(c.mesh);
      cables.delete(cle);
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
  let scan = null; // { t0, elements: [{ objet, debut, duree, mode }], fin }
  function demarrerScan(nouveaux) {
    const elements = [];
    nouveaux.filter((n) => n.type === 'site').forEach((n, i) => {
      n.objet.scale.y = 0;
      elements.push({ objet: n.objet, debut: i * 180, duree: 500, mode: 'hauteur' });
    });
    nouveaux.filter((n) => n.type === 'equipement').forEach((n, i) => {
      n.objet.scale.setScalar(0);
      elements.push({ objet: n.objet, debut: 700 + i * 60, duree: 400, mode: 'tout' });
    });
    matCable.opacity = 0;
    elements.push({ objet: null, debut: 1500, duree: 500, mode: 'cables' });
    scan = { t0: performance.now(), elements, fin: Math.max(...elements.map((e) => e.debut + e.duree)) };
    document.querySelector('#passer-animation').hidden = false;
  }

  function appliquerScan(ecoule) {
    for (const e of scan.elements) {
      const p = adoucir((ecoule - e.debut) / e.duree);
      if (e.mode === 'hauteur') e.objet.scale.y = p;
      else if (e.mode === 'tout') e.objet.scale.setScalar(p);
      else matCable.opacity = p;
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
   * Cadre toute la parcelle (sol + bâtiment) avec une marge : on projette les 8 coins de la boîte
   * du site sur les axes de l'écran, puis on choisit le zoom d'après la taille du canvas.
   */
  const etatSite = (nom) => {
    const s = sites.get(nom);
    const nb = s.donnees?.equipements.length ?? 0;
    const haut = 0.3 + hauteurBatiment(nb) + 0.25;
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
      visibleTout / ((maxU - minU) * 1.35), // un peu plus en hauteur : étiquettes au-dessus
    );
    const cible = centre
      .addScaledVector(droite, (minR + maxR) / 2)
      .addScaledVector(vertical, (minU + maxU) / 2);
    const bornes = bornesZoom(visibleTout);
    return { x: cible.x, y: cible.y, z: cible.z, zoom: borner(zoom, bornes.min, bornes.max) };
  };

  function focaliser(nom) {
    if (!sites.has(nom) || siteFocus === nom) return;
    if (siteFocus === null) vueAvantFocus = copie();
    siteFocus = nom;
    siteEtiquete = null;
    aBouge = true;
    rappels.focus(nom);
    volerVers(etatSite(nom), () => {
      siteEtiquete = nom;
      demander();
    });
  }

  function retourReseau() {
    if (siteFocus === null) return;
    siteFocus = null;
    siteEtiquete = null;
    rappels.focus(null);
    const v = vueEnsemble();
    volerVers(vueAvantFocus ?? { x: v.cible.x, y: v.cible.y, z: v.cible.z, zoom: 1 });
    vueAvantFocus = null;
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
    vol = null; // un geste de l'utilisateur coupe un vol en cours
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
    for (const e of equipements.values()) cibles.push(e.corps, e.halo);
    for (const s of sites.values()) cibles.push(s.parcelle, s.mur, s.toit);
    const touche = rayon.intersectObjects(cibles.filter(Boolean), false)[0];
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

  // ---------- Étiquettes (HTML posé sur la scène) ----------
  const temp = new THREE.Vector3();
  const PAS_ETIQUETTE_PX = 24; // décalage vertical entre deux étiquettes qui se touchent
  const rectangles = []; // les étiquettes déjà posées dans cette image : { x0, x1, y0, y1 }

  const seChevauchent = (a, b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

  /** Pose l'étiquette au-dessus du point ; si elle en touche une autre, la monte d'un cran, puis la descend. */
  function placerEtiquette(etiquette, x, y, z, visible, indispensable = true) {
    if (!visible) {
      etiquette.hidden = true;
      return;
    }
    temp.set(x, y, z).project(camera);
    const px = (temp.x * 0.5 + 0.5) * largeurPx;
    const py = (-temp.y * 0.5 + 0.5) * hauteurPx;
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
    // Ordre de priorité : pannes, puis sélection et survol, puis le reste ; les sites en dernier.
    const rang = (id, e) => (e.etat === 'down' ? 0 : id === selection ? 1 : id === survol ? 2 : 3);
    const liste = [...equipements].sort((a, b) => rang(...a) - rang(...b));
    for (const [id, e] of liste) {
      const f = formeDuType(e.type);
      const visible =
        e.etat === 'down' || id === survol || id === selection || (siteEtiquete !== null && e.site === siteEtiquete);
      const p = e.groupe.position;
      placerEtiquette(e.etiquette, p.x, p.y + f.y + f.h + 0.45, p.z, visible, rang(id, e) < 3);
      e.etiquette.classList.toggle('actif', id === selection);
      e.etiquette.dataset.etat = e.etat;
    }
    for (const s of sites.values()) {
      placerEtiquette(s.etiquette, s.centre.x + 5, 0.5, s.centre.z + 5, true);
      s.etiquette.classList.toggle('actif', siteFocus === s.donnees?.nom);
    }
  }

  // ---------- Boucle de rendu à la demande ----------
  let image = 0;
  let sale = true;
  let dernierePulsation = 0;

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
    const pulse = pulsants();
    if (pulse && maintenant - dernierePulsation > INTERVALLE_PULSATION_MS) {
      dernierePulsation = maintenant;
      const onde = 0.5 + 0.5 * Math.sin(maintenant / 260);
      matToit.down.opacity = 0.62 + 0.38 * onde;
      matHalo.down.opacity = 0.45 + 0.55 * onde;
      sale = true;
    } else if (!pulse) {
      matToit.down.opacity = 1;
      matHalo.down.opacity = 0.9;
    }
    if (sale) {
      sale = false;
      renderer.render(scene, camera);
      mettreAJourEtiquettes();
    }
    if (vol || scan || pulse) image = requestAnimationFrame(boucle);
  }

  document.addEventListener('visibilitychange', () => demander(), { signal });
  const themeSombre = window.matchMedia('(prefers-color-scheme: dark)');
  themeSombre.addEventListener('change', appliquerPalette, { signal });
  appliquerPalette();
  redimensionner();

  const api = {
    mettreAJour,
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
    },
    animationEnCours: () => scan !== null || vol !== null,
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
    /** Pour les essais : l'état de la caméra et quelques compteurs. */
    diagnostic: () => ({
      zoom: vue.zoom,
      cible: vue.cible.toArray(),
      sites: sites.size,
      equipements: equipements.size,
      cables: cables.size,
      image,
      siteFocus,
      projeter: (x, y, z) => {
        const p = new THREE.Vector3(x, y, z).project(camera);
        const r = canvas.getBoundingClientRect();
        return { x: r.left + (p.x * 0.5 + 0.5) * largeurPx, y: r.top + (-p.y * 0.5 + 0.5) * hauteurPx };
      },
      sitesCentres: Object.fromEntries([...sites].map(([n, s]) => [n, s.centre])),
      equipementsPos: Object.fromEntries([...equipements].map(([id, e]) => [id, e.groupe.position.toArray()])),
    }),
    detruire() {
      arret.abort();
      if (image) cancelAnimationFrame(image);
      for (const g of [geoParcelle, geoBordure, geoMur, geoToit, geoHalo, geoPoteau, geoBoite, geoDisque]) g.dispose();
      for (const c of cables.values()) c.mesh.geometry?.dispose();
      for (const m of [matParcelle, matBordure, matMur, matCable, matPoteau, ...Object.values(matToit), ...Object.values(matHalo), ...Object.values(matType)]) m.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
      couche.replaceChildren();
    },
  };
  conteneur.zeusDiagnostic = api.diagnostic; // lecture seule, pour les essais dans le navigateur
  return api;
}

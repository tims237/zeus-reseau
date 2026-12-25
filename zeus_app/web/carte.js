// Page 2D de la carte : lit /carte toutes les 5 s et dessine sites, équipements et câbles.
// Sécurité : les données de l'API n'entrent dans la page que par textContent et setAttribute,
// jamais comme du HTML (un test Python le vérifie).
import { brancherCamera, interpoler, recentrer } from './camera.js';
import { cleCable, comparerCartes } from './comparaison.js';
import { choisirIncident } from './etapes.js';
import { brancherDock, brancherRecherche, brancherTheme } from './outils.js';
import { chercher } from './recherche.js';
import { ecrireVitesse, lireVitesse } from './vitesse.js';

const SVG = 'http://www.w3.org/2000/svg';
const INTERVALLE_MS = 5000;
const DUREE_SCAN_MS = 1600;
const PAS_H = 360; // largeur minimale d'une case de site
const PAS_V = 300; // hauteur minimale d'une case de site
const ECART_COL = 90; // distance entre deux colonnes d'équipements
const ECART_LIG = 80; // distance entre deux lignes d'équipements
const LIBELLE_ETAT = { ok: 'normal', lent: 'lent', down: 'hors ligne' };
const CARTE_VIDE = { sites: [], liens: [] };

const svg = document.querySelector('#carte');
const statut = document.querySelector('#statut');
const horodatage = document.querySelector('#horodatage');
const panneau = document.querySelector('#panneau');
const contenuFiche = document.querySelector('#contenu-fiche');
const boutonFermer = document.querySelector('#fermer-panneau');
const boutonPasser = document.querySelector('#passer-animation');
const boutonLocaliser = document.querySelector('#localiser');
const messageLocalisation = document.querySelector('#message-localisation');
const blocEmplacement = document.querySelector('#bloc-emplacement');
const formEmplacement = document.querySelector('#form-emplacement');
const boutonInformaticien = document.querySelector('#informaticien');
const messageIntervention = document.querySelector('#message-intervention');
const POST = { method: 'POST', headers: { 'X-Zeus-Action': '1' } }; // exigé par l'API sur toute modification
let pret = true; // faux tant que la carte attend sa première analyse : on n'interroge pas /carte pour rien
let modeDemo = false;
let extensionDemo = null; // le décor de démonstration (camionnette), seulement en démo

/** Crée un élément SVG avec ses attributs. */
function el(nom, attributs = {}) {
  const noeud = document.createElementNS(SVG, nom);
  for (const [cle, valeur] of Object.entries(attributs)) noeud.setAttribute(cle, String(valeur));
  return noeud;
}

// Trois couches : les câbles passent sous les équipements, les sites sont au fond.
// Tout est dans le groupe #monde, que la caméra déplace et zoome (camera.js).
const monde = document.querySelector('#monde');
const coucheSites = el('g', { class: 'couche-sites' });
const coucheCables = el('g', { class: 'couche-cables' });
const coucheEquipements = el('g', { class: 'couche-equipements' });
monde.append(coucheSites, coucheCables, coucheEquipements);

// Éléments affichés, retrouvés par identifiant.
const sitesAffiches = new Map(); // nom -> { g, fond, titre }
const equipementsAffiches = new Map(); // id -> { g, texteEtat, donnees }
const cablesAffiches = new Map(); // clé -> line

let carteActuelle = null;
let empreinteActuelle = '';
let boiteMonde = null; // la boîte du monde qui contient toute la carte : { x, y, largeur, hauteur }
let enCours = false;

const zone = document.querySelector('#zone-carte');
const boutonRetourReseau = document.querySelector('#retour-reseau');
const donneesEq = new Map(); // id -> les données de l'équipement dans la dernière carte reçue
const boutonsZoom = {
  plus: document.querySelector('#zoom-plus'),
  moins: document.querySelector('#zoom-moins'),
  maison: document.querySelector('#zoom-maison'),
};

// La carte 3D isométrique (monde3d.js). Sans WebGL, on garde la carte SVG, qui reste le secours.
let monde3d = null;
try {
  const { creerMonde3d } = await import('./monde3d.js');
  monde3d = creerMonde3d({
    conteneur: document.querySelector('#scene-monde'),
    couche: document.querySelector('#etiquettes3d'),
    zone,
    rappels: {
      equipement: (id) => void ouvrirFiche(id),
      site: (nom) => monde3d?.focaliser(nom),
      focus: (nom) => {
        boutonRetourReseau.hidden = nom === null;
      },
      fil: (etat) => afficherFil(etat),
    },
  });
} catch {
  monde3d = null;
}

// La caméra de la carte SVG : glisser, molette, pincement, clavier et boutons + − ⌂ (voir camera.js).
let camera = null;
if (monde3d) {
  svg.hidden = true;
  for (const id of ['#scene-monde', '#etiquettes3d', '#reglage-vitesse']) document.querySelector(id).hidden = false;
  boutonsZoom.plus.addEventListener('click', () => monde3d.zoomer(1.25));
  boutonsZoom.moins.addEventListener('click', () => monde3d.zoomer(1 / 1.25));
  boutonsZoom.maison.addEventListener('click', () => monde3d.recentrer());
  boutonRetourReseau.addEventListener('click', () => monde3d.retourReseau());
  const choixVitesse = document.querySelector('#vitesse-carte');
  choixVitesse.value = lireVitesse();
  choixVitesse.addEventListener('change', () => ecrireVitesse(choixVitesse.value));
} else {
  camera = brancherCamera({ svg, monde, zone, boutons: boutonsZoom, lireBoite: () => boiteMonde });
}
let minuteurScan = null;

// ---------- Géométrie ----------

/** Taille et position de chaque bloc de site, et boîte qui contient toute la carte. */
function geometrie(carte) {
  const blocs = carte.sites.map((site) => {
    const colMax = Math.max(0, ...site.equipements.map((e) => Math.abs(e.position.colonne)));
    const ligMax = Math.max(0, ...site.equipements.map((e) => e.position.ligne));
    return {
      site,
      largeur: Math.max(PAS_H - 20, 2 * colMax * ECART_COL + 120),
      hauteur: 140 + ligMax * ECART_LIG,
    };
  });
  // Le pas s'agrandit si un bloc est plus grand, pour qu'aucun ne chevauche son voisin.
  const pasH = Math.max(PAS_H, ...blocs.map((b) => b.largeur + 20));
  const pasV = Math.max(PAS_V, ...blocs.map((b) => b.hauteur + 20));
  for (const b of blocs) {
    b.x = b.site.position.colonne * pasH;
    b.y = b.site.position.ligne * pasV;
  }
  const marge = 20;
  const xs = blocs.flatMap((b) => [b.x, b.x + b.largeur]);
  const ys = blocs.flatMap((b) => [b.y, b.y + b.hauteur]);
  const minX = Math.min(0, ...xs) - marge;
  const minY = Math.min(0, ...ys) - marge;
  const maxX = Math.max(PAS_H, ...xs) + marge;
  const maxY = Math.max(PAS_V, ...ys) + marge;
  return { blocs, boite: { x: minX, y: minY, largeur: maxX - minX, hauteur: maxY - minY } };
}

// ---------- Création des éléments ----------

/** Un bloc de site : un fond arrondi et son nom. */
function creerSite(nom) {
  const g = el('g', { 'data-site': nom });
  const fond = el('rect', { rx: 20 });
  const titre = el('text', { class: 'nom-site' });
  titre.textContent = nom;
  g.append(fond, titre);
  coucheSites.append(g);
  return { g, fond, titre };
}

/** Un équipement : un rond coloré, son nom, son état écrit, accessible au clavier. */
function creerEquipement(id) {
  const g = el('g', { class: 'equipement', role: 'button', tabindex: '0', 'data-id': id });
  const rond = el('circle', { r: 16 });
  const nom = el('text', { y: 36, 'text-anchor': 'middle' });
  nom.textContent = id;
  const texteEtat = el('text', { class: 'texte-etat', y: 52, 'text-anchor': 'middle' });
  g.append(rond, nom, texteEtat);
  const entree = { g, texteEtat, donnees: null };
  g.addEventListener('click', () => ouvrirFiche(id));
  g.addEventListener('keydown', (evenement) => {
    if (evenement.key === 'Enter' || evenement.key === ' ') {
      evenement.preventDefault();
      ouvrirFiche(id);
    }
  });
  coucheEquipements.append(g);
  return entree;
}

// ---------- Mise à jour par identifiant ----------

/** Applique la carte à l'écran : ajoute, déplace et retire seulement ce qui a changé. */
function appliquer(carte, diff) {
  donneesEq.clear();
  for (const site of carte.sites) for (const e of site.equipements) donneesEq.set(e.id, e);
  if (idFicheOuverte !== null && !donneesEq.has(idFicheOuverte)) fermerPanneau();
  if (monde3d) {
    monde3d.mettreAJour(carte, diff, carteActuelle === null);
    return;
  }

  const geo = geometrie(carte);
  const premiere = boiteMonde === null;
  boiteMonde = geo.boite;
  if (premiere) camera.ajuster(); // la caméra ne bouge plus toute seule ensuite : on garde la vue de l'utilisateur

  for (const nom of diff.sites.retires) {
    sitesAffiches.get(nom)?.g.remove();
    sitesAffiches.delete(nom);
  }
  for (const id of diff.equipements.retires) {
    equipementsAffiches.get(id)?.g.remove();
    equipementsAffiches.delete(id);
    if (idFicheOuverte === id) fermerPanneau();
  }

  const points = new Map(); // id -> centre du rond
  for (const bloc of geo.blocs) {
    const nom = bloc.site.nom;
    const entree = sitesAffiches.get(nom) ?? creerSite(nom);
    sitesAffiches.set(nom, entree);
    entree.rect = { x: bloc.x, y: bloc.y, l: bloc.largeur, h: bloc.hauteur };
    entree.fond.setAttribute('x', bloc.x);
    entree.fond.setAttribute('y', bloc.y);
    entree.fond.setAttribute('width', bloc.largeur);
    entree.fond.setAttribute('height', bloc.hauteur);
    entree.titre.setAttribute('x', bloc.x + 22);
    entree.titre.setAttribute('y', bloc.y + 38);

    for (const e of bloc.site.equipements) {
      const x = bloc.x + bloc.largeur / 2 + e.position.colonne * ECART_COL;
      const y = bloc.y + 70 + e.position.ligne * ECART_LIG;
      points.set(e.id, { x, y, site: nom });
      const equipement = equipementsAffiches.get(e.id) ?? creerEquipement(e.id);
      equipementsAffiches.set(e.id, equipement);
      equipement.donnees = e;
      equipement.g.setAttribute('transform', `translate(${x} ${y})`);
      equipement.g.setAttribute('class', `equipement etat-${e.etat}`);
      equipement.g.setAttribute(
        'aria-label',
        `${e.id}, ${e.type}, état ${LIBELLE_ETAT[e.etat] ?? e.etat}`,
      );
      equipement.texteEtat.textContent = e.etat === 'ok' ? '' : (LIBELLE_ETAT[e.etat] ?? e.etat);
    }
  }

  // Câbles : seulement ceux dont les deux bouts sont dessinés.
  const voulus = new Map();
  for (const lien of carte.liens) {
    const a = points.get(lien.equipement_a);
    const b = points.get(lien.equipement_b);
    if (a && b) voulus.set(cleCable(lien), { a, b, coupe: lien.etat === 'coupe' });
  }
  // Un câble entre deux sites est courbé : droit, il passerait derrière les équipements
  // de l'autre site et ferait croire à une chaîne.
  const trace = ({ a, b }) => {
    if (a.site === b.site) return `M ${a.x} ${a.y} L ${b.x} ${b.y}`;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const cx = (a.x + b.x) / 2 - dy * 0.2;
    const cy = (a.y + b.y) / 2 + dx * 0.2;
    return `M ${a.x} ${a.y} Q ${cx} ${cy} ${b.x} ${b.y}`;
  };
  for (const [cle, ligne] of cablesAffiches) {
    if (!voulus.has(cle)) {
      ligne.remove();
      cablesAffiches.delete(cle);
    }
  }
  for (const [cle, cable] of voulus) {
    let chemin = cablesAffiches.get(cle);
    if (!chemin) {
      chemin = el('path', { class: 'cable' });
      coucheCables.append(chemin);
      cablesAffiches.set(cle, chemin);
    }
    chemin.setAttribute('d', trace(cable));
    chemin.setAttribute('class', cable.coupe ? 'cable cable-coupe' : 'cable'); // coupé : rouge pointillé
  }
}

// ---------- Animation d'arrivée (premier chargement seulement) ----------

/** Lance le scan : sites, puis équipements, puis câbles (le CSS règle les délais). */
function demarrerScan() {
  svg.classList.add('scan');
  boutonPasser.hidden = false;
  minuteurScan = window.setTimeout(finirScan, DUREE_SCAN_MS);
}

/** Termine le scan tout de suite (bouton « Passer l'animation » ou fin du délai). */
function finirScan() {
  window.clearTimeout(minuteurScan);
  svg.classList.remove('scan');
  boutonPasser.hidden = true;
}

// ---------- Fiche d'un équipement ----------

let idFicheOuverte = null;
let jetonFiche = 0;
let declencheur = null;
let ficheCourante = null; // la fiche complète de l'équipement ouvert (null tant qu'elle charge)

/** Ajoute une ligne « Nom : valeur » dans la fiche (textContent uniquement). */
function ajouterLigne(libelle, valeur) {
  const p = document.createElement('p');
  const forte = document.createElement('strong');
  forte.textContent = `${libelle} : `;
  p.append(forte, document.createTextNode(valeur ?? '—'));
  contenuFiche.append(p);
}

/** Remplit la fiche. `fiche` vaut null tant que le détail n'est pas arrivé. */
function afficherFiche(id, fiche, message) {
  ficheCourante = fiche;
  boutonLocaliser.disabled = fiche === null; // « Localiser » a besoin de l'emplacement de la fiche
  messageLocalisation.textContent = '';
  boutonInformaticien.hidden = true;
  messageIntervention.textContent = '';
  blocEmplacement.hidden = true; // réaffiché quand l'origine de l'emplacement est connue
  formEmplacement.hidden = true;
  const donnees = donneesEq.get(id);
  const emplacement = fiche?.emplacement ?? null;
  contenuFiche.replaceChildren();
  const titre = document.createElement('h2');
  titre.id = 'titre-fiche';
  titre.textContent = id;
  contenuFiche.append(titre);
  if (message) {
    const p = document.createElement('p');
    p.textContent = message;
    contenuFiche.append(p);
  }
  ajouterLigne('Nom', id);
  ajouterLigne('Type', fiche?.type ?? donnees?.type);
  ajouterLigne('Modèle', fiche?.modele);
  ajouterLigne('IP', fiche?.ip);
  ajouterLigne('État', donnees ? (LIBELLE_ETAT[donnees.etat] ?? donnees.etat) : null);
  ajouterLigne('Site', emplacement?.site);
  ajouterLigne('Bâtiment', emplacement?.batiment);
  ajouterLigne('Étage', emplacement?.etage);
  ajouterLigne('Salle', emplacement?.salle);
  ajouterLigne('Baie', emplacement?.baie);
  ajouterLigne('U', emplacement?.position_u);
}

/** Ouvre le panneau tout de suite avec ce qu'on sait, puis charge la fiche complète. */
async function ouvrirFiche(id) {
  const jeton = ++jetonFiche;
  declencheur = document.activeElement;
  idFicheOuverte = id;
  panneau.setAttribute('aria-labelledby', 'titre-fiche');
  panneau.hidden = false;
  monde3d?.selectionner(id);
  afficherFiche(id, null, 'Chargement de la fiche…');
  boutonFermer.focus();
  try {
    const reponse = await fetch(`/equipements/${encodeURIComponent(id)}`);
    if (!reponse.ok) throw new Error(`Fiche : ${reponse.status}`);
    const fiche = await reponse.json();
    if (jeton === jetonFiche) {
      afficherFiche(id, fiche, null);
      void majIntervention(id, jeton);
      void majEmplacement(id, jeton);
    }
  } catch {
    if (jeton === jetonFiche) afficherFiche(id, null, 'Fiche indisponible pour le moment.');
  }
}

/** Ferme le panneau et rend le focus à l'équipement qui l'avait ouvert. */
function fermerPanneau() {
  jetonFiche += 1;
  idFicheOuverte = null;
  panneau.hidden = true;
  monde3d?.selectionner(null);
  if (declencheur && declencheur.isConnected) declencheur.focus();
  declencheur = null;
}

// ---------- Chargement ----------

/** Affiche un message dans le bandeau d'état (null pour le cacher). */
function messageStatut(texte) {
  statut.textContent = texte ?? '';
  statut.hidden = texte === null;
}

/** Le voyant « en direct » de la barre du haut : ok (à jour), attente (bleu clignotant) ou perdu (gris). */
function voyant(etat, texte) {
  document.querySelector('#direct').dataset.etat = etat;
  document.querySelector('#direct-texte').textContent = texte;
}

/** Les quatre compteurs, calculés depuis la carte. */
function majCompteurs(carte) {
  const equipements = carte.sites.flatMap((s) => s.equipements);
  const nombre = (etat) => equipements.filter((e) => e.etat === etat).length;
  document.querySelector('#kpi-equipements').textContent = String(equipements.length);
  document.querySelector('#kpi-hors-ligne').textContent = String(nombre('down'));
  document.querySelector('#kpi-lents').textContent = String(nombre('lent'));
  document.querySelector('#kpi-sites').textContent = String(carte.sites.length);
}

/** Empreinte du contenu, sans l'horodatage qui change à chaque photo. */
function empreinte(carte) {
  return JSON.stringify({ sites: carte.sites, liens: carte.liens });
}

/** Interroge l'API ; en cas de panne, garde l'ancien dessin et le dit. */
async function charger() {
  if (enCours || !pret) return;
  enCours = true;
  try {
    const reponse = await fetch('/carte', { cache: 'no-store' });
    if (reponse.status === 503) {
      messageStatut('En attente de la première photo du réseau…');
      voyant('attente', 'En attente');
      return;
    }
    if (!reponse.ok) throw new Error(`Carte : ${reponse.status}`);
    const carte = await reponse.json();
    messageStatut(null);
    voyant('ok', 'En direct');
    majCompteurs(carte);
    const date = new Date(carte.horodatage);
    horodatage.textContent = Number.isNaN(date.getTime())
      ? ''
      : `Photo du ${date.toLocaleString('fr-FR')}`;
    const nouvelle = empreinte(carte);
    if (carteActuelle === null) {
      appliquer(carte, comparerCartes(CARTE_VIDE, carte));
      if (!monde3d) demarrerScan(); // la carte 3D a son propre scan d'arrivée
    } else if (nouvelle !== empreinteActuelle) {
      appliquer(carte, comparerCartes(carteActuelle, carte));
    }
    carteActuelle = carte;
    empreinteActuelle = nouvelle;
  } catch {
    messageStatut('Connexion perdue');
    voyant('perdu', 'Connexion perdue');
  } finally {
    enCours = false;
  }
}

// ---------- Corriger l'emplacement ----------

const origineEmplacement = document.querySelector('#origine-emplacement');
const boutonCorriger = document.querySelector('#corriger-emplacement');
const msgEmplacement = document.querySelector('#msg-emplacement');
const boutonCreerSite = document.querySelector('#creer-site-emplacement');
const boutonRevenirAuto = document.querySelector('#revenir-auto');
let detailEmplacement = null;
const urlEmplacement = (id) => `/equipements/${encodeURIComponent(id)}/emplacement`;

/** Lit l'emplacement et son origine ; affiche « automatique » ou « corrigé » (pastille). */
async function majEmplacement(id, jeton) {
  try {
    const reponse = await fetch(urlEmplacement(id), { cache: 'no-store' });
    if (!reponse.ok || jeton !== jetonFiche) return;
    detailEmplacement = await reponse.json();
    blocEmplacement.hidden = false;
    boutonCorriger.hidden = false;
    origineEmplacement.replaceChildren(
      document.createTextNode(
        detailEmplacement.corrige ? 'Origine : corrigé à la main' : 'Origine : lecture automatique',
      ),
    );
    if (detailEmplacement.corrige) {
      const pastille = document.createElement('span');
      pastille.className = 'pastille-corrige';
      pastille.textContent = 'corrigé';
      origineEmplacement.append(pastille);
    }
  } catch {
    // sans cette information, la fiche reste lisible : seule la correction manque
  }
}

function ouvrirFormulaire() {
  const e = detailEmplacement?.emplacement ?? {};
  for (const champ of ['site', 'batiment', 'etage', 'salle', 'baie', 'position_u']) {
    formEmplacement.elements[champ].value = e[champ] ?? '';
  }
  document.querySelector('#sites-connus').replaceChildren(
    ...(detailEmplacement?.sites_connus ?? []).map((nom) => {
      const option = document.createElement('option');
      option.value = nom;
      return option;
    }),
  );
  document.querySelector('#note-persistance').textContent = detailEmplacement?.persistant
    ? 'Les corrections sont gardées dans un fichier.'
    : 'Corrections perdues au redémarrage (aucun fichier configuré).';
  msgEmplacement.textContent = '';
  boutonCreerSite.hidden = true;
  boutonRevenirAuto.hidden = !detailEmplacement?.corrige;
  formEmplacement.hidden = false;
  boutonCorriger.hidden = true;
  formEmplacement.elements.site.focus();
}

function fermerFormulaire() {
  formEmplacement.hidden = true;
  boutonCorriger.hidden = false;
  boutonCorriger.focus();
}

/** Lit le formulaire : un champ vide devient null, un nombre devient un entier. */
function lireFormulaire(creerSite) {
  const texte = (nom) => formEmplacement.elements[nom].value.trim() || null;
  const nombre = (nom) => {
    const v = formEmplacement.elements[nom].value.trim();
    return v === '' ? null : Number(v);
  };
  return {
    site: texte('site') ?? '',
    batiment: texte('batiment'),
    etage: nombre('etage'),
    salle: texte('salle'),
    baie: texte('baie'),
    position_u: nombre('position_u'),
    creer_site: creerSite,
  };
}

/** Après une écriture : la carte est relue (comparaison par id, sans rejouer l'animation), puis la fiche. */
async function apresEcriture(id) {
  await charger();
  const jeton = ++jetonFiche;
  try {
    const reponse = await fetch(`/equipements/${encodeURIComponent(id)}`, { cache: 'no-store' });
    if (reponse.ok && jeton === jetonFiche && idFicheOuverte === id) {
      afficherFiche(id, await reponse.json(), null);
      void majIntervention(id, jeton);
      void majEmplacement(id, jeton);
    }
  } catch {
    // la fiche se rafraîchira à la prochaine ouverture
  }
}

async function enregistrerEmplacement(creerSite) {
  const id = idFicheOuverte;
  if (id === null) return;
  msgEmplacement.textContent = '';
  const corps = lireFormulaire(creerSite);
  if (!corps.site) {
    msgEmplacement.textContent = 'Le site est obligatoire.';
    return;
  }
  try {
    const reponse = await fetch(urlEmplacement(id), {
      method: 'PUT',
      headers: { 'X-Zeus-Action': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify(corps),
    });
    if (reponse.status === 409) {
      msgEmplacement.textContent = `Le site « ${corps.site} » n'existe pas encore. Le créer ?`;
      boutonCreerSite.hidden = false;
      return;
    }
    if (reponse.status === 422) {
      msgEmplacement.textContent = 'Valeurs refusées : étage de 0 à 200, U de 1 à 60, textes de 40 caractères.';
      return;
    }
    if (!reponse.ok) throw new Error(`Emplacement : ${reponse.status}`);
    fermerFormulaire();
    await apresEcriture(id);
  } catch {
    msgEmplacement.textContent = "La correction n'a pas pu être enregistrée.";
  }
}

async function revenirAutomatique() {
  const id = idFicheOuverte;
  if (id === null) return;
  try {
    const reponse = await fetch(urlEmplacement(id), { method: 'DELETE', headers: { 'X-Zeus-Action': '1' } });
    if (!reponse.ok) throw new Error(`Emplacement : ${reponse.status}`);
    fermerFormulaire();
    await apresEcriture(id);
  } catch {
    msgEmplacement.textContent = "Le retour à l'automatique a échoué.";
  }
}

boutonCorriger.addEventListener('click', ouvrirFormulaire);
document.querySelector('#annuler-emplacement').addEventListener('click', fermerFormulaire);
boutonRevenirAuto.addEventListener('click', () => void revenirAutomatique());
boutonCreerSite.addEventListener('click', () => void enregistrerEmplacement(true));
formEmplacement.addEventListener('submit', (evenement) => {
  evenement.preventDefault();
  void enregistrerEmplacement(false);
});

// ---------- Envoyer un informaticien ----------

let incidentFiche = null; // l'incident ouvert de l'équipement de la fiche, s'il y en a un

const heure = (iso) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

/** Cherche l'incident ouvert de l'équipement et l'éventuelle demande ; règle le bouton et le message. */
async function majIntervention(id, jeton) {
  incidentFiche = null;
  try {
    const [rIncidents, rDemandes] = await Promise.all([
      fetch('/incidents', { cache: 'no-store' }),
      fetch('/interventions', { cache: 'no-store' }),
    ]);
    if (!rIncidents.ok || !rDemandes.ok || jeton !== jetonFiche) return;
    const incidents = (await rIncidents.json()).filter((i) => i.equipement_id === id);
    const demandes = await rDemandes.json();
    incidentFiche = incidents.find((i) => i.interface === null) ?? incidents[0] ?? null;
    if (!incidentFiche) return; // pas de panne : rien à envoyer
    ajouterLigne('Incident', incidentFiche.titre || incidentFiche.id);
    if (incidentFiche.symptomes?.length) ajouterLigne('Symptômes', incidentFiche.symptomes.join(' ; '));
    const demande = demandes.find((d) => d.incident_id === incidentFiche.id && d.statut === 'demandee');
    boutonInformaticien.hidden = false;
    boutonInformaticien.disabled = Boolean(demande);
    messageIntervention.textContent = demande ? `Intervention demandée à ${heure(demande.demandee_le)}` : '';
  } catch {
    // sans ces informations, la fiche reste utilisable : seul le bouton manque
  }
}

/** Enregistre la demande (rien n'est envoyé à personne avant la phase 3) et, en démo, envoie la camionnette. */
async function envoyerInformaticien() {
  if (!incidentFiche || idFicheOuverte === null) return;
  boutonInformaticien.disabled = true;
  try {
    const reponse = await fetch(`/incidents/${encodeURIComponent(incidentFiche.id)}/intervention`, POST);
    if (!reponse.ok) throw new Error(`Intervention : ${reponse.status}`);
    const demande = await reponse.json();
    messageIntervention.textContent = `Demande enregistrée. L'envoi de notifications arrivera en phase 3. Intervention demandée à ${heure(demande.demandee_le)}`;
    if (modeDemo && demande.site) extensionDemo?.envoyerCamionnette?.(demande.site);
  } catch {
    messageIntervention.textContent = "La demande n'a pas pu être enregistrée.";
    boutonInformaticien.disabled = false;
  }
}
boutonInformaticien.addEventListener('click', () => void envoyerInformaticien());

// ---------- Analyse du réseau (bouton « Analyser le réseau ») ----------

const carteVide = document.querySelector('#vide');
const listePhases = document.querySelector('#phases');
const erreurAnalyse = document.querySelector('#vide-erreur');
const boutonsAnalyse = [document.querySelector('#analyser'), document.querySelector('#analyser-grand')];
const bandeauPartiel = document.querySelector('#bandeau-partiel');
const boutonReessayer = document.querySelector('#reessayer');

/** Analyse « terminée, partielle » : on dit ce qui n'a pas répondu et pourquoi, jamais « terminée » tout court. */
function afficherBandeauPartiel(etat) {
  const partielle = etat?.partielle === true;
  bandeauPartiel.hidden = !partielle;
  if (!partielle) return;
  const n = etat.muets.length;
  document.querySelector('#bandeau-partiel-titre').textContent =
    n > 0
      ? `Analyse partielle : ${n} équipement(s) n'ont pas répondu`
      : 'Analyse partielle : le résultat est peut-être incomplet';
  document.querySelector('#bandeau-partiel-liste').replaceChildren(
    ...etat.problemes.map((texte) => {
      const li = document.createElement('li');
      li.textContent = texte;
      return li;
    }),
  );
}

/** Affiche les phases telles que l'API les rapporte : jamais de pourcentage, seulement ce qui est fait. */
function afficherPhases(phases) {
  listePhases.replaceChildren(
    ...phases.map((p) => {
      const li = document.createElement('li');
      li.dataset.etat = p.etat;
      li.textContent = p.detail ? `${p.libelle} : ${p.detail}` : p.libelle;
      return li;
    }),
  );
}

function reglerBoutonsAnalyse(actif) {
  for (const b of boutonsAnalyse) b.disabled = !actif;
}

const pause = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));

/** Lance une analyse, suit ses phases réelles, puis dessine (ou compare) la carte. */
async function analyser() {
  reglerBoutonsAnalyse(false);
  boutonReessayer.disabled = true;
  bandeauPartiel.hidden = true; // le résultat précédent n'est plus d'actualité
  erreurAnalyse.hidden = true;
  document.querySelector('#vide-titre').textContent = carteActuelle === null ? 'Analyse du réseau…' : 'Nouvelle analyse…';
  document.querySelector('#vide-texte').hidden = true;
  carteVide.hidden = false;
  try {
    const depart = await fetch('/analyse', POST);
    if (!depart.ok && depart.status !== 409) throw new Error(`Analyse : ${depart.status}`);
    let etat;
    do {
      await pause(350);
      const reponse = await fetch('/analyse/etat', { cache: 'no-store' });
      if (!reponse.ok) throw new Error(`Avancement : ${reponse.status}`);
      etat = await reponse.json();
      afficherPhases(etat.phases);
    } while (etat.en_cours);
    if (etat.erreur) throw new Error(etat.erreur);
    afficherBandeauPartiel(etat);
    // Les phases terminées restent lisibles un instant avant le dessin (une analyse rapide passerait inaperçue).
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) await pause(1500);
    carteVide.hidden = true;
    pret = true;
    await charger(); // la première fois : animation de construction ; ensuite : comparaison par id
  } catch (erreur) {
    const clair = erreur instanceof Error && !/^(Analyse|Avancement) : \d+$/.test(erreur.message);
    erreurAnalyse.textContent = clair ? erreur.message : "L'analyse n'a pas pu se lancer.";
    erreurAnalyse.hidden = false;
    document.querySelector('#vide-titre').textContent = carteActuelle === null ? 'Aucun réseau analysé' : 'Analyse échouée';
  } finally {
    reglerBoutonsAnalyse(true);
    boutonReessayer.disabled = false;
    if (carteActuelle !== null) document.querySelector('#analyser').textContent = 'Réanalyser';
  }
}
for (const b of [...boutonsAnalyse, boutonReessayer]) b.addEventListener('click', () => void analyser());

/** Au démarrage : en mode « analyse manuelle », la carte reste vide tant qu'aucune analyse n'a abouti. */
async function preparerAnalyse() {
  try {
    const mode = await (await fetch('/mode', { cache: 'no-store' })).json();
    modeDemo = mode.demo === true;
    if (mode.analyse_manuelle !== true) return;
    boutonsAnalyse[0].hidden = false;
    const etat = await (await fetch('/analyse/etat', { cache: 'no-store' })).json();
    if (etat.terminee) {
      boutonsAnalyse[0].textContent = 'Réanalyser';
      afficherBandeauPartiel(etat);
      return;
    }
    pret = false; // pas d'analyse faite : on ne demande pas /carte (elle répondrait 503)
    carteVide.hidden = false;
    horodatage.textContent = 'Aucun réseau analysé';
    voyant('attente', 'Aucune analyse');
  } catch {
    // pas de /mode : l'application se comporte comme avant
  }
}

// ---------- Fil d'Ariane de la descente ----------

const filAriane = document.querySelector('#fil-ariane');
const listeFil = document.querySelector('#fil-liste');
const legendeFil = document.querySelector('#fil-legende');

/** Affiche le fil (Réseau > Site > Étage > Baie > Équipement) ; `etat` vaut null quand la descente se ferme. */
function afficherFil(etat) {
  filAriane.hidden = etat === null;
  if (etat === null) {
    listeFil.replaceChildren();
    legendeFil.textContent = '';
    return;
  }
  listeFil.replaceChildren(
    ...etat.fil.map((texte, i) => {
      const li = document.createElement('li');
      li.textContent = texte;
      if (i === etat.fil.length - 1) li.setAttribute('aria-current', 'step');
      return li;
    }),
  );
  legendeFil.textContent = etat.legende;
}

// ---------- Localisation 3D ----------

/**
 * La carte vue par la localisation : zoom de la caméra sur un site (p de 0 à 1), puis retour
 * à la vue que l'utilisateur avait avant.
 */
let etatAvantZoom = null;
const vue2dSvg = {
  zoomer(nomSite, p) {
    const bloc = sitesAffiches.get(nomSite)?.rect;
    if (!bloc) return;
    etatAvantZoom ??= camera.lire();
    const vue = camera.vue();
    const boite = { x: bloc.x, y: bloc.y, largeur: bloc.l, hauteur: bloc.h };
    const cible = recentrer(boite, vue, 40, camera.bornes());
    camera.fixer(interpoler(etatAvantZoom, cible, p, vue));
  },
  reinitialiser() {
    if (etatAvantZoom) camera.fixer(etatAvantZoom);
    etatAvantZoom = null;
  },
};
const vue2d = monde3d ? monde3d.vueLocalisation : vue2dSvg;

/** « Localiser » : cherche l'incident de port éventuel, puis charge et lance la 3D à la demande. */
async function localiser() {
  if (!ficheCourante || idFicheOuverte === null) return;
  const id = idFicheOuverte;
  messageLocalisation.textContent = '';
  let incident = null;
  try {
    const reponse = await fetch('/incidents', { cache: 'no-store' });
    if (reponse.ok) incident = choisirIncident(await reponse.json(), id);
  } catch {
    // sans la liste des incidents, on localise quand même, sans surbrillance de port
  }
  if (monde3d) {
    // Même scène que la carte : la fiche reste ouverte (l'information d'abord), la descente joue à côté.
    const resultat = monde3d.descendre({
      equipementId: id,
      etat: donneesEq.get(id)?.etat,
      emplacement: ficheCourante?.emplacement ?? null,
      incident,
    });
    if (!resultat.ok) messageLocalisation.textContent = 'Emplacement inconnu : impossible de localiser cet équipement.';
    return;
  }
  try {
    const { lancerLocalisation } = await import('./localisation.js'); // Three.js ne charge qu'ici
    const resultat = lancerLocalisation({
      equipementId: id,
      etat: donneesEq.get(id)?.etat,
      emplacement: ficheCourante?.emplacement ?? null,
      incident,
      vue2d,
      declencheur: boutonLocaliser,
    });
    if (resultat.ok) return;
    messageLocalisation.textContent =
      resultat.raison === 'emplacement-inconnu'
        ? "Emplacement inconnu : impossible de localiser cet équipement."
        : "La 3D n'est pas disponible sur cet appareil";
  } catch {
    messageLocalisation.textContent = "La 3D n'est pas disponible sur cet appareil";
  }
}

boutonLocaliser.addEventListener('click', () => void localiser());
boutonPasser.addEventListener('click', () => (monde3d ? monde3d.finirAnimations() : finirScan()));
boutonFermer.addEventListener('click', fermerPanneau);
document.addEventListener('keydown', (evenement) => {
  if (evenement.key !== 'Escape') return;
  if (!panneau.hidden) fermerPanneau();
  else if (monde3d?.siteFocus()) monde3d.retourReseau(); // Échap : fiche d'abord, puis retour au réseau
});

// ---------- Recherche, dock Journal / Sites, thème ----------

let ips = {}; // id -> IP, lue dans /equipements quand on se met à chercher
async function chargerIps() {
  try {
    const reponse = await fetch('/equipements', { cache: 'no-store' });
    if (reponse.ok) ips = Object.fromEntries((await reponse.json()).map((e) => [e.id, e.ip]));
  } catch {
    // sans les IP, on cherche quand même par nom, type et site
  }
}
const siteDe = (id) => carteActuelle?.sites.find((s) => s.equipements.some((e) => e.id === id))?.nom ?? null;
const actionsOutils = {
  /** Va voir un équipement : vol vers son site (carte 3D) puis fiche. */
  equipement(id, site = siteDe(id)) {
    if (site) monde3d?.focaliser(site);
    void ouvrirFiche(id);
  },
  site: (nom) => monde3d?.focaliser(nom),
  surligner: (ids) => monde3d?.surligner(ids),
};
const donneesOutils = () => ({ carte: carteActuelle, ips });
document.querySelector('#champ-recherche').addEventListener('focus', () => void chargerIps(), { once: true });
brancherRecherche({
  champ: document.querySelector('#champ-recherche'),
  liste: document.querySelector('#resultats'),
  chercher,
  donnees: donneesOutils,
  actions: actionsOutils,
});
brancherDock({
  dock: document.querySelector('#dock'),
  panneau: document.querySelector('#dock-panneau'),
  titre: document.querySelector('#dock-titre'),
  liste: document.querySelector('#dock-liste'),
  donnees: donneesOutils,
  actions: actionsOutils,
});
brancherTheme(document.querySelector('#theme'), () => monde3d?.rafraichirPalette());

// Mode démonstration : décor animé (points sur les liens, camionnettes) AVANT tout inventé, donc jamais
// avec de vraies données. Le serveur dit explicitement s'il est en démo (/mode) ; le badge reste visible.
async function brancherDemo() {
  if (!monde3d) return;
  try {
    const reponse = await fetch('/mode', { cache: 'no-store' });
    if (!reponse.ok || (await reponse.json()).demo !== true) return;
    const { fabriqueDemo } = await import('./demo3d.js');
    extensionDemo = monde3d.etendre(fabriqueDemo);
    document.querySelector('#badge-demo').hidden = false;
  } catch {
    // pas de /mode ou démo indisponible : rien n'est ajouté
  }
}
void brancherDemo();

void preparerAnalyse().then(() => charger());
window.setInterval(() => void charger(), INTERVALLE_MS);

// Étapes de la localisation 3D. Fonctions pures : des données seulement, aucun accès au DOM,
// donc testables sans navigateur. localisation.js joue ces étapes dans la scène Three.js.

/** Durée de chaque étape, en secondes à vitesse normale (le total fait environ 12 s). */
export const DUREES = {
  zoom: 1.5, // la carte 2D zoome sur le site
  fondu: 0.8, // fondu vers la 3D
  toit: 1.5, // le toit se soulève
  etage: 1.8, // l'étage se détache de la pile
  salle: 1.0, // la salle s'éclaire
  baie: 1.5, // la baie s'ouvre
  equipement: 2.0, // l'équipement sort à sa position U
  port: 1.9, // le port en panne s'allume
};

/** Plafond du nombre d'étages dessinés : l'étage vient de l'équipement, la boucle reste bornée. */
export const ETAGES_MAX = 20;

/**
 * Nombre d'étages dessinés : au moins 3, un de plus que l'étage de l'équipement, au plus
 * ETAGES_MAX (la légende, elle, garde le vrai numéro d'étage).
 */
export function nombreEtages(etage) {
  const demande = Number.isFinite(etage) ? etage + 1 : 1;
  return Math.min(Math.max(demande, 3), ETAGES_MAX);
}

/** L'étage qu'on dessine comme « cible » : le vrai étage, ramené dans la pile dessinée. */
export function etageDessine(etage) {
  const n = nombreEtages(etage);
  return Math.min(Math.max(Number.isFinite(etage) ? etage : 0, 0), n - 1);
}

/** Le premier incident OUVERT qui nomme un port de cet équipement, ou null. */
export function choisirIncident(incidents, equipementId) {
  const trouve = (incidents ?? []).find(
    (i) => i.equipement_id === equipementId && !i.clos_le && i.interface,
  );
  return trouve ?? null;
}

const present = (valeur) => valeur !== null && valeur !== undefined && valeur !== '';

/**
 * La liste des étapes à jouer, dans l'ordre, pour un emplacement et un incident (ou null).
 * Chaque étape : { type, duree, debut, legende, ...données }. Un champ absent (étage, salle,
 * baie, U) fait simplement sauter l'étape qui lui correspond. Sans site : liste vide.
 */
export function etapesDeLocalisation(emplacement, incident) {
  if (!emplacement || !present(emplacement.site)) return [];
  const { site, batiment, etage, salle, baie, position_u: u } = emplacement;
  const etapes = [
    { type: 'zoom', site, legende: `Site ${site}` },
    { type: 'fondu', legende: `Site ${site}` },
    {
      type: 'toit',
      legende: present(batiment) ? `Bâtiment ${batiment} : le toit se soulève` : 'Le toit se soulève',
    },
  ];
  if (present(etage)) {
    etapes.push({
      type: 'etage',
      etage,
      nombreEtages: nombreEtages(etage),
      legende: etage === 0 ? 'Rez-de-chaussée' : `Étage ${etage}`,
    });
  }
  if (present(salle)) etapes.push({ type: 'salle', salle, legende: `Salle : ${salle}` });
  if (present(baie)) etapes.push({ type: 'baie', baie, legende: `Baie ${baie}` });
  if (present(u)) {
    etapes.push({ type: 'equipement', u, legende: `Position ${u} U` });
    if (incident && present(incident.interface)) {
      etapes.push({
        type: 'port',
        interface: incident.interface,
        legende: `Port ${incident.interface} en panne`,
      });
    }
  }
  let debut = 0;
  for (const etape of etapes) {
    etape.duree = DUREES[etape.type];
    etape.debut = debut;
    debut += etape.duree;
  }
  return etapes;
}

/** Durée totale d'une liste d'étapes, en secondes à vitesse normale. */
export function dureeTotale(etapes) {
  const derniere = etapes[etapes.length - 1];
  return derniere ? derniere.debut + derniere.duree : 0;
}

/** La phrase qui résume la localisation (légende de l'état final). */
export function legendeFinale(equipementId, emplacement, incident) {
  if (!emplacement || !present(emplacement.site)) return `${equipementId} : emplacement inconnu`;
  const morceaux = [`Site ${emplacement.site}`];
  if (present(emplacement.batiment)) morceaux.push(`bâtiment ${emplacement.batiment}`);
  if (present(emplacement.etage)) {
    morceaux.push(emplacement.etage === 0 ? 'rez-de-chaussée' : `étage ${emplacement.etage}`);
  }
  if (present(emplacement.salle)) morceaux.push(`salle ${emplacement.salle}`);
  if (present(emplacement.baie)) morceaux.push(`baie ${emplacement.baie}`);
  if (present(emplacement.position_u)) morceaux.push(`${emplacement.position_u} U`);
  let texte = `${equipementId} : ${morceaux.join(', ')}`;
  if (incident && present(incident.interface)) texte += `. Port ${incident.interface} en panne`;
  return texte;
}

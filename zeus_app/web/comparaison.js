// Comparaison de deux cartes. Fonctions pures : elles ne modifient jamais leurs entrées.

/** Clé d'un câble, la même quel que soit l'ordre de ses deux extrémités. */
export function cleCable(lien) {
  return [
    `${lien.equipement_a}|${lien.interface_a}`,
    `${lien.equipement_b}|${lien.interface_b}`,
  ]
    .sort()
    .join('~');
}

/** Liste à plat des équipements d'une carte, chacun avec le nom de son site. */
export function aplatir(carte) {
  return carte.sites.flatMap((site) => site.equipements.map((e) => ({ ...e, site: site.nom })));
}

/** La case d'un élément, sous forme de texte comparable. */
const caseDe = (x) => `${x.position.colonne},${x.position.ligne}`;

/** Compare deux listes par identifiant : ajoutés, retirés, déplacés. */
function comparerParId(avant, apres, id, emplacement) {
  const a = new Map(avant.map((x) => [id(x), x]));
  const b = new Map(apres.map((x) => [id(x), x]));
  return {
    ajoutes: [...b.keys()].filter((k) => !a.has(k)),
    retires: [...a.keys()].filter((k) => !b.has(k)),
    deplaces: [...b.keys()].filter(
      (k) => a.has(k) && emplacement(a.get(k)) !== emplacement(b.get(k)),
    ),
  };
}

/**
 * Différences entre l'ancienne et la nouvelle carte.
 * Renvoie { sites, equipements, cables } ; `equipements.etatModifie` liste
 * les identifiants dont l'état (ok, lent, down) a changé.
 */
export function comparerCartes(ancienne, nouvelle) {
  const avantEq = aplatir(ancienne);
  const apresEq = aplatir(nouvelle);
  const etatAvant = new Map(avantEq.map((e) => [e.id, e.etat]));
  const equipements = comparerParId(avantEq, apresEq, (e) => e.id, (e) => `${e.site}:${caseDe(e)}`);
  equipements.etatModifie = apresEq
    .filter((e) => etatAvant.has(e.id) && etatAvant.get(e.id) !== e.etat)
    .map((e) => e.id);
  const cAvant = new Set(ancienne.liens.map(cleCable));
  const cApres = new Set(nouvelle.liens.map(cleCable));
  return {
    sites: comparerParId(ancienne.sites, nouvelle.sites, (s) => s.nom, caseDe),
    equipements,
    cables: {
      ajoutes: [...cApres].filter((c) => !cAvant.has(c)),
      retires: [...cAvant].filter((c) => !cApres.has(c)),
    },
  };
}

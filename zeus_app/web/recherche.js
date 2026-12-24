// Recherche dans la carte : fonction pure (aucun accès au DOM), testable avec node.
// On cherche dans le nom, le type et l'IP des équipements, et dans le nom des sites.

const MAX_RESULTATS = 8;
const normaliser = (texte) =>
  String(texte ?? '')
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim();

/**
 * `carte` : la réponse de /carte ; `ips` : { id: ip } (lue dans /equipements, peut être vide).
 * Renvoie { equipements: [{ id, type, site, ip }], sites: [nom] }, au plus MAX_RESULTATS de chaque.
 */
export function chercher(requete, carte, ips = {}) {
  const q = normaliser(requete);
  const vide = { equipements: [], sites: [] };
  if (q === '' || !carte) return vide;
  const sites = carte.sites.map((s) => s.nom).filter((nom) => normaliser(nom).includes(q));
  const equipements = [];
  for (const site of carte.sites) {
    for (const e of site.equipements) {
      const ip = ips[e.id] ?? null;
      const champs = [e.id, e.type, site.nom, ip].map(normaliser);
      if (champs.some((c) => c.includes(q))) equipements.push({ id: e.id, type: e.type, site: site.nom, ip });
    }
  }
  equipements.sort((a, b) => a.id.localeCompare(b.id));
  return { equipements: equipements.slice(0, MAX_RESULTATS), sites: sites.slice(0, MAX_RESULTATS) };
}

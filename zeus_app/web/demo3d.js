// Décor ANIMÉ réservé à la démonstration : points qui circulent sur les liens et camionnettes jaunes.
// Rien de tout cela ne vient de l'API (elle n'a ni trafic ni interventions) : c'est inventé pour que la
// démo ressemble au prototype. Ce fichier n'est chargé par carte.js que si /mode répond « demo : true »,
// et la page affiche en permanence le badge « DÉMO ». Jamais avec de vraies données.

const VITESSE_POINT = 0.35; // fraction du lien parcourue par seconde
const VITESSE_VAN = 0.08;
const HAUTEUR = 0.05; // au-dessus de la route

/** Fabrique le décor ; reçoit ce que monde3d.etendre() donne (THREE, scene, liens(), ...). */
export function fabriqueDemo({ THREE, scene, hauteurSol, liens, sites, demander, sansAnimation }) {
  const groupe = new THREE.Group();
  scene.add(groupe);
  const geoPoint = new THREE.SphereGeometry(0.11, 12, 8);
  const matPoint = new THREE.MeshBasicMaterial({ color: '#FFFFFF' });
  const geoCaisse = new THREE.BoxGeometry(0.7, 0.34, 0.36);
  const geoCabine = new THREE.BoxGeometry(0.28, 0.28, 0.34);
  const matCaisse = new THREE.MeshBasicMaterial({ color: '#F5C022' });
  const matCabine = new THREE.MeshBasicMaterial({ color: '#D9A300' });
  let signature = '';
  let mobiles = []; // { objet, lien, t, vitesse, sens }
  let envoi = null; // la camionnette partie pour une intervention : { objet, de, vers, t, finiA }

  function fabriquerCamionnette() {
    const van = new THREE.Group();
    const caisse = new THREE.Mesh(geoCaisse, matCaisse);
    caisse.position.y = 0.17;
    const cabine = new THREE.Mesh(geoCabine, matCabine);
    cabine.position.set(0.45, 0.14, 0);
    van.add(caisse, cabine);
    return van;
  }

  function reconstruire(courants) {
    groupe.clear();
    if (envoi) groupe.add(envoi.objet); // clear() a aussi retiré la camionnette d'intervention
    mobiles = [];
    courants.forEach((lien, i) => {
      if (lien.coupe) return; // rien ne circule sur un câble coupé
      for (let k = 0; k < 2; k += 1) {
        const objet = new THREE.Mesh(geoPoint, matPoint);
        groupe.add(objet);
        mobiles.push({ objet, lien, t: (k + (i % 3) / 3) / 2, vitesse: VITESSE_POINT, sens: 1, haut: HAUTEUR + 0.06 });
      }
      if (lien.wan) {
        const van = new THREE.Group();
        const caisse = new THREE.Mesh(geoCaisse, matCaisse);
        caisse.position.y = 0.17;
        const cabine = new THREE.Mesh(geoCabine, matCabine);
        cabine.position.set(0.45, 0.14, 0);
        van.add(caisse, cabine);
        groupe.add(van);
        mobiles.push({ objet: van, lien, t: 0.1 + (i % 4) * 0.2, vitesse: VITESSE_VAN, sens: 1, haut: HAUTEUR, van: true });
      }
    });
  }

  function placer(m) {
    const { a, b } = m.lien;
    const p = m.sens === 1 ? m.t : 1 - m.t;
    m.objet.position.set(a.x + (b.x - a.x) * p, hauteurSol + m.haut, a.z + (b.z - a.z) * p);
    if (m.van) m.objet.rotation.y = Math.atan2(-(b.z - a.z) * m.sens, (b.x - a.x) * m.sens);
  }

  return {
    /** Intervention demandée : une camionnette quitte le premier site et roule jusqu'au site demandé. */
    envoyerCamionnette(nomSite) {
      const tous = sites();
      const vers = tous.find((s) => s.nom === nomSite);
      if (!vers) return;
      const de = tous.find((s) => s.nom !== nomSite) ?? vers;
      if (envoi) groupe.remove(envoi.objet);
      const objet = fabriquerCamionnette();
      groupe.add(objet);
      envoi = { objet, de, vers, t: sansAnimation() ? 1 : 0, arrivee: null };
      demander();
    },
    animer(_maintenant, dt) {
      const courants = liens();
      const sig = courants.map((l) => `${l.a.x},${l.a.z},${l.b.x},${l.b.z},${l.wan},${l.coupe}`).join('|');
      if (sig !== signature) {
        signature = sig;
        reconstruire(courants);
      }
      if (envoi) {
        envoi.t = Math.min(1, envoi.t + 0.12 * dt);
        const { de, vers } = envoi;
        envoi.objet.position.set(
          de.x + (vers.x - de.x) * envoi.t,
          hauteurSol + HAUTEUR,
          de.z + (vers.z - de.z) * envoi.t,
        );
        envoi.objet.rotation.y = Math.atan2(-(vers.z - de.z), vers.x - de.x);
      }
      if (sansAnimation()) {
        for (const m of mobiles) m.objet.visible = false; // mouvement réduit : le décor ne bouge pas
        return false;
      }
      for (const m of mobiles) m.objet.visible = true;
      groupe.visible = true;
      for (const m of mobiles) {
        m.t += m.vitesse * dt;
        if (m.t >= 1) {
          m.t -= 1;
          if (m.van) m.sens *= -1; // la camionnette fait des allers-retours
        }
        placer(m);
      }
      return mobiles.length > 0 || (envoi !== null && envoi.t < 1); // la boucle continue tant que quelque chose bouge
    },
    detruire() {
      scene.remove(groupe);
      for (const x of [geoPoint, matPoint, geoCaisse, geoCabine, matCaisse, matCabine]) x.dispose();
    },
  };
}

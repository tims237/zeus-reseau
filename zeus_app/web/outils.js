// Outils de la page : recherche (barre du haut), dock Journal / Sites (en bas à gauche) et thème manuel.
// Sécurité : tout ce qui vient de l'API entre dans la page par textContent seulement.

const LIBELLE_ETAT = { ok: 'normal', lent: 'lent', down: 'hors ligne' };

function ligne(classe, texte, auClic, etat) {
  const li = document.createElement('li');
  const b = document.createElement('button');
  b.type = 'button';
  b.className = classe;
  if (etat) b.dataset.etat = etat;
  b.textContent = texte;
  b.addEventListener('click', auClic);
  li.append(b);
  return li;
}

/** Thème : auto (celui du système), clair ou sombre ; le choix est retenu dans le navigateur. */
export function brancherTheme(bouton, apresChangement) {
  const ordre = ['auto', 'clair', 'sombre'];
  const lire = () => {
    try {
      return ordre.includes(localStorage.getItem('zeus-theme')) ? localStorage.getItem('zeus-theme') : 'auto';
    } catch {
      return 'auto';
    }
  };
  const appliquer = (theme) => {
    if (theme === 'auto') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme === 'clair' ? 'light' : 'dark';
    bouton.textContent = `Thème : ${theme}`;
    bouton.setAttribute('aria-label', `Thème ${theme}, cliquer pour changer`);
    apresChangement();
  };
  appliquer(lire());
  bouton.addEventListener('click', () => {
    const suivant = ordre[(ordre.indexOf(lire()) + 1) % ordre.length];
    try {
      localStorage.setItem('zeus-theme', suivant);
    } catch {
      // stockage refusé : le thème vaut pour cette page seulement
    }
    appliquer(suivant);
  });
}

/**
 * Recherche : `chercher` (pure), `donnees()` renvoie { carte, ips }, `actions` : { equipement(id, site), site(nom),
 * surligner(ids) }.
 */
export function brancherRecherche({ champ, liste, chercher, donnees, actions }) {
  let resultats = [];
  const fermer = () => {
    liste.hidden = true;
    liste.replaceChildren();
    champ.setAttribute('aria-expanded', 'false');
  };
  const choisir = (r) => {
    if (r.id) actions.equipement(r.id, r.site);
    else actions.site(r.nom);
    fermer();
  };
  const maj = () => {
    const { carte, ips } = donnees();
    const trouve = chercher(champ.value, carte, ips);
    actions.surligner(trouve.equipements.map((e) => e.id));
    resultats = [
      ...trouve.sites.map((nom) => ({ nom, texte: `Site ${nom}` })),
      ...trouve.equipements.map((e) => ({ ...e, texte: `${e.id}${e.ip ? ` · ${e.ip}` : ''} · ${e.site}` })),
    ];
    liste.replaceChildren();
    if (champ.value.trim() === '') return fermer();
    if (resultats.length === 0) {
      const li = document.createElement('li');
      li.className = 'aucun';
      li.textContent = 'Aucun résultat';
      liste.append(li);
    }
    for (const r of resultats) liste.append(ligne('resultat', r.texte, () => choisir(r)));
    liste.hidden = false;
    champ.setAttribute('aria-expanded', 'true');
  };
  champ.addEventListener('input', maj);
  champ.addEventListener('focus', maj);
  champ.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && resultats[0]) choisir(resultats[0]);
    else if (e.key === 'Escape' && champ.value !== '') {
      e.stopPropagation(); // Échap vide la recherche avant de fermer la fiche
      champ.value = '';
      actions.surligner([]);
      fermer();
    }
  });
  document.addEventListener('click', (e) => {
    if (!champ.parentElement.contains(e.target)) fermer();
  });
}

/** Dock : « Journal » (incidents ouverts puis clos) et « Sites » ; « Conseiller » reste grisé (phase 4). */
export function brancherDock({ dock, panneau, titre, liste, donnees, actions }) {
  let ouvert = null;
  const fermer = () => {
    ouvert = null;
    panneau.hidden = true;
    for (const b of dock.querySelectorAll('button[data-vue]')) b.setAttribute('aria-pressed', 'false');
  };
  const remplir = (vue, elements, vide) => {
    liste.replaceChildren(...elements);
    if (elements.length === 0) {
      const li = document.createElement('li');
      li.className = 'aucun';
      li.textContent = vide;
      liste.append(li);
    }
    titre.textContent = vue === 'journal' ? 'Journal des incidents' : 'Sites';
  };
  async function ouvrirJournal() {
    remplir('journal', [], 'Chargement…');
    try {
      const demandes = await fetch('/interventions', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : []))
        .catch(() => []); // sans elles, le journal reste lisible
      const [ouverts, clos] = await Promise.all(
        ['/incidents', '/incidents/historique'].map(async (url) => {
          const r = await fetch(url, { cache: 'no-store' });
          if (!r.ok) throw new Error(url);
          return r.json();
        }),
      );
      if (ouvert !== 'journal') return;
      const date = (iso) => new Date(iso).toLocaleString('fr-FR');
      const symptomes = (i) => (i.symptomes?.length ? ` (symptômes : ${i.symptomes.join(' ; ')})` : '');
      const heure = (iso) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
      const items = [
        ...demandes.map((d) => ({
          i: { equipement_id: d.equipement_id, gravite: 'lent' },
          texte: `Intervention ${d.statut === 'close' ? 'close' : 'demandée'} · ${d.motif} · à ${heure(d.demandee_le)}`,
        })),
        ...ouverts.map((i) => ({ i, texte: `Ouvert · ${i.titre || i.id}${symptomes(i)} · depuis le ${date(i.ouvert_le)}` })),
        ...clos.map((i) => ({ i, texte: `Clos · ${i.titre || i.id}${symptomes(i)} · le ${date(i.clos_le)}` })),
      ];
      remplir('journal', items.map(({ i, texte }) => ligne('entree', texte, () => actions.equipement(i.equipement_id), i.gravite === 'down' ? 'down' : 'lent')), 'Aucun incident');
    } catch {
      if (ouvert === 'journal') remplir('journal', [], 'Journal indisponible pour le moment.');
    }
  }
  function ouvrirSites() {
    const { carte } = donnees();
    const sites = carte?.sites ?? [];
    const etat = (s) =>
      s.equipements.some((e) => e.etat === 'down') ? 'down' : s.equipements.some((e) => e.etat === 'lent') ? 'lent' : 'ok';
    remplir(
      'sites',
      sites.map((s) =>
        ligne('entree', `${s.nom} · ${s.equipements.length} équipement(s) · ${LIBELLE_ETAT[etat(s)]}`, () => actions.site(s.nom), etat(s)),
      ),
      'Aucun site',
    );
  }
  for (const b of dock.querySelectorAll('button[data-vue]')) {
    b.addEventListener('click', () => {
      const vue = b.dataset.vue;
      if (ouvert === vue) return fermer();
      fermer();
      ouvert = vue;
      b.setAttribute('aria-pressed', 'true');
      panneau.hidden = false;
      if (vue === 'journal') void ouvrirJournal();
      else ouvrirSites();
    });
  }
  panneau.querySelector('.fermer-dock').addEventListener('click', fermer);
}

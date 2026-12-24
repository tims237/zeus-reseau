"""Tests du placement des sites sur la grille (B12, étape 2)."""

from briques.b12_carte import SITE_INCONNU, placer_sites
from zeus_core.modeles import Position

CENTRE = Position(colonne=0, ligne=0)


def test_la_racine_est_placee_au_centre() -> None:
    # Le site de la racine prend (0, 0) même s'il vient après les autres par ordre alphabétique.
    positions = placer_sites(["LIL", "PAR", "RT"], "RT")
    assert positions["RT"] == CENTRE


def test_meme_reseau_deux_fois_donne_les_memes_positions() -> None:
    # Le placement ne dépend pas de l'ordre dans lequel les sites arrivent.
    premier = placer_sites(["PAR", "LIL", "DC"], "DC")
    second = placer_sites(["DC", "LIL", "PAR"], "DC")
    assert premier == second


def test_un_site_ajoute_au_milieu_ne_deplace_pas_les_autres() -> None:
    # Le piège : LYO s'intercale entre LIL et PAR par ordre alphabétique,
    # mais LIL et PAR doivent garder leur case.
    avant = placer_sites(["LIL", "PAR"], None)
    apres = placer_sites(["LIL", "LYO", "PAR"], None, avant)
    assert apres["LIL"] == avant["LIL"]
    assert apres["PAR"] == avant["PAR"]
    assert apres["LYO"] not in (avant["LIL"], avant["PAR"])


def test_un_site_disparu_garde_sa_case_reservee() -> None:
    # PAR n'est plus vu au scan suivant : sa case reste à lui, LYO ne la prend pas.
    avant = placer_sites(["LIL", "PAR"], None)
    apres = placer_sites(["LIL", "LYO"], None, avant)
    assert apres["PAR"] == avant["PAR"]
    assert apres["LYO"] != avant["PAR"]


def test_nouvelle_racine_quand_le_centre_est_pris() -> None:
    # La stabilité passe avant le centre : l'ancien site garde (0, 0).
    avant = placer_sites(["LIL"], "LIL")
    apres = placer_sites(["LIL", "PAR"], "PAR", avant)
    assert apres["LIL"] == CENTRE
    # Première case libre : l'anneau 1 commence par la ligne -1, colonne -1.
    assert apres["PAR"] == Position(colonne=-1, ligne=-1)


def test_site_inconnu_est_place_en_dernier_puis_garde_sa_case() -> None:
    # Au premier scan : les sites triés par nom, puis « inconnu » en dernier.
    premier = placer_sites([SITE_INCONNU, "PAR", "LIL"], None)
    assert premier["LIL"] == CENTRE
    assert premier["PAR"] == Position(colonne=-1, ligne=-1)
    assert premier[SITE_INCONNU] == Position(colonne=0, ligne=-1)
    # Plus tard, un site arrive : « inconnu » ne bouge pas.
    second = placer_sites([SITE_INCONNU, "AAA", "PAR", "LIL"], None, premier)
    assert second[SITE_INCONNU] == premier[SITE_INCONNU]
    assert second["AAA"] == Position(colonne=1, ligne=-1)


def test_les_positions_deja_placees_ne_sont_pas_modifiees() -> None:
    # La fonction renvoie un nouveau dictionnaire et laisse le sien intact.
    deja = {"LIL": CENTRE}
    copie = dict(deja)
    resultat = placer_sites(["LIL", "PAR"], None, deja)
    assert deja == copie
    assert resultat is not deja


def test_aucune_case_en_double_avec_trente_sites() -> None:
    sites = [f"S{numero:02d}" for numero in range(30)]
    positions = placer_sites(sites, "S07")
    assert len(positions) == 30
    assert len(set(positions.values())) == 30
    assert positions["S07"] == CENTRE


def test_liste_vide_et_sans_racine_donne_un_dictionnaire_vide() -> None:
    assert placer_sites([], None) == {}

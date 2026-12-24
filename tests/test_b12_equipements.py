"""Tests du placement des équipements d'un site (B12, étape 3)."""

from ipaddress import IPv4Address

from briques.b12_carte import placer_equipements
from zeus_core.modeles import Equipement, Position

PROFONDEURS_LABO = {"rt-dc": 0, "rt-lil": 1, "sw-lil": 2, "ap-lil-01": 3}


def _fiches(*noms: str) -> list[Equipement]:
    return [Equipement(id=nom, ip=IPv4Address("10.0.0.1")) for nom in noms]


def _pos(colonne: int, ligne: int) -> Position:
    return Position(colonne=colonne, ligne=ligne)


def test_chaque_equipement_est_sur_la_ligne_de_sa_profondeur() -> None:
    positions = placer_equipements(
        _fiches("ap-lil-01", "rt-dc", "sw-lil", "rt-lil"), PROFONDEURS_LABO
    )
    assert positions == {
        "rt-dc": _pos(0, 0),
        "rt-lil": _pos(0, 1),
        "sw-lil": _pos(0, 2),
        "ap-lil-01": _pos(0, 3),
    }


def test_deux_equipements_de_meme_profondeur_ne_partagent_pas_de_case() -> None:
    # Le premier par ordre alphabétique prend la colonne 0, le suivant la colonne 1.
    profondeurs = {"rt": 0, "b": 1, "a": 1}
    positions = placer_equipements(_fiches("rt", "b", "a"), profondeurs)
    assert positions["a"] == _pos(0, 1)
    assert positions["b"] == _pos(1, 1)
    assert len(set(positions.values())) == 3


def test_meme_entree_donne_les_memes_positions() -> None:
    fiches = _fiches("rt", "b", "a", "c")
    profondeurs = {"rt": 0, "a": 1, "b": 1, "c": 1}
    assert placer_equipements(fiches, profondeurs) == placer_equipements(fiches, profondeurs)


def test_un_equipement_ajoute_au_milieu_ne_deplace_personne() -> None:
    # « b » arrive entre « a » et « c » par ordre alphabétique : a et c gardent leur case.
    profondeurs = {"rt": 0, "a": 1, "b": 1, "c": 1}
    avant = placer_equipements(_fiches("rt", "a", "c"), profondeurs)
    apres = placer_equipements(_fiches("rt", "a", "b", "c"), profondeurs, avant)
    assert apres["a"] == avant["a"]
    assert apres["c"] == avant["c"]
    assert apres["b"] == _pos(-1, 1)  # première colonne libre de la ligne 1 : 0 et 1 sont prises


def test_un_equipement_isole_est_place_sur_la_derniere_ligne() -> None:
    fiches = _fiches("rt-dc", "rt-lil", "sw-lil", "ap-lil-01", "x")
    positions = placer_equipements(fiches, PROFONDEURS_LABO)
    assert positions["x"] == _pos(0, 4)


def test_la_profondeur_d_un_equipement_place_peut_changer_sans_le_deplacer() -> None:
    # La stabilité passe avant l'exactitude : placé en ligne 2, il y reste.
    avant = placer_equipements(_fiches("rt", "x"), {"rt": 0, "x": 2})
    apres = placer_equipements(_fiches("rt", "x"), {"rt": 0, "x": 1}, avant)
    assert avant["x"] == _pos(0, 2)
    assert apres["x"] == avant["x"]


def test_la_ligne_des_isoles_ne_bouge_plus() -> None:
    # « z » est isolé : il prend la ligne 3. Un équipement de profondeur 3 arrive ensuite :
    # il partage la ligne mais pas la case, et z n'a pas bougé.
    profondeurs = {"rt": 0, "a": 1, "b": 2}
    avant = placer_equipements(_fiches("rt", "a", "b", "z"), profondeurs)
    assert avant["z"] == _pos(0, 3)
    profondeurs_apres = {**profondeurs, "c": 3}
    apres = placer_equipements(_fiches("rt", "a", "b", "z", "c"), profondeurs_apres, avant)
    assert apres["z"] == avant["z"]
    assert apres["c"] == _pos(1, 3)


def test_un_equipement_isole_par_une_panne_retrouve_sa_place() -> None:
    avant = placer_equipements(_fiches("rt", "x"), {"rt": 0, "x": 1})
    # Panne : x n'a plus de profondeur, il garde sa case.
    pendant = placer_equipements(_fiches("rt", "x"), {"rt": 0}, avant)
    # Retour : sa profondeur revient, toujours la même case.
    apres = placer_equipements(_fiches("rt", "x"), {"rt": 0, "x": 1}, pendant)
    assert pendant["x"] == avant["x"]
    assert apres["x"] == avant["x"]


def test_une_position_connue_est_gardee_meme_si_l_equipement_n_est_plus_dans_la_liste() -> None:
    avant = placer_equipements(_fiches("rt", "x"), {"rt": 0, "x": 1})
    apres = placer_equipements(_fiches("rt"), {"rt": 0}, avant)
    assert apres["x"] == avant["x"]


def test_les_arguments_ne_sont_pas_modifies() -> None:
    fiches = _fiches("rt", "a")
    deja = {"rt": _pos(0, 0)}
    copie_deja = dict(deja)
    copie_fiches = list(fiches)
    resultat = placer_equipements(fiches, {"rt": 0, "a": 1}, deja)
    assert deja == copie_deja
    assert fiches == copie_fiches
    assert resultat is not deja


def test_liste_vide_donne_un_dictionnaire_vide() -> None:
    assert placer_equipements([], {}) == {}

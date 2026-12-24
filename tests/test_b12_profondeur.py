"""Tests du calcul des profondeurs dans l'arbre des liens (B12, étape 3)."""

from briques.b12_carte import calculer_profondeurs
from zeus_core.modeles import Lien


def _lien(a: str, b: str) -> Lien:
    # Les ports ne comptent pas ici : seuls les deux bouts du câble nous intéressent.
    return Lien(equipement_a=a, interface_a="eth1", equipement_b=b, interface_b="eth1")


LIENS_LABO = [
    _lien("rt-dc", "rt-lil"),
    _lien("rt-lil", "sw-lil"),
    _lien("sw-lil", "ap-lil-01"),
]


def test_labo_a_quatre_equipements() -> None:
    # La racine est à 0 ; chaque câble ajoute un niveau.
    assert calculer_profondeurs("rt-dc", LIENS_LABO) == {
        "rt-dc": 0,
        "rt-lil": 1,
        "sw-lil": 2,
        "ap-lil-01": 3,
    }


def test_les_liens_ne_sont_pas_orientes() -> None:
    # Un câble n'a pas de sens : inverser les deux bouts ne change rien.
    inverses = [_lien(lien.equipement_b, lien.equipement_a) for lien in LIENS_LABO]
    assert calculer_profondeurs("rt-dc", inverses) == calculer_profondeurs("rt-dc", LIENS_LABO)


def test_une_boucle_de_liens_ne_bloque_pas() -> None:
    # Trois équipements reliés en triangle : le calcul s'arrête quand même.
    triangle = [_lien("a", "b"), _lien("b", "c"), _lien("c", "a")]
    assert calculer_profondeurs("a", triangle) == {"a": 0, "b": 1, "c": 1}


def test_un_equipement_sans_chemin_vers_la_racine_est_absent() -> None:
    # sw-lil n'est relié à rien qui mène à rt-dc : il n'a pas de profondeur.
    liens = [_lien("rt-dc", "rt-lil"), _lien("sw-lil", "ap-lil-01")]
    profondeurs = calculer_profondeurs("rt-dc", liens)
    assert profondeurs == {"rt-dc": 0, "rt-lil": 1}
    assert "sw-lil" not in profondeurs


def test_la_racine_sans_aucun_lien_est_seule_a_la_profondeur_zero() -> None:
    assert calculer_profondeurs("rt-dc", [_lien("a", "b")]) == {"rt-dc": 0}


def test_sans_aucun_lien_seule_la_racine_est_presente() -> None:
    assert calculer_profondeurs("rt-dc", []) == {"rt-dc": 0}

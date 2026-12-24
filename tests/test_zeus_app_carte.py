"""Tests de la construction de la carte (B12, étape 4), sur le labo à quatre équipements."""

from datetime import datetime
from ipaddress import IPv4Address
from typing import Literal

from briques.b12_carte import SITE_INCONNU
from zeus_app.carte import PositionsMemorisees, construire_carte
from zeus_core.modeles import (
    Carte,
    Emplacement,
    Equipement,
    EtatReseau,
    Incident,
    Lien,
    Position,
    SiteSurCarte,
)

HEURE = datetime(2026, 12, 24, 12, 0, 0)
IP = IPv4Address("10.0.0.1")


def _equipement(nom: str, site: str | None) -> Equipement:
    emplacement = Emplacement(site=site) if site is not None else None
    return Equipement(id=nom, ip=IP, emplacement=emplacement)


def _lien(a: str, b: str) -> Lien:
    return Lien(equipement_a=a, interface_a="eth1", equipement_b=b, interface_b="eth1")


def _photo_labo(*en_plus: Equipement, liens_en_plus: list[Lien] | None = None) -> EtatReseau:
    # rt-dc est seul à DC ; les trois autres sont à LIL, en chaîne derrière rt-dc.
    return EtatReseau(
        horodatage=HEURE,
        equipements=[
            _equipement("rt-dc", "DC"),
            _equipement("rt-lil", "LIL"),
            _equipement("sw-lil", "LIL"),
            _equipement("ap-lil-01", "LIL"),
            *en_plus,
        ],
        liens=[
            _lien("rt-dc", "rt-lil"),
            _lien("rt-lil", "sw-lil"),
            _lien("sw-lil", "ap-lil-01"),
            *(liens_en_plus or []),
        ],
    )


def _incident(
    identifiant: str,
    gravite: Literal["down", "lent"],
    touches: list[str],
    clos: bool = False,
) -> Incident:
    return Incident(
        id=identifiant,
        equipement_id=touches[0],
        gravite=gravite,
        ouvert_le=HEURE,
        clos_le=HEURE if clos else None,
        equipements_touches=touches,
    )


def _site(carte: Carte, nom: str) -> SiteSurCarte:
    return next(site for site in carte.sites if site.nom == nom)


def _etats(carte: Carte) -> dict[str, str]:
    return {e.id: e.etat for site in carte.sites for e in site.equipements}


def _positions(carte: Carte) -> dict[str, Position]:
    return {e.id: e.position for site in carte.sites for e in site.equipements}


def test_le_site_de_la_racine_est_au_centre_et_tout_va_bien() -> None:
    carte = construire_carte(_photo_labo(), "rt-dc", [], PositionsMemorisees())
    assert _site(carte, "DC").position == Position(colonne=0, ligne=0)
    assert set(_etats(carte).values()) == {"ok"}
    assert carte.horodatage == HEURE
    assert len(carte.liens) == 3


def test_les_equipements_sont_sur_la_ligne_de_leur_profondeur() -> None:
    carte = construire_carte(_photo_labo(), "rt-dc", [], PositionsMemorisees())
    lignes = {nom: position.ligne for nom, position in _positions(carte).items()}
    assert lignes == {"rt-dc": 0, "rt-lil": 1, "sw-lil": 2, "ap-lil-01": 3}


def test_un_incident_down_ouvert_met_l_equipement_en_down() -> None:
    incidents = [_incident("i1", "down", ["sw-lil"])]
    carte = construire_carte(_photo_labo(), "rt-dc", incidents, PositionsMemorisees())
    assert _etats(carte)["sw-lil"] == "down"
    assert _etats(carte)["rt-lil"] == "ok"


def test_une_lenteur_ouverte_met_l_equipement_en_lent() -> None:
    incidents = [_incident("i1", "lent", ["ap-lil-01"])]
    carte = construire_carte(_photo_labo(), "rt-dc", incidents, PositionsMemorisees())
    assert _etats(carte)["ap-lil-01"] == "lent"


def test_down_l_emporte_sur_lent() -> None:
    incidents = [_incident("i1", "lent", ["sw-lil"]), _incident("i2", "down", ["sw-lil"])]
    carte = construire_carte(_photo_labo(), "rt-dc", incidents, PositionsMemorisees())
    assert _etats(carte)["sw-lil"] == "down"


def test_un_incident_ferme_est_ignore() -> None:
    incidents = [_incident("i1", "down", ["sw-lil"], clos=True)]
    carte = construire_carte(_photo_labo(), "rt-dc", incidents, PositionsMemorisees())
    assert _etats(carte)["sw-lil"] == "ok"


def test_meme_appel_deux_fois_donne_la_meme_carte() -> None:
    positions = PositionsMemorisees()
    premiere = construire_carte(_photo_labo(), "rt-dc", [], positions)
    seconde = construire_carte(_photo_labo(), "rt-dc", [], positions)
    assert premiere == seconde


def test_un_equipement_ajoute_ne_deplace_personne() -> None:
    positions = PositionsMemorisees()
    avant = construire_carte(_photo_labo(), "rt-dc", [], positions)
    # ap-lil-02 arrive derrière sw-lil : même ligne que ap-lil-01, mais une autre colonne.
    photo = _photo_labo(
        _equipement("ap-lil-02", "LIL"), liens_en_plus=[_lien("sw-lil", "ap-lil-02")]
    )
    apres = construire_carte(photo, "rt-dc", [], positions)
    for nom, position in _positions(avant).items():
        assert _positions(apres)[nom] == position
    assert _positions(apres)["ap-lil-02"] != _positions(apres)["ap-lil-01"]
    assert _site(apres, "LIL").position == _site(avant, "LIL").position


def test_un_equipement_sans_emplacement_va_dans_le_site_inconnu() -> None:
    carte = construire_carte(
        _photo_labo(_equipement("cam-x", None)), "rt-dc", [], PositionsMemorisees()
    )
    inconnu = _site(carte, SITE_INCONNU)
    assert [e.id for e in inconnu.equipements] == ["cam-x"]

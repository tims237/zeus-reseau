"""Tests du regroupement des équipements par site."""

from ipaddress import IPv4Address

from briques.b12_carte import SITE_INCONNU, regrouper_par_site
from zeus_core.modeles import Emplacement, Equipement


def test_regroupe_par_site_en_conservant_ordre() -> None:
    # Les sites et les équipements gardent leur ordre d'arrivée.
    ip = IPv4Address("10.0.0.1")
    rt_dc = Equipement(id="rt-dc", ip=ip, emplacement=Emplacement(site="DC"))
    rt_lil = Equipement(id="rt-lil", ip=ip, emplacement=Emplacement(site="LIL"))
    sw_lil = Equipement(id="sw-lil", ip=ip, emplacement=Emplacement(site="LIL"))

    groupes = regrouper_par_site([rt_dc, rt_lil, sw_lil])

    assert list(groupes) == ["DC", "LIL"]
    assert [equipement.id for equipement in groupes["LIL"]] == ["rt-lil", "sw-lil"]


def test_equipement_sans_emplacement_va_dans_site_inconnu() -> None:
    # L'absence d'emplacement est regroupée sous la clé dédiée.
    equipement = Equipement(id="rt-dc", ip=IPv4Address("10.0.0.1"), emplacement=None)
    assert regrouper_par_site([equipement]) == {SITE_INCONNU: [equipement]}


def test_liste_vide_donne_un_dictionnaire_vide() -> None:
    assert regrouper_par_site([]) == {}

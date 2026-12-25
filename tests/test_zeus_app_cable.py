"""Câble coupé : LLDP perd un voisin connu -> UN incident, deux symptômes, lien rouge conservé."""

from datetime import datetime

from zeus_app.api import Memoire
from zeus_core.modeles import Equipement, EtatReseau, Lien, Releve

T = datetime(2026, 12, 25, 10, 0, 0)
E11 = "ethernet-1/1"
DC_LIL = Lien(equipement_a="rt-dc", interface_a=E11, equipement_b="rt-lil", interface_b=E11)
LIL_SW = Lien(
    equipement_a="rt-lil", interface_a="ethernet-1/2", equipement_b="sw-lil", interface_b=E11
)


def photo(minute: int, liens: list[Lien], ports_up: bool = True, muet: str | None = None):  # type: ignore[no-untyped-def]
    """rt-dc ── rt-lil ── sw-lil ; `liens` = ce que LLDP voit ; `muet` ne répond pas du tout."""
    h = T.replace(minute=minute)
    noms = ["rt-dc", "rt-lil", "sw-lil"]
    releves = []
    for nom in noms:
        ports = {E11: ports_up} if nom != "rt-lil" else {E11: ports_up, "ethernet-1/2": True}
        if nom == "sw-lil":
            ports = {E11: True, "ethernet-1/2": True}
        releves.append(
            Releve(equipement_id=nom, horodatage=h, repond=nom != muet, interfaces=ports)
        )
    equipements = [Equipement(id=n, ip=f"10.0.0.{i}") for i, n in enumerate(noms, start=1)]
    return EtatReseau(horodatage=h, equipements=equipements, liens=liens, releves=releves)


def memoire_avec_reseau_sain() -> Memoire:
    m = Memoire("rt-dc")
    m.recevoir(photo(0, [DC_LIL, LIL_SW]))
    assert m.incidents == {}
    return m


def test_un_cable_perdu_par_lldp_ouvre_un_seul_incident_cable_avec_ses_deux_symptomes() -> None:
    m = memoire_avec_reseau_sain()
    m.recevoir(photo(1, [LIL_SW], ports_up=False))  # le câble rt-dc↔rt-lil est coupé
    assert list(m.incidents) == ["cable:rt-dc/ethernet-1/1~rt-lil/ethernet-1/1"]  # pas 3
    incident = m.incidents["cable:rt-dc/ethernet-1/1~rt-lil/ethernet-1/1"]
    assert incident.titre == "Câble coupé : rt-dc ethernet-1/1 ↔ rt-lil ethernet-1/1"
    assert incident.equipements_touches == ["rt-dc", "rt-lil"]  # localisé aux deux équipements
    assert sorted(incident.symptomes) == [
        "Port ethernet-1/1 de rt-dc tombé",
        "Port ethernet-1/1 de rt-lil tombé",
    ]


def test_le_lien_coupe_reste_dans_la_photo_marque_coupe() -> None:
    m = memoire_avec_reseau_sain()
    m.recevoir(photo(1, [LIL_SW], ports_up=False))
    assert m.derniere is not None
    etats = {(lien.equipement_a, lien.equipement_b): lien.etat for lien in m.derniere.liens}
    assert etats == {("rt-dc", "rt-lil"): "coupe", ("rt-lil", "sw-lil"): "ok"}
    assert m.brute is not None and len(m.brute.liens) == 1  # la photo brute reste fidèle à LLDP


def test_la_coupure_dure_sans_doublon_puis_se_cloture_au_retour_du_voisin() -> None:
    m = memoire_avec_reseau_sain()
    m.recevoir(photo(1, [LIL_SW], ports_up=False))
    ouvert_le = next(iter(m.incidents.values())).ouvert_le
    m.recevoir(photo(2, [LIL_SW], ports_up=False))  # rien ne change : toujours UN incident
    assert len(m.incidents) == 1
    assert next(iter(m.incidents.values())).ouvert_le == ouvert_le
    m.recevoir(photo(3, [DC_LIL, LIL_SW], ports_up=True))  # le voisin LLDP est revenu
    assert m.incidents == {}
    assert [i.id for i in m.historique] == ["cable:rt-dc/ethernet-1/1~rt-lil/ethernet-1/1"]
    assert m.derniere is not None
    assert all(lien.etat == "ok" for lien in m.derniere.liens)


def test_le_cable_ne_se_cloture_pas_tant_que_lldp_ne_le_revoit_pas() -> None:
    m = memoire_avec_reseau_sain()
    m.recevoir(photo(1, [LIL_SW], ports_up=False))
    m.recevoir(photo(2, [LIL_SW], ports_up=True))  # ports remontés, mais LLDP ne voit pas encore
    assert list(m.incidents) == ["cable:rt-dc/ethernet-1/1~rt-lil/ethernet-1/1"]


def test_un_port_deja_en_incident_est_absorbe_par_le_cable_qui_se_coupe_ensuite() -> None:
    m = memoire_avec_reseau_sain()
    # D'abord seul le port de rt-lil tombe, LLDP voit encore le câble : incident de port.
    h = T.replace(minute=1)
    seul = photo(1, [DC_LIL, LIL_SW])
    seul.releves[1] = Releve(
        equipement_id="rt-lil",
        horodatage=h,
        repond=True,
        interfaces={E11: False, "ethernet-1/2": True},
    )
    m.recevoir(seul)
    assert list(m.incidents) == ["port:rt-lil/ethernet-1/1"]
    m.recevoir(photo(2, [LIL_SW], ports_up=False))  # puis LLDP perd le câble
    assert list(m.incidents) == ["cable:rt-dc/ethernet-1/1~rt-lil/ethernet-1/1"]
    assert "Port ethernet-1/1 de rt-lil tombé" in m.incidents[next(iter(m.incidents))].symptomes


def test_un_equipement_muet_n_ouvre_pas_d_incident_cable() -> None:
    m = memoire_avec_reseau_sain()
    # rt-lil ne répond plus : ses câbles disparaissent de LLDP, mais c'est SA panne.
    m.recevoir(photo(1, [], muet="rt-lil"))
    assert list(m.incidents) == ["equipement:rt-lil"]


def test_un_reseau_jamais_vu_n_a_aucun_cable_coupe() -> None:
    # Première photo sans câble : on ne peut pas dire « coupé » d'un câble jamais vu.
    m = Memoire("rt-dc")
    m.recevoir(photo(0, []))
    assert m.derniere is not None and m.derniere.liens == []
    assert m.incidents == {}


def test_un_voisin_lldp_dont_le_port_n_existe_pas_n_est_pas_retenu() -> None:
    m = Memoire("rt-dc")
    faux = Lien(equipement_a="rt-dc", interface_a="inventé", equipement_b="rt-lil", interface_b=E11)
    m.recevoir(photo(0, [faux]))
    assert m.liens_connus == {}  # port inconnu de rt-dc : on n'en fait pas un câble « connu »
    m.recevoir(photo(1, []))
    assert m.incidents == {}  # et donc jamais un faux câble coupé


def test_un_nouveau_voisin_sur_un_port_remplace_l_ancien_cable() -> None:
    m = memoire_avec_reseau_sain()
    autre = Lien(
        equipement_a="rt-dc", interface_a=E11, equipement_b="sw-lil", interface_b="ethernet-1/2"
    )  # rt-dc e1-1 a changé de voisin : on a rebranché
    m.recevoir(photo(1, [autre, LIL_SW]))
    assert m.incidents == {}
    assert (
        len(m.liens_connus) == 2
    )  # rt-dc↔sw-lil et rt-lil↔sw-lil ; l'ancien rt-dc↔rt-lil a disparu


def test_un_cable_d_un_equipement_a_lui_meme_n_est_pas_retenu() -> None:
    m = Memoire("rt-dc")
    boucle = Lien(equipement_a="rt-dc", interface_a=E11, equipement_b="rt-dc", interface_b=E11)
    m.recevoir(photo(0, [boucle]))
    assert m.liens_connus == {}


def test_un_voisin_revendique_ne_chasse_pas_un_cable_que_la_photo_voit_encore() -> None:
    m = memoire_avec_reseau_sain()
    # Un voisin « rt-dc ↔ sw-lil » revendique le port e1-1 de rt-lil, déjà pris par le vrai câble
    # que la photo voit toujours : le vrai câble n'est pas oublié.
    usurpe = Lien(
        equipement_a="rt-dc", interface_a="ethernet-1/2", equipement_b="rt-lil", interface_b=E11
    )
    m.recevoir(photo(1, [DC_LIL, LIL_SW, usurpe]))
    assert any(c == frozenset({("rt-dc", E11), ("rt-lil", E11)}) for c in m.liens_connus)


def test_une_correction_d_emplacement_ne_fait_pas_oublier_le_cable_coupe() -> None:
    from zeus_app.api import reappliquer_corrections

    m = memoire_avec_reseau_sain()
    m.recevoir(photo(1, [LIL_SW], ports_up=False))
    reappliquer_corrections(m)  # ce que font les routes de correction
    assert m.derniere is not None
    assert {lien.etat for lien in m.derniere.liens} == {"ok", "coupe"}

"""Tests de « Analyser le réseau » : la carte n'existe qu'après une vraie analyse."""

import threading
import time

from fastapi.testclient import TestClient

from tests.test_zeus_app_collecte import PHOTO_DE, PLAGE, FausseSondeLabo
from zeus_app.api import creer_api
from zeus_app.collecte import Progression, collecter
from zeus_core.modeles import EtatReseau

ACTION = {"X-Zeus-Action": "1"}  # en-tête exigé par les routes POST


def api_du_labo(sonde: FausseSondeLabo | None = None):  # type: ignore[no-untyped-def]
    """Une API en mode « analyse manuelle » branchée sur la fausse sonde du labo."""
    sonde = sonde or FausseSondeLabo()

    def photo_suivie(progression: Progression) -> EtatReseau:
        return collecter(PLAGE, sonde, PHOTO_DE, progression)

    return creer_api(
        lambda: collecter(PLAGE, sonde, PHOTO_DE),
        racine="rt-dc",
        analyse_manuelle=True,
        prendre_photo_suivie=photo_suivie,
    )


def attendre_la_fin(client: TestClient) -> dict:  # type: ignore[type-arg]
    for _ in range(100):
        etat = client.get("/analyse/etat").json()
        if not etat["en_cours"]:
            return etat  # type: ignore[no-any-return]
        time.sleep(0.05)
    raise AssertionError("l'analyse ne se termine pas")


def test_avant_l_analyse_la_carte_est_vide_et_repond_503() -> None:
    with TestClient(api_du_labo()) as client:
        assert client.get("/mode").json()["analyse_manuelle"] is True
        assert client.get("/carte").status_code == 503
        assert client.get("/etat").status_code == 503
        etat = client.get("/analyse/etat").json()
    assert etat["en_cours"] is False
    assert etat["terminee"] is False
    assert [p["etat"] for p in etat["phases"]] == ["attente"] * 5


def test_l_analyse_alimente_la_carte_avec_les_phases_reelles() -> None:
    with TestClient(api_du_labo()) as client:
        assert client.post("/analyse", headers=ACTION).status_code == 202
        etat = attendre_la_fin(client)
        carte = client.get("/carte")
    assert etat["terminee"] is True
    assert etat["erreur"] is None
    assert [p["etat"] for p in etat["phases"]] == ["fait"] * 5
    details = {p["id"]: p["detail"] for p in etat["phases"]}
    assert details["decouverte"] == "6 équipement(s) trouvé(s)"  # ce que la fausse sonde expose
    assert details["liens"] == "3 câble(s) trouvé(s)"
    assert carte.status_code == 200


def test_la_carte_ne_contient_que_ce_que_l_analyse_a_trouve() -> None:
    attendus = {"rt-lil", "sw-lil", "ap-lil-01", "rt-dc", "172.20.20.6", "sw-tombe"}
    with TestClient(api_du_labo()) as client:
        client.post("/analyse", headers=ACTION)
        attendre_la_fin(client)
        carte = client.get("/carte").json()
    trouves = {e["id"] for s in carte["sites"] for e in s["equipements"]}
    assert trouves == attendus  # rien d'ajouté, rien de préchargé
    assert len(carte["liens"]) == 3


def test_un_deuxieme_lancement_pendant_l_analyse_est_refuse() -> None:
    sonde = FausseSondeLabo()
    attente = threading.Event()
    lire = sonde.etat_interfaces

    def lente(equipement: str) -> dict[str, bool] | None:
        attente.wait(5)  # l'analyse reste « en cours » jusqu'à ce qu'on la libère
        return lire(equipement)

    sonde.etat_interfaces = lente  # type: ignore[method-assign]
    with TestClient(api_du_labo(sonde)) as client:
        assert client.post("/analyse", headers=ACTION).status_code == 202
        assert client.post("/analyse", headers=ACTION).status_code == 409
        assert client.get("/analyse/etat").json()["en_cours"] is True
        attente.set()
        assert attendre_la_fin(client)["terminee"] is True


def test_un_reseau_muet_donne_une_erreur_claire_et_pas_de_carte() -> None:
    with TestClient(api_du_labo(FausseSondeLabo(tout_eteint=True))) as client:
        client.post("/analyse", headers=ACTION)
        etat = attendre_la_fin(client)
        carte = client.get("/carte")
    assert etat["terminee"] is False
    assert "Aucun équipement" in etat["erreur"]
    assert carte.status_code == 503  # on ne dessine rien


def test_une_sonde_qui_plante_donne_un_message_sans_trace() -> None:
    sonde = FausseSondeLabo()

    def plante(_: str) -> list[dict[str, str]]:
        raise RuntimeError("SNMP: secret interne")

    sonde.voisins_lldp = plante  # type: ignore[method-assign]
    with TestClient(api_du_labo(sonde)) as client:
        client.post("/analyse", headers=ACTION)
        etat = attendre_la_fin(client)
    assert etat["erreur"].startswith("L'analyse a échoué")
    assert "secret" not in etat["erreur"]
    assert "Traceback" not in etat["erreur"]
    # on peut relancer : l'erreur n'est pas définitive
    with TestClient(api_du_labo()) as client:
        assert client.post("/analyse", headers=ACTION).status_code == 202


def test_sans_analyse_manuelle_la_photo_se_prend_au_demarrage() -> None:
    sonde = FausseSondeLabo()
    with TestClient(creer_api(lambda: collecter(PLAGE, sonde, PHOTO_DE))) as client:
        assert client.get("/carte").status_code == 200


def test_une_intervention_se_cree_une_seule_fois_par_incident() -> None:
    from zeus_app import demo

    with TestClient(demo.app) as client:
        client.post("/analyse", headers=ACTION)
        attendre_la_fin(client)
        incident = "port:rt-lil/e1-2"  # l'identifiant contient un « / »
        # la page encode l'identifiant (le « / » devient %2F) : la route doit le retrouver
        premiere = client.post("/incidents/port%3Art-lil%2Fe1-2/intervention", headers=ACTION)
        deuxieme = client.post(f"/incidents/{incident}/intervention", headers=ACTION)
        liste = client.get("/interventions").json()
    assert premiere.status_code == 201
    assert deuxieme.status_code == 200  # pas de doublon
    assert deuxieme.json() == premiere.json()
    assert len(liste) == 1
    demande = premiere.json()
    assert demande["statut"] == "demandee"
    assert demande["equipement_id"] == "rt-lil"
    assert (demande["site"], demande["etage"], demande["baie"], demande["position_u"]) == (
        "LIL",
        1,
        "B01",
        20,
    )
    assert demande["interface"] == "e1-2"
    assert demande["motif"] == "Port e1-2 de rt-lil tombé"


def test_une_intervention_sur_un_incident_inconnu_donne_404() -> None:
    with TestClient(api_du_labo()) as client:
        client.post("/analyse", headers=ACTION)
        attendre_la_fin(client)
        assert client.post("/incidents/nexiste:pas/intervention", headers=ACTION).status_code == 404


def test_l_intervention_devient_close_quand_l_incident_est_resolu() -> None:
    from datetime import datetime

    from zeus_app.api import Memoire
    from zeus_core.modeles import Equipement, Incident, Intervention, Releve

    memoire = Memoire("rt-dc")
    t = datetime(2026, 12, 24, 10, 0)
    memoire.incidents["equipement:x"] = Incident(
        id="equipement:x",
        equipement_id="x",
        gravite="down",
        ouvert_le=t,
        categorie="equipement",
        titre="x ne répond plus",
        equipements_touches=["x"],
    )
    memoire.interventions["equipement:x"] = Intervention(
        incident_id="equipement:x", equipement_id="x", motif="x ne répond plus", demandee_le=t
    )
    memoire.derniere = EtatReseau(horodatage=t, equipements=[Equipement(id="x", ip="10.0.0.9")])
    revenu = EtatReseau(
        horodatage=t.replace(minute=1),
        equipements=[Equipement(id="x", ip="10.0.0.9")],
        releves=[Releve(equipement_id="x", horodatage=t.replace(minute=1), repond=True)],
    )
    memoire.recevoir(revenu)
    assert memoire.incidents == {}
    assert memoire.interventions["equipement:x"].statut == "close"


def test_les_routes_post_refusent_une_requete_sans_l_en_tete_de_la_page() -> None:
    # Une page d'un autre site ne peut pas ajouter cet en-tête : ses requêtes sont refusées.
    with TestClient(api_du_labo()) as client:
        assert client.post("/analyse").status_code == 403
        assert client.get("/analyse/etat").json()["terminee"] is False  # rien n'a démarré
        assert client.post("/incidents/x/intervention").status_code == 403


# --- analyse partielle : jamais « terminée » tout court quand le résultat n'est pas sûr ------


def sonde_sans_parasites() -> FausseSondeLabo:
    """Le labo seul : ni imprimante ni équipement qui tombe, donc une analyse sans doute."""
    sonde = FausseSondeLabo()
    del sonde.sysinfo["172.20.20.6"], sonde.sysinfo["172.20.20.7"]
    return sonde


def test_une_analyse_sure_n_est_pas_partielle() -> None:
    with TestClient(api_du_labo(sonde_sans_parasites())) as client:
        client.post("/analyse", headers=ACTION)
        etat = attendre_la_fin(client)
    assert etat["terminee"] is True
    assert etat["partielle"] is False
    assert etat["muets"] == []
    assert etat["problemes"] == []


def test_des_equipements_muets_rendent_l_analyse_partielle_avec_la_liste() -> None:
    with TestClient(api_du_labo()) as client:  # avec l'imprimante et sw-tombe, muets au relevé
        client.post("/analyse", headers=ACTION)
        etat = attendre_la_fin(client)
    assert etat["terminee"] is True  # elle a abouti…
    assert etat["partielle"] is True  # … mais on le dit
    assert sorted(etat["muets"]) == ["172.20.20.6", "sw-tombe"]
    assert any("sw-tombe" in p and "ne répond plus" in p for p in etat["problemes"])


def test_un_equipement_disparu_depuis_la_photo_precedente_est_signale() -> None:
    sonde = sonde_sans_parasites()
    with TestClient(api_du_labo(sonde)) as client:
        client.post("/analyse", headers=ACTION)
        assert attendre_la_fin(client)["partielle"] is False
        del sonde.sysinfo["172.20.20.4"]  # ap-lil-01 ne répond plus à la découverte
        client.post("/analyse", headers=ACTION)
        etat = attendre_la_fin(client)
    assert etat["partielle"] is True
    assert "ap-lil-01" in etat["muets"]


def test_un_cable_qui_disparait_alors_que_les_ports_sont_actifs_est_suspect() -> None:
    sonde = sonde_sans_parasites()
    with TestClient(api_du_labo(sonde)) as client:
        client.post("/analyse", headers=ACTION)
        attendre_la_fin(client)
        sonde.voisins["rt-dc"] = []  # LLDP se tait des deux côtés, ports toujours « up »
        sonde.voisins["rt-lil"] = [sonde.voisins["rt-lil"][1]]
        client.post("/analyse", headers=ACTION)
        etat = attendre_la_fin(client)
    assert etat["partielle"] is True
    assert any("rt-dc" in p and "LLDP" in p for p in etat["problemes"])


def test_aucun_cable_du_tout_est_signale() -> None:
    sonde = sonde_sans_parasites()
    sonde.voisins = {}
    with TestClient(api_du_labo(sonde)) as client:
        client.post("/analyse", headers=ACTION)
        etat = attendre_la_fin(client)
    assert etat["partielle"] is True
    assert any("Aucun câble LLDP" in p for p in etat["problemes"])


def test_l_etat_partiel_est_remis_a_zero_au_lancement_suivant() -> None:
    sonde = sonde_sans_parasites()
    sonde.voisins = {}
    with TestClient(api_du_labo(sonde)) as client:
        client.post("/analyse", headers=ACTION)
        assert attendre_la_fin(client)["partielle"] is True
        sonde.voisins = FausseSondeLabo().voisins  # le réseau est de nouveau complet
        client.post("/analyse", headers=ACTION)
        etat = attendre_la_fin(client)
    assert etat["partielle"] is False and etat["problemes"] == []


def test_un_cable_deja_signale_coupe_ne_rend_pas_l_analyse_partielle() -> None:
    sonde = sonde_sans_parasites()
    with TestClient(api_du_labo(sonde)) as client:
        client.post("/analyse", headers=ACTION)
        attendre_la_fin(client)
        # LLDP perd le câble rt-dc e1-1 ↔ rt-lil e1-1 (rt-dc n'a plus aucun voisin).
        sonde.voisins["rt-dc"] = []
        sonde.voisins["rt-lil"] = [sonde.voisins["rt-lil"][1]]
        client.post("/analyse", headers=ACTION)
        etat = attendre_la_fin(client)
    assert not any("aucun voisin" in p for p in etat["problemes"])

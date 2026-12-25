"""Tests des corrections manuelles d'emplacement (priorité, retour à l'auto, fichier, carte)."""

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from tests.test_zeus_app_analyse import ACTION, attendre_la_fin
from zeus_app import demo
from zeus_app.api import Memoire, creer_api
from zeus_app.corrections import CorrectionEmplacement, Corrections
from zeus_core.modeles import Emplacement


def api_de_demo(corrections: Corrections | None = None) -> TestClient:
    """Une API de démo toute neuve (mémoire à part : les essais ne se mélangent pas)."""
    app = creer_api(
        demo._photo,
        racine=demo.RACINE,
        intervalle_s=60,
        demo=True,
        analyse_manuelle=True,
        memoire=Memoire(demo.RACINE, corrections),
        prendre_photo_suivie=demo._photo_suivie,
    )
    return TestClient(app)


def analyser(client: TestClient) -> None:
    client.post("/analyse", headers=ACTION)
    attendre_la_fin(client)


def sites_et_cases(carte: dict) -> dict[str, tuple]:  # type: ignore[type-arg]
    return {
        e["id"]: (s["nom"], e["position"]["colonne"], e["position"]["ligne"])
        for s in carte["sites"]
        for e in s["equipements"]
    }


# ---------- Validation ----------


@pytest.mark.parametrize(
    "mauvais",
    [
        {"site": ""},
        {"site": "   "},
        {"site": "A" * 41},
        {"site": "LIL", "etage": -1},
        {"site": "LIL", "etage": 201},
        {"site": "LIL", "position_u": 0},
        {"site": "LIL", "position_u": 61},
        {"site": "LI\x00L"},
        {"site": "LIL", "salle": "salle\nA"},
        {"site": "LIL", "baie": "B\x1b01"},
        {"site": "LIL", "inconnu": 1},
    ],
)
def test_la_validation_refuse_les_valeurs_hors_limites(mauvais: dict) -> None:  # type: ignore[type-arg]
    with pytest.raises(ValidationError):
        CorrectionEmplacement.model_validate(mauvais)


def test_la_validation_nettoie_les_espaces_et_les_vides() -> None:
    c = CorrectionEmplacement.model_validate({"site": "  LIL ", "salle": "  ", "etage": 0})
    assert c.site == "LIL"
    assert c.salle is None
    assert c.emplacement() == Emplacement(site="LIL", etage=0)


# ---------- API ----------


def test_une_correction_prend_le_pas_sur_l_automatique() -> None:
    with api_de_demo() as client:
        analyser(client)
        avant = client.get("/equipements/rt-lil/emplacement").json()
        assert avant["corrige"] is False
        assert set(avant["origine"].values()) == {"automatique"}
        r = client.put(
            "/equipements/rt-lil/emplacement",
            json={"site": "LIL", "batiment": "B", "etage": 2, "salle": "Autre", "baie": "B07"},
            headers=ACTION,
        )
        assert r.status_code == 200
        apres = r.json()
        fiche = client.get("/equipements/rt-lil").json()
    assert apres["corrige"] is True
    assert set(apres["origine"].values()) == {"corrigé à la main"}
    assert apres["emplacement"]["baie"] == "B07"
    assert apres["automatique"]["baie"] == "B01"  # la valeur lue reste connue
    assert fiche["emplacement"]["etage"] == 2  # la fiche et « Localiser » voient la correction


def test_revenir_a_l_automatique() -> None:
    with api_de_demo() as client:
        analyser(client)
        client.put(
            "/equipements/rt-lil/emplacement", json={"site": "LIL", "etage": 9}, headers=ACTION
        )
        r = client.delete("/equipements/rt-lil/emplacement", headers=ACTION)
        fiche = client.get("/equipements/rt-lil").json()
    assert r.json()["corrige"] is False
    assert fiche["emplacement"]["etage"] == 1  # la valeur de la lecture automatique


def test_les_ecritures_exigent_l_en_tete_de_la_page() -> None:
    with api_de_demo() as client:
        analyser(client)
        assert (
            client.put("/equipements/rt-lil/emplacement", json={"site": "LIL"}).status_code == 403
        )
        assert client.delete("/equipements/rt-lil/emplacement").status_code == 403


def test_equipement_inconnu_donne_404() -> None:
    with api_de_demo() as client:
        analyser(client)
        assert client.get("/equipements/nexiste-pas/emplacement").status_code == 404
        r = client.put("/equipements/nexiste-pas/emplacement", json={"site": "LIL"}, headers=ACTION)
        assert r.status_code == 404
        assert (
            client.delete("/equipements/nexiste-pas/emplacement", headers=ACTION).status_code == 404
        )


def test_un_site_inconnu_est_refuse_sauf_creation_confirmee() -> None:
    with api_de_demo() as client:
        analyser(client)
        refus = client.put("/equipements/rt-lil/emplacement", json={"site": "NICE"}, headers=ACTION)
        assert refus.status_code == 409
        assert client.get("/equipements/rt-lil/emplacement").json()["corrige"] is False
        ok = client.put(
            "/equipements/rt-lil/emplacement",
            json={"site": "NICE", "creer_site": True},
            headers=ACTION,
        )
        carte = client.get("/carte").json()
    assert ok.status_code == 200
    assert "NICE" in {s["nom"] for s in carte["sites"]}


def test_une_valeur_invalide_donne_422_et_ne_change_rien() -> None:
    with api_de_demo() as client:
        analyser(client)
        r = client.put(
            "/equipements/rt-lil/emplacement", json={"site": "LIL", "etage": 999}, headers=ACTION
        )
        corrige = client.get("/equipements/rt-lil/emplacement").json()["corrige"]
    assert r.status_code == 422
    assert corrige is False


# ---------- Carte : positions stables, survie à la réanalyse ----------


def test_un_equipement_deplace_ne_fait_pas_bouger_les_autres() -> None:
    with api_de_demo() as client:
        analyser(client)
        avant = sites_et_cases(client.get("/carte").json())
        client.put("/equipements/ap-lil-01/emplacement", json={"site": "PAR"}, headers=ACTION)
        apres = sites_et_cases(client.get("/carte").json())
    assert apres["ap-lil-01"][0] == "PAR"  # il a changé de site
    autres = {k: v for k, v in avant.items() if k != "ap-lil-01"}
    assert {k: apres[k] for k in autres} == autres  # personne d'autre n'a bougé
    cases_par = [v[1:] for v in apres.values() if v[0] == "PAR"]
    assert len(cases_par) == len(set(cases_par))  # pas deux équipements sur la même case


def test_la_correction_survit_a_une_reanalyse() -> None:
    with api_de_demo() as client:
        analyser(client)
        client.put("/equipements/ap-lil-01/emplacement", json={"site": "PAR"}, headers=ACTION)
        analyser(client)  # « Réanalyser » : la lecture automatique redonne LIL
        detail = client.get("/equipements/ap-lil-01/emplacement").json()
        carte = sites_et_cases(client.get("/carte").json())
    assert detail["corrige"] is True
    assert detail["emplacement"]["site"] == "PAR"
    assert detail["automatique"]["site"] == "LIL"
    assert carte["ap-lil-01"][0] == "PAR"


# ---------- Fichier JSON ----------


def test_les_corrections_sont_ecrites_puis_relues(tmp_path: Path) -> None:
    chemin = tmp_path / "sous" / "corrections.json"
    c = Corrections(chemin)
    c.corriger("rt-lil", Emplacement(site="LIL", etage=3, baie="B09"))
    contenu = json.loads(chemin.read_text(encoding="utf-8"))
    assert contenu["corrections"]["rt-lil"]["baie"] == "B09"
    assert list(chemin.parent.glob("*.tmp")) == []  # aucun fichier temporaire oublié
    relu = Corrections(chemin)
    assert relu.valeurs == {"rt-lil": Emplacement(site="LIL", etage=3, baie="B09")}
    relu.retirer("rt-lil")
    assert Corrections(chemin).valeurs == {}


def test_une_ecriture_ratee_laisse_l_ancien_fichier_intact(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    chemin = tmp_path / "corrections.json"
    c = Corrections(chemin)
    c.corriger("a", Emplacement(site="LIL"))
    avant = chemin.read_text(encoding="utf-8")

    def echec(*_: object) -> None:
        raise OSError("disque plein")

    monkeypatch.setattr("zeus_app.corrections.os.replace", echec)
    with pytest.raises(OSError):
        c.corriger("b", Emplacement(site="PAR"))
    assert chemin.read_text(encoding="utf-8") == avant  # le fichier n'est jamais à moitié écrit
    assert list(tmp_path.glob("*.tmp")) == []
    assert "b" not in c.valeurs  # et on n'affiche pas une correction perdue


def test_un_fichier_illisible_est_mis_de_cote(tmp_path: Path) -> None:
    chemin = tmp_path / "corrections.json"
    chemin.write_text("{ pas du json", encoding="utf-8")
    c = Corrections(chemin)
    assert c.valeurs == {}
    assert (tmp_path / "corrections.json.corrompu").exists()  # rien n'est perdu


def test_sans_fichier_la_page_le_sait() -> None:
    with api_de_demo() as client:
        analyser(client)
        assert client.get("/equipements/rt-lil/emplacement").json()["persistant"] is False


def test_avec_un_fichier_la_correction_revient_apres_un_redemarrage(tmp_path: Path) -> None:
    chemin = tmp_path / "c.json"
    with api_de_demo(Corrections(chemin)) as client:
        analyser(client)
        assert client.get("/equipements/rt-lil/emplacement").json()["persistant"] is True
        client.put(
            "/equipements/rt-lil/emplacement", json={"site": "LIL", "etage": 4}, headers=ACTION
        )
    with api_de_demo(Corrections(chemin)) as client:  # « redémarrage »
        analyser(client)
        etage = client.get("/equipements/rt-lil").json()["emplacement"]["etage"]
    assert etage == 4


# ---------- Démo : non-régression ----------


def test_la_demo_sans_correction_est_inchangee() -> None:
    with api_de_demo() as client:
        analyser(client)
        carte = client.get("/carte").json()
        rt_lil = client.get("/equipements/rt-lil").json()
    assert sorted(s["nom"] for s in carte["sites"]) == ["DC", "LIL", "PAR"]
    assert sum(len(s["equipements"]) for s in carte["sites"]) == 10
    assert rt_lil["emplacement"] == {
        "site": "LIL",
        "batiment": "B",
        "etage": 1,
        "salle": "Local technique",
        "baie": "B01",
        "position_u": 20,
    }

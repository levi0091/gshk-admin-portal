"""The router's one door to CR's XML: build, problems, and the consent plan."""
import asyncio
import re

import pytest

from services.officer_changes import prepare
from tests.officer_changes import cr_fixtures as fx
from tests.officer_changes.fakes import FakeSupabase

CASE = {"id": "K1", "entity_id": "E1", "form_code": "Nd2a"}


def _director_world():
    path = next(p for p in fx.files("ND2A") if "Appoint Individual Director" in p.name)
    return fx.build_world(path)


@pytest.fixture
def world(monkeypatch):
    graph, entries = _director_world()

    async def load(entity_id, entries_):
        return graph

    monkeypatch.setattr(prepare.source, "load_graph", load)
    return graph, entries


def test_build_uses_the_individual_default_capacity(world):
    graph, entries = world
    xml = asyncio.run(prepare.build_form_xml(CASE, entries))
    assert "<cr:selectCapacityDesc>Director</cr:selectCapacityDesc>" in xml
    assert '<cr:appOfNpBean id="S1">' in xml


def test_the_cases_stored_capacity_wins(world):
    graph, entries = world
    xml = asyncio.run(prepare.build_form_xml({**CASE, "signatory_capacity": "Secretary"},
                                             entries))
    assert "<cr:selectCapacityDesc>Secretary</cr:selectCapacityDesc>" in xml


def test_problems_are_returned_never_raised(world, monkeypatch):
    graph, entries = world
    graph["entity"]["br_number"] = ""
    assert any("BR number" in p for p in asyncio.run(prepare.mapping_problems(CASE, entries)))

    async def broken(entity_id, entries_):
        raise RuntimeError("database down")
    monkeypatch.setattr(prepare.source, "load_graph", broken)
    out = asyncio.run(prepare.mapping_problems(CASE, entries))
    assert out and "database down" in out[0]


def test_an_overlong_value_is_a_mapping_problem(world):
    graph, entries = world
    pid = entries[0]["person_id"]
    graph["persons"][pid]["email"] = "x" * 70 + "@example.com"
    problems = asyncio.run(prepare.mapping_problems(CASE, entries))
    assert any("indvEmailAddr" in p or "Email" in p for p in problems)


def test_consent_plan_names_who_is_missing_a_credential(monkeypatch):
    fake = FakeSupabase({"persons": [{"id": "P1", "full_name": "HO New"},
                                     {"id": "P2", "full_name": "LAM Ready"}],
                         # A Hong Kong company: e-Reg takes its consent (Brian, A10).
                         "entities": [{"id": "C9", "company_name": "Corp Director Limited",
                                       "incorporation_place": "HK"}],
                         "person_eservice_credentials": [
                             {"person_id": "P2", "eservice_user_id": "ER2",
                              "eservice_person_name": "LAM, READY",
                              "eservice_password_enc": "enc"}]})
    monkeypatch.setattr(prepare, "get_supabase", lambda: fake)
    monkeypatch.setattr(prepare.eservice, "get_supabase", lambda: fake)
    entries = [
        {"id": "N1", "kind": "appointment", "capacity": "director", "person_id": "P1"},
        {"id": "N2", "kind": "appointment", "capacity": "company_secretary", "person_id": "P1"},
        {"id": "N3", "kind": "appointment", "capacity": "director",
         "corporate_entity_id": "C9", "consent_person_id": "P2",
         "consent_signed_at": "2026-10-01T00:00:00Z"},
        {"id": "N4", "kind": "cessation", "capacity": "director", "person_id": "P2"},
    ]
    plan = asyncio.run(prepare.consent_plan(CASE, entries))
    assert [(p["entry_id"], p["bean_id"], p["ready"]) for p in plan] == [
        ("N1", "S1", False), ("N3", "S2", True)]
    assert plan[0]["reason"] == ("HO New has no e-Registry account stored on their profile "
                                 "— file this ND2A on the manual route (CR portal)")
    assert plan[1]["eservice_user_id"] == "ER2" and plan[1]["signed_at"]
    assert "enc" not in str(plan)


def test_an_nd2b_needs_no_consent():
    entries = [{"id": "N1", "kind": "change", "capacity": "director", "person_id": "P1"}]
    assert asyncio.run(prepare.consent_plan({**CASE, "form_code": "Nd2b"}, entries)) == []



# -- e-Reg and corporate directors (Jacqueline A10, Brian) --------------------------

def test_hk_company_by_place():
    assert prepare.is_hong_kong_company({"incorporation_place": "HK"})
    assert prepare.is_hong_kong_company({"incorporation_place": "Hong Kong"})


def test_hk_company_by_cr_number_when_no_place():
    assert prepare.is_hong_kong_company({"cr_number": "1234567"})


def test_overseas_or_unknown_company_is_not():
    assert not prepare.is_hong_kong_company({"incorporation_place": "VG", "cr_number": "1"})
    assert not prepare.is_hong_kong_company({})


def _corp_world(monkeypatch, corp):
    fake = FakeSupabase({"persons": [{"id": "P2", "full_name": "HO Siu Fong"}],
                         "entities": [corp],
                         "person_eservice_credentials": [
                             {"person_id": "P2", "eservice_user_id": "HSF88213",
                              "eservice_person_name": "HO, SIU FONG",
                              "eservice_password_enc": "enc"}]})
    monkeypatch.setattr(prepare, "get_supabase", lambda: fake)
    monkeypatch.setattr(prepare.eservice, "get_supabase", lambda: fake)
    return [{"id": "N1", "kind": "appointment", "capacity": "director",
             "corporate_entity_id": corp["id"], "consent_person_id": "P2"}]


def test_consent_plan_refuses_an_overseas_corporate_director(monkeypatch):
    entries = _corp_world(monkeypatch, {"id": "C1", "company_name": "Island Holdings Ltd",
                                        "incorporation_place": "VG"})
    plan = asyncio.run(prepare.consent_plan(CASE, entries))
    assert plan[0]["ready"] is False
    assert "only for a Hong Kong company" in plan[0]["reason"]
    assert "Island Holdings Ltd" in plan[0]["reason"]
    assert "Virgin Islands" in plan[0]["reason"]


def test_consent_plan_says_when_the_country_is_unknown(monkeypatch):
    entries = _corp_world(monkeypatch, {"id": "C1", "company_name": "Mystery Ltd"})
    plan = asyncio.run(prepare.consent_plan(CASE, entries))
    assert plan[0]["ready"] is False and "no country of incorporation" in plan[0]["reason"]


def test_consent_plan_accepts_a_hk_corporate_director(monkeypatch):
    entries = _corp_world(monkeypatch, {"id": "C1", "company_name": "Evergreen Limited",
                                        "incorporation_place": "HK"})
    assert asyncio.run(prepare.consent_plan(CASE, entries))[0]["ready"] is True


def test_consent_plan_carries_the_eregistry_identity_mismatch(monkeypatch):
    fake = FakeSupabase({"persons": [{"id": "P1", "full_name": "LEE Ka Ho"}],
                         "person_identity_documents": [
                             {"person_id": "P1", "id_type": "passport",
                              "id_number": "Y7654321"}],
                         "person_eservice_credentials": [
                             {"person_id": "P1", "eservice_user_id": "LKH20455",
                              "eservice_person_name": "LEE, KA HO",
                              "eservice_password_enc": "enc",
                              "registered_id_type": "passport",
                              "registered_id_number": "X1234567"}]})
    monkeypatch.setattr(prepare, "get_supabase", lambda: fake)
    monkeypatch.setattr(prepare.eservice, "get_supabase", lambda: fake)
    entries = [{"id": "N1", "kind": "appointment", "capacity": "director", "person_id": "P1"}]
    row = asyncio.run(prepare.consent_plan(CASE, entries))[0]
    assert row["ready"] is True  # a warning, not a refusal: CR decides
    assert "X123" in row["id_mismatch"] and "Y765" in row["id_mismatch"]
    assert "X1234567" not in row["id_mismatch"]


# -- CR's officer lookup is case-sensitive (PROD feedback, 2026-11-12) --------------
#
# Only the XML sent to CR (`for_esign=True`, Data Verification's validate) carries
# the capitals. The preview and the manual route's PDF print the name as entered,
# and the profile is never written (Levi, 2026-11-12).

def _world_of(monkeypatch, form: str, fixture: str):
    path = next(p for p in fx.files(form) if fixture in p.name)
    graph, entries = fx.build_world(path)

    async def load(entity_id, entries_):
        return graph

    monkeypatch.setattr(prepare.source, "load_graph", load)
    # No director has an e-Registry account in these worlds, so a secretary
    # change keeps the GSHK signer (`signer_choice`'s default).
    monkeypatch.setattr(prepare.signer_choice, "candidates", lambda case, entries: [])
    monkeypatch.setattr(prepare.signer_choice, "gshk_problem", lambda case, entries: None)
    return graph, entries


def _values(xml: str, tag: str) -> list[str]:
    return re.findall(rf"<cr:{tag}>([^<]*)</cr:{tag}>", xml)


def test_a_leaving_director_goes_to_cr_in_capitals_but_prints_as_entered(monkeypatch):
    graph, entries = _world_of(monkeypatch, "ND2A", "Cease Individual Director")
    person = graph["persons"][entries[0]["person_id"]]
    person.update(surname="Sulanguit", given_names="Hermi Nia Marie Huelgas")

    to_cr = asyncio.run(prepare.build_form_xml(CASE, entries, for_esign=True))
    assert _values(to_cr, "indvEngSname") == ["SULANGUIT"]
    assert _values(to_cr, "indvEngOname") == ["HERMI NIA MARIE HUELGAS"]

    printed = asyncio.run(prepare.build_form_xml(CASE, entries))
    assert _values(printed, "indvEngSname") == ["Sulanguit"]
    assert _values(printed, "indvEngOname") == ["Hermi Nia Marie Huelgas"]
    assert person["given_names"] == "Hermi Nia Marie Huelgas"  # the profile is untouched


def test_a_leaving_director_held_in_a_baseline_goes_to_cr_in_capitals(monkeypatch):
    graph, entries = _world_of(monkeypatch, "ND2A", "Cease Individual Director")
    graph["baselines"] = {entries[0]["person_id"]: {
        "party_type": "individual",
        "name_en": {"surname": "SULANGUIT", "given_names": "Hermi Nia Marie Huelgas"},
        "name_zh": "", "hkid": "", "passport": {"number": "P1553726B"}}}
    to_cr = asyncio.run(prepare.build_form_xml(CASE, entries, for_esign=True))
    assert _values(to_cr, "indvEngOname") == ["HERMI NIA MARIE HUELGAS"]
    assert _values(to_cr, "indvPptNoPartial") == ["P1553"]
    printed = asyncio.run(prepare.build_form_xml(CASE, entries))
    assert _values(printed, "indvEngOname") == ["Hermi Nia Marie Huelgas"]


def test_a_leaving_body_corporate_goes_to_cr_in_capitals(monkeypatch):
    graph, entries = _world_of(monkeypatch, "ND2A", "Cease Corporate Secretary")
    graph["entities"][entries[0]["corporate_entity_id"]]["company_name"] = \
        "Corpagent Online (HK) Limited"
    to_cr = asyncio.run(prepare.build_form_xml(CASE, entries, for_esign=True))
    assert _values(to_cr, "corpEngName") == ["CORPAGENT ONLINE (HK) LIMITED"]
    printed = asyncio.run(prepare.build_form_xml(CASE, entries))
    assert _values(printed, "corpEngName") == ["Corpagent Online (HK) Limited"]


def test_an_nd2b_part_a_goes_to_cr_in_capitals_but_prints_as_entered(monkeypatch):
    graph, entries = _world_of(monkeypatch, "ND2B", "Change Individual Director")
    entries[0]["registered"]["name_en"] = {"surname": "Sulanguit",
                                           "given_names": "Hermi Nia Marie Huelgas"}
    case = {**CASE, "form_code": "Nd2b"}
    to_cr = asyncio.run(prepare.build_form_xml(case, entries, for_esign=True))
    assert _values(to_cr, "indvEngSname")[0] == "SULANGUIT"
    assert _values(to_cr, "indvEngOname")[0] == "HERMI NIA MARIE HUELGAS"
    printed = asyncio.run(prepare.build_form_xml(case, entries))
    assert _values(printed, "indvEngOname")[0] == "Hermi Nia Marie Huelgas"


def test_for_cr_capitalises_only_the_names_that_identify_a_held_officer():
    nd2a = {"resCesBeans": [{"indvEngSname": "Chan", "indvEngOname": "Tai Man",
                             "indvChiName": "陳大文"}],
            "appOfNpBeans": [{"indvEngSname": "Wong", "indvEngOname": "Siu Ming"}],
            "appOfBcBeans": [{"corpEngName": "New Co Limited"}]}
    out = prepare.for_cr("Nd2a", nd2a)
    assert out["resCesBeans"][0] == {"indvEngSname": "CHAN", "indvEngOname": "TAI MAN",
                                     "indvChiName": "陳大文"}
    assert out["appOfNpBeans"][0] == {"indvEngSname": "Wong", "indvEngOname": "Siu Ming"}
    assert out["appOfBcBeans"][0] == {"corpEngName": "New Co Limited"}

    nd2b = {"npBeans": [{"indvEngSname": "Sulanguit", "indvEngOname": "Hermi Nia",
                         "indvNewEngSname": "Sulanguit", "indvNewEngOname": "Hermi Nia"}],
            "bcBeans": [{"corpEngName": "Old Co Limited", "corpNewEngName": "New Co Limited"}]}
    out = prepare.for_cr("Nd2b", nd2b)
    assert out["npBeans"][0] == {"indvEngSname": "SULANGUIT", "indvEngOname": "HERMI NIA",
                                 "indvNewEngSname": "Sulanguit",
                                 "indvNewEngOname": "Hermi Nia"}
    assert out["bcBeans"][0] == {"corpEngName": "OLD CO LIMITED",
                                 "corpNewEngName": "New Co Limited"}


def test_for_cr_leaves_an_empty_name_empty():
    out = prepare.for_cr("Nd2a", {"resCesBeans": [{"indvEngSname": "", "corpEngName": None}]})
    assert out["resCesBeans"][0] == {"indvEngSname": "", "corpEngName": None}


# PROD ND2A-2026-0014 (2026-11-26): the director signed with e-Registry account
# RYANYIUHK, whose name the profile holds as "YIU, Wai Cheung" while CR holds
# "YIU, WAI CHEUNG", and CR refused the signatory as not authorised. Levi: the
# name goes to CR in capitals; the profile, screens and PDF keep it as entered.
def test_for_cr_capitalises_a_natural_signers_account_name():
    for code in ("Nd2a", "Nd2b"):
        out = prepare.for_cr(code, {"selectPersonId": "RYANYIUHK",
                                    "selectPersonName": "YIU, Wai Cheung",
                                    "selectCapacityDesc": "Director"})
        assert out["selectPersonName"] == "YIU, WAI CHEUNG"
        assert out["selectPersonId"] == "RYANYIUHK"
        assert out["selectCapacityDesc"] == "Director"


def test_for_cr_capitalises_a_consent_account_name():
    out = prepare.for_cr("Nd2a", {"appOfNpBeans": [
        {"indvEngSname": "Law", "selectPersonId": "LAWPIKYI",
         "selectPersonName": "Law, Pik Yi Rebecca"}]})
    bean = out["appOfNpBeans"][0]
    assert bean["selectPersonName"] == "LAW, PIK YI REBECCA"
    assert bean["indvEngSname"] == "Law"  # an appointee is not a held officer


def test_for_cr_leaves_a_body_corporate_signatory_name_alone():
    """No selectPersonId means selectPersonName names a COMPANY, which CR has
    accepted hundreds of times as "Get Started HK Limited"."""
    corporate = {"selectAssoBrNo": "67169839", "selectPersonName": "Get Started HK Limited",
                 "associatedPersonId": "CHEWYAN02", "associatedPersonName": "Koh, Chew Yan",
                 "appOfBcBeans": [{"corpEngName": "New Co Limited",
                                   "selectPersonName": "New Co Limited"}]}
    out = prepare.for_cr("Nd2a", corporate)
    assert out["selectPersonName"] == "Get Started HK Limited"
    assert out["associatedPersonName"] == "Koh, Chew Yan"  # out of scope (Levi)
    assert out["appOfBcBeans"][0]["selectPersonName"] == "New Co Limited"


# -- A passport holder's appointment goes to CR with NO HKID element (PROD, 2026-12-15) --
#
# CR's ND2A worksheet: indvHkidNo "Set as NIL if no HK ID and no passport number".
# We sent NIL beside the passport for everyone without an HKID (Jacqueline A9), and
# PROD refused ND2A-2026-0029 seventeen times with "signer does not match with
# officer." — CR compared our NIL with a passport-only e-Registry account. The same
# form with the element omitted was ACCEPTED by validateFormNd2a. NIL stays on the
# printed form, where A9 asked for it; only the XML sent to CR changes.

def _passport_only_appointee(monkeypatch, *, passport=True):
    graph, entries = _world_of(monkeypatch, "ND2A", "Appoint Individual Director")
    pid = entries[0]["person_id"]
    graph["identity_documents"][pid] = [
        d for d in graph["identity_documents"][pid]
        if d["id_type"] == "passport" and passport]
    return graph, entries


def test_a_passport_only_appointee_goes_to_cr_without_an_hkid(monkeypatch):
    _, entries = _passport_only_appointee(monkeypatch)
    to_cr = asyncio.run(prepare.build_form_xml(CASE, entries, for_esign=True))
    assert "indvHkidNo" not in to_cr
    assert "indvHkidChkDgt" not in to_cr
    assert _values(to_cr, "indvPptNo") == ["H12345678"]
    assert _values(to_cr, "indvPptIssCtry") == ["CAN"]


def test_a_passport_only_appointee_still_prints_nil(monkeypatch):
    _, entries = _passport_only_appointee(monkeypatch)
    printed = asyncio.run(prepare.build_form_xml(CASE, entries))
    assert _values(printed, "indvHkidNo") == ["NIL"]
    assert _values(printed, "indvPptNo") == ["H12345678"]


def test_an_appointee_with_no_identity_document_sends_cr_nil_in_both(monkeypatch):
    _, entries = _passport_only_appointee(monkeypatch, passport=False)
    to_cr = asyncio.run(prepare.build_form_xml(CASE, entries, for_esign=True))
    assert _values(to_cr, "indvHkidNo") == ["NIL"]
    assert _values(to_cr, "indvPptNo") == ["NIL"]


def test_an_hkid_holder_still_sends_cr_the_hkid(monkeypatch):
    _, entries = _world_of(monkeypatch, "ND2A", "Appoint Individual Director")
    to_cr = asyncio.run(prepare.build_form_xml(CASE, entries, for_esign=True))
    assert _values(to_cr, "indvHkidNo") == ["A123456"]
    assert _values(to_cr, "indvHkidChkDgt") == ["3"]


def test_for_cr_drops_only_a_nil_hkid_beside_a_real_passport():
    out = prepare.for_cr("Nd2a", {"appOfNpBeans": [
        {"indvHkidNo": "NIL", "indvPptNo": "U1234567", "indvPptIssCtry": "TUR"},
        {"indvHkidNo": "NIL", "indvPptNo": "NIL"},
        {"indvHkidNo": "A123456", "indvHkidChkDgt": "3", "indvPptNo": "H12345678"},
    ]})
    first, neither, hkid = out["appOfNpBeans"]
    assert "indvHkidNo" not in first and first["indvPptNo"] == "U1234567"
    assert neither == {"indvHkidNo": "NIL", "indvPptNo": "NIL"}
    assert hkid["indvHkidNo"] == "A123456"


def test_for_cr_leaves_an_nd2b_nil_hkid_alone():
    # CR's ND2B worksheet asks for NIL on indvNewHkidNo ("Set as 'NIL' if no HKID").
    nd2b = {"npBeans": [{"indvNewHkidNo": "NIL", "indvNewPptNo": "U1234567"}]}
    assert prepare.for_cr("Nd2b", nd2b)["npBeans"][0]["indvNewHkidNo"] == "NIL"

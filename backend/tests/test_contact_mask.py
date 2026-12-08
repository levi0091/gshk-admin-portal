"""Mask Contact (migration 069, Levi 2026-12-08).

A user with `mask_contact` sees `T****@gmail.com` / `65********` in Body
Corporate and Natural Persons; everyone else, and every case workflow, sees the
real values. Masking is done by the API, so these tests hold the RESPONSE.
"""
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from main import app
from services import contact_mask as cm

client = TestClient(app)
H = {"Authorization": "Bearer tok"}

ADMIN = {"id": "admin-1", "display_name": "Levi Z.", "role_name": "super_admin",
         "role_id": "role-sa"}
MASKED = {**ADMIN, "mask_contact": True}


# --------------------------------------------------------------------------- #
#  The masks themselves
# --------------------------------------------------------------------------- #

@pytest.mark.parametrize("raw, masked", [
    ("tingyu@gmail.com", "t*****@gmail.com"),
    ("T@x.com", "T@x.com"),                      # one letter: nothing to hide but the domain stays
    ("Brian.Yiu@getstarted.hk", "B********@getstarted.hk"),
    ("a@x.com; bob@y.com", "a@x.com; b**@y.com"),  # every address in a Viewpoint cell
    ("not-an-address", "n*************"),
])
def test_an_email_keeps_its_first_letter_and_its_domain(raw, masked):
    assert cm.mask_email(raw) == masked


@pytest.mark.parametrize("raw, masked", [
    ("6591234567", "65********"),
    ("+852 3500 1234", "+85* **** ****"),
    ("(65) 9123-4567", "(65) ****-****"),
    ("12", "**"),                                # too short to be a number: hide it all
])
def test_a_phone_keeps_its_first_two_digits_and_its_shape(raw, masked):
    assert cm.mask_phone(raw) == masked


def test_emails_and_phones_are_masked_with_the_same_character():
    # Levi 2026-12-08: "it should be consistent ... lets use * for phone and
    # email masking". One constant feeds both, and no X or x survives.
    assert cm.MASK == "*"
    email, phone = cm.mask_email("tingyu@gmail.com"), cm.mask_phone("6591234567")
    assert email.count("*") == 5 and phone.count("*") == 8
    assert not set("Xx") & set(email.split("@")[0] + phone)


@pytest.mark.parametrize("value", [None, "", "   ", 42, True])
def test_nothing_to_mask_is_left_as_it_is(value):
    assert cm.mask_email(value) == value
    assert cm.mask_phone(value) == value


def test_the_payload_is_masked_at_any_depth_and_booleans_survive():
    payload = {
        "company_name": "Kanenas Holding Limited",
        "email": "info@kanenas.com",
        "nar1_show_phone": True,
        "contacts": [{"contact_type": "phone", "contact_value": "+852 3500 1234"},
                     {"contact_type": "Email", "contact_value": "ops@kanenas.com"},
                     {"contact_type": "website", "contact_value": "kanenas.com"}],
        "officers": [{"persons": {"full_name": "Jane", "email": "jane@x.com",
                                  "phone": "6591234567", "hide_email_on_forms": False}}],
        "changes": [{"items": [{"key": "email", "old": "jane@x.com", "new": "j2@x.com",
                                "old_text": "jane@x.com", "new_text": "j2@x.com"},
                               {"key": "full_name", "old": "Jane", "new": "Janet"}]}],
    }
    out = cm.mask_payload(payload)
    assert out["company_name"] == "Kanenas Holding Limited"
    assert out["email"] == "i***@kanenas.com"
    assert out["nar1_show_phone"] is True
    assert [c["contact_value"] for c in out["contacts"]] == [
        "+85* **** ****", "o**@kanenas.com", "kanenas.com"]
    person = out["officers"][0]["persons"]
    assert (person["email"], person["phone"]) == ("j***@x.com", "65********")
    assert person["hide_email_on_forms"] is False
    email_item, name_item = out["changes"][0]["items"]
    assert (email_item["old"], email_item["new_text"]) == ("j***@x.com", "j*@x.com")
    assert name_item["new"] == "Janet"
    # A copy: the caller's data is not rewritten underneath it.
    assert payload["email"] == "info@kanenas.com"


@pytest.mark.parametrize("key, kind", [
    ("email", cm.EMAIL), ("company_email", cm.EMAIL), ("corp_email_address", cm.EMAIL),
    ("phone", cm.PHONE), ("company_phone", cm.PHONE), ("mobile", cm.PHONE), ("fax", cm.PHONE),
    ("hide_email_on_forms", None), ("nar1_show_phone", None), ("full_name", None),
    ("email_sent", None),
])
def test_which_keys_name_a_contact(key, kind):
    assert cm.kind_of_key(key) == kind


def test_a_plural_key_holding_a_list_is_masked_too():
    # Review 2026-12-08: a future `emails: [...]` must not slip past a
    # singular-only rule.
    out = cm.mask_payload({"emails": ["jane@x.com", None],
                           "company_phones": ["6591234567"],
                           "addresses": [{"line1": "Flat 3B"}]})
    assert out["emails"] == ["j***@x.com", None]
    assert out["company_phones"] == ["65********"]
    assert out["addresses"] == [{"line1": "Flat 3B"}]
    assert cm.kind_of_key("emails") == cm.EMAIL
    assert cm.kind_of_key("addresses") is None


def test_a_rewritten_response_keeps_repeated_headers():
    from fastapi.responses import JSONResponse

    original = JSONResponse({"email": "jane@x.com"})
    original.raw_headers.extend([(b"set-cookie", b"a=1"), (b"set-cookie", b"b=2"),
                                 (b"x-trace", b"t1")])
    request = MagicMock()
    request.headers = {"authorization": "Bearer tok"}
    with patch("middleware.auth._resolve_user", return_value=MASKED):
        out = cm.mask_response(request, original)
    assert out.body == b'{"email":"j***@x.com"}'
    raw = out.raw_headers
    assert [v for k, v in raw if k == b"set-cookie"] == [b"a=1", b"b=2"]
    assert (b"x-trace", b"t1") in raw
    assert [v for k, v in raw if k == b"content-length"] == [str(len(out.body)).encode()]
    assert len([k for k, _ in raw if k == b"content-type"]) == 1


def test_a_masked_echo_is_recognised_and_a_real_edit_is_not():
    stored = "tingyu@gmail.com"
    assert cm.is_masked_echo(MASKED, "t*****@gmail.com", stored, cm.EMAIL)
    assert not cm.is_masked_echo(MASKED, "new@gmail.com", stored, cm.EMAIL)
    # An unmasked user typing the masked string means it (odd, but theirs).
    assert not cm.is_masked_echo(ADMIN, "t*****@gmail.com", stored, cm.EMAIL)
    assert not cm.is_masked_echo(MASKED, "anything", None, cm.EMAIL)


# --------------------------------------------------------------------------- #
#  Through the routers
# --------------------------------------------------------------------------- #

def _person_profile(user):
    person = {"id": "p1", "full_name": "Jane", "email": "jane@example.org",
              "phone": "+65 9123 4567", "residential_address_id": None}
    with patch("middleware.auth._resolve_user", return_value=user), \
         patch("routers.persons.get_supabase") as msb, \
         patch("routers.persons.document_service.list_documents", return_value=[]):
        sb = msb.return_value
        sb.table.return_value.select.return_value.eq.return_value.single.return_value \
            .execute.return_value.data = person
        sb.table.return_value.select.return_value.eq.return_value.execute.return_value.data = []
        resp = client.get("/persons/p1", headers=H)
    assert resp.status_code == 200
    return resp.json()


def test_a_masked_user_never_receives_the_real_person_contact():
    body = _person_profile(MASKED)
    assert body["email"] == "j***@example.org"
    assert body["phone"] == "+65 **** ****"
    assert body["full_name"] == "Jane"


def test_an_unmasked_user_sees_the_real_person_contact():
    body = _person_profile(ADMIN)
    assert (body["email"], body["phone"]) == ("jane@example.org", "+65 9123 4567")


def test_a_user_without_the_key_is_unmasked():
    # Identities cached before migration 069 carry no `mask_contact` at all.
    assert "mask_contact" not in ADMIN
    assert _person_profile(ADMIN)["email"] == "jane@example.org"


def test_both_registry_routers_mask_and_the_workflow_routers_do_not():
    from routers import cases, companies, officer_changes, persons
    assert companies.router.route_class is cm.ContactMaskRoute
    assert persons.router.route_class is cm.ContactMaskRoute
    # Client Verification's recipients come from here: they must stay real so
    # the operator can check who a statutory letter is going to.
    assert cases.router.route_class is not cm.ContactMaskRoute
    assert officer_changes.router.route_class is not cm.ContactMaskRoute


def test_an_error_response_is_passed_through_untouched():
    with patch("middleware.auth._resolve_user", return_value=MASKED), \
         patch("routers.persons.get_supabase") as msb:
        msb.return_value.table.return_value.select.return_value.eq.return_value.single \
            .return_value.execute.return_value.data = None
        resp = client.get("/persons/missing", headers=H)
    assert resp.status_code == 404


def _patch_person(user, payload, current):
    with patch("middleware.auth._resolve_user", return_value=user), \
         patch("routers.persons.get_supabase") as msb, \
         patch("routers.persons.particulars.capture_before_edit"), \
         patch("routers.persons.log_events", new=AsyncMock()) as audit:
        sb = msb.return_value
        sb.table.return_value.select.return_value.eq.return_value.single.return_value \
            .execute.return_value.data = current
        sb.table.return_value.update.return_value.eq.return_value.execute.return_value \
            .data = [{**current, **payload}]
        resp = client.patch("/persons/p1", json=payload, headers=H)
    return resp, sb, audit


def test_the_masked_string_sent_back_never_overwrites_the_real_one():
    current = {"id": "p1", "full_name": "Jane", "email": "jane@example.org",
               "phone": "6591234567"}
    resp, sb, _ = _patch_person(
        MASKED, {"email": "j***@example.org", "phone": "65********"}, current)
    assert resp.status_code == 200
    sb.table.return_value.update.assert_not_called()
    assert resp.json()["email"] == "j***@example.org"     # still masked on the way out


def test_a_masked_user_can_still_make_a_real_edit_beside_an_echo():
    current = {"id": "p1", "full_name": "Jane", "email": "jane@example.org",
               "phone": "6591234567"}
    resp, sb, audit = _patch_person(
        MASKED, {"email": "j***@example.org", "full_name": "Janet"}, current)
    assert resp.status_code == 200
    sb.table.return_value.update.assert_called_once_with({"full_name": "Janet"})
    fields = [e["before_state"]["field"] for e in audit.await_args.args[0]]
    assert fields == ["full_name"]


def test_the_company_phone_echo_is_not_a_new_number():
    with patch("middleware.auth._resolve_user", return_value=MASKED), \
         patch("routers.companies.get_supabase") as msb, \
         patch("routers.companies.log_event", new=AsyncMock()) as audit:
        sb = msb.return_value
        sb.table.return_value.select.return_value.eq.return_value.single.return_value \
            .execute.return_value.data = {"id": "c1", "company_name": "K", "deleted_at": None}
        sb.table.return_value.select.return_value.eq.return_value.eq.return_value \
            .order.return_value.limit.return_value.execute.return_value.data = [
                {"id": "ct1", "contact_type": "phone", "contact_value": "+852 3500 1234"}]
        resp = client.put("/companies/c1/company-phone",
                          json={"company_phone": "+85* **** ****"}, headers=H)
    assert resp.status_code == 200
    sb.table.return_value.update.assert_not_called()
    audit.assert_not_awaited()
    assert resp.json()["contact_value"] == "+85* **** ****"


# --------------------------------------------------------------------------- #
#  The flag: /auth/me and user management
# --------------------------------------------------------------------------- #

def test_auth_me_tells_the_screen_the_user_is_masked():
    with patch("middleware.auth._resolve_user", return_value=MASKED), \
         patch("routers.auth.get_supabase") as msb:
        msb.return_value.table.return_value.select.return_value.eq.return_value \
            .execute.return_value.data = []
        body = client.get("/auth/me", headers=H).json()
    assert body["mask_contact"] is True


def test_auth_me_reads_an_identity_without_the_flag_as_unmasked():
    with patch("middleware.auth._resolve_user", return_value=ADMIN), \
         patch("routers.auth.get_supabase") as msb:
        msb.return_value.table.return_value.select.return_value.eq.return_value \
            .execute.return_value.data = []
        assert client.get("/auth/me", headers=H).json()["mask_contact"] is False


def _create_user(payload):
    with patch("middleware.auth._resolve_user", return_value=ADMIN), \
         patch("routers.users.get_supabase") as msb, \
         patch("routers.users.email_service.send", return_value={}):
        sb = MagicMock()
        msb.return_value = sb
        sb.auth.admin.create_user.return_value = MagicMock(user=MagicMock(id="new"))
        sb.table.return_value.insert.return_value.execute.return_value.data = [{"id": "new"}]
        resp = client.post("/users/", json=payload, headers=H)
    return resp, sb


def test_a_user_can_be_created_masked():
    resp, sb = _create_user({"display_name": "Bob", "email": "bob@e.com",
                             "role_id": "r1", "mask_contact": True})
    assert resp.status_code == 201
    assert sb.table.return_value.insert.call_args.args[0]["mask_contact"] is True


def test_an_unmasked_creation_does_not_name_the_column():
    # So creating an ordinary account never depends on migration 069.
    resp, sb = _create_user({"display_name": "Bob", "email": "bob@e.com", "role_id": "r1"})
    assert resp.status_code == 201
    assert "mask_contact" not in sb.table.return_value.insert.call_args.args[0]


def test_the_string_false_is_refused_not_read_as_mask():
    resp, _ = _create_user({"display_name": "Bob", "email": "bob@e.com",
                            "role_id": "r1", "mask_contact": "false"})
    assert resp.status_code == 422


@pytest.mark.parametrize("flag", [True, False])
def test_editing_a_user_sets_and_clears_the_flag_and_drops_the_cache(flag):
    with patch("middleware.auth._resolve_user", return_value=ADMIN), \
         patch("routers.users.get_supabase") as msb, \
         patch("routers.users.clear_auth_cache") as clear:
        upd = msb.return_value.table.return_value.update
        upd.return_value.eq.return_value.execute.return_value.data = [
            {"id": "u1", "mask_contact": flag}]
        resp = client.patch("/users/u1", json={"mask_contact": flag}, headers=H)
    assert resp.status_code == 200
    assert upd.call_args.args[0] == {"mask_contact": flag}
    clear.assert_called_once()        # takes effect now, not after the 30s TTL


def test_the_user_list_carries_the_flag():
    with patch("middleware.auth._resolve_user", return_value=ADMIN), \
         patch("routers.users.get_supabase") as msb:
        sel = msb.return_value.table.return_value.select
        sel.return_value.order.return_value.execute.return_value.data = [
            {"id": "u1", "mask_contact": True}]
        resp = client.get("/users/", headers=H)
    assert resp.status_code == 200
    assert "mask_contact" in sel.call_args.args[0]


def test_the_user_list_survives_a_deploy_ahead_of_migration_069():
    missing = Exception('{"code":"42703","message":"column users.mask_contact does not exist"}')

    def select(columns):
        chain = MagicMock()
        if "mask_contact" in columns:
            chain.order.return_value.execute.side_effect = missing
        else:
            chain.order.return_value.execute.return_value.data = [{"id": "u1"}]
        return chain

    with patch("middleware.auth._resolve_user", return_value=ADMIN), \
         patch("routers.users.get_supabase") as msb:
        msb.return_value.table.return_value.select.side_effect = select
        resp = client.get("/users/", headers=H)
    assert resp.status_code == 200 and resp.json() == [{"id": "u1"}]


# --------------------------------------------------------------------------- #
#  The identity select, during the gap before migration 069
# --------------------------------------------------------------------------- #

import middleware.auth as auth_module  # noqa: E402


@pytest.fixture
def _fresh_probe():
    auth_module._profile_columns_ok = None
    yield
    auth_module._profile_columns_ok = None


def _resolve(select):
    table = MagicMock()
    table.select.side_effect = select
    sb = MagicMock()
    sb.auth.get_user.return_value = MagicMock(user=MagicMock(id="u9", email="r@x.com"))
    sb.table.return_value = table
    with patch("middleware.auth.get_supabase", return_value=sb):
        return auth_module._resolve_user("tok-069"), table


def test_a_missing_mask_column_does_NOT_disarm_the_password_gate(_fresh_probe):
    """The fallback drops only the column PostgREST named. Dropping both would
    read every generated-password account as free to roam until 069 ran."""
    missing = Exception('{"code":"42703","message":"column users.mask_contact does not exist"}')

    def select(columns):
        chain = MagicMock()
        if "mask_contact" in columns:
            chain.eq.return_value.single.return_value.execute.side_effect = missing
        else:
            chain.eq.return_value.single.return_value.execute.return_value = MagicMock(
                data={"display_name": "Roy", "is_active": True, "role_id": "r",
                      "must_change_password": True, "roles": {"name": "staff", "id": "r"}})
        return chain

    auth_module._user_cache.clear()
    user, table = _resolve(select)
    assert user["must_change_password"] is True
    assert user["mask_contact"] is False
    assert auth_module._profile_columns_ok == ("must_change_password",)
    auth_module._user_cache.clear()


def test_the_mask_flag_is_read_once_the_migration_has_run(_fresh_probe):
    def select(columns):
        chain = MagicMock()
        chain.eq.return_value.single.return_value.execute.return_value = MagicMock(
            data={"display_name": "Roy", "is_active": True, "role_id": "r",
                  "mask_contact": True, "roles": {"name": "staff", "id": "r"}})
        return chain

    auth_module._user_cache.clear()
    user, _ = _resolve(select)
    assert user["mask_contact"] is True
    auth_module._user_cache.clear()

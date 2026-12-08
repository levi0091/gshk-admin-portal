"""Mask Contact — what a masked portal user sees of a client's email and phone.

Levi 2026-12-08: a user with "Mask Contact" ticked sees `T****@gmail.com` and
`65*******` instead of the real address and number in Body Corporate and
Natural Persons, while a CASE WORKFLOW still shows the real recipients so the
operator can verify who a letter is going to.

WHERE THIS RUNS, AND WHY THERE. Every response of the `/companies` and
`/persons` routers passes through `ContactMaskRoute` below, which rewrites the
JSON body when the caller is masked. Doing it in the API rather than the screen
means the real value never reaches a masked user's browser — not in the network
log, not in React state, not in a console. Doing it on the ROUTER rather than in
each handler means a field added to a profile response next month is masked the
day it ships, because the rule is "anything that looks like an email or a phone
number", not a list of handlers somebody has to remember to extend.

THE WORKFLOW IS EXEMPT BY CONSTRUCTION, not by a flag: recipients are served by
`/cases/...` (`nar1_cases.default_recipients`) and the officer-change routers,
which do not use this route class. Audit trail rows are not rewritten either —
that screen has its own permission (`audit_trail:read`) to withhold.

THE ROUND TRIP. A masked user's profile editor holds masked values. The editors
send only what changed, but a masked string sent back must never overwrite the
real one, so the write routes drop an incoming value that is exactly the mask
of what is stored (`is_masked_echo`).
"""
from __future__ import annotations

import json
import re
from typing import Any

from fastapi import Request
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute

import middleware.auth as auth_mod   # as a module: tests patch _resolve_user

EMAIL = "email"
PHONE = "phone"

#: The one masking character, for emails and phone numbers alike
#: (Levi 2026-12-08: "it should be consistent ... lets use * for phone and
#: email masking"). Used by every mask below, so the two cannot drift.
MASK = "*"

#: One address inside a string. Deliberately loose — this only decides what to
#: HIDE, so matching too much costs nothing and matching too little leaks.
_EMAIL_RE = re.compile(r"([^\s@;,<>()\"']+)@([^\s@;,<>()\"']+)")

#: The keys of a "what changed" row whose values are the contact itself:
#: particulars-changes items carry `key`, audit-style rows carry `field`.
_CHANGE_VALUE_KEYS = ("old", "new", "old_text", "new_text", "value")


def mask_email(value: str) -> str:
    """`tingyu@gmail.com` -> `t*****@gmail.com`: the first letter and the
    domain survive, so a masked user can still tell a Gmail from a company
    mailbox and two addresses apart at a glance, but cannot write to either.

    Every address in the string is masked (Viewpoint holds a few
    `a@x.com; b@y.com` cells). A string with no `@` in it is masked whole.
    """
    if not isinstance(value, str) or not value.strip():
        return value
    if "@" not in value:
        return _mask_text(value)
    return _EMAIL_RE.sub(
        lambda m: m.group(1)[0] + MASK * (len(m.group(1)) - 1) + "@" + m.group(2),
        value)


def mask_phone(value: str) -> str:
    """`6591234567` -> `65********`, `+852 3500 1234` -> `+85* **** ****`.

    The first two DIGITS survive (usually the country code, which says where the
    number is without saying what it is); every later digit becomes `*`. Spaces,
    `+`, dashes and brackets are kept so the shape still reads as a phone number.
    """
    if not isinstance(value, str) or not value.strip():
        return value
    out, seen = [], 0
    for ch in value:
        if ch.isdigit():
            seen += 1
            out.append(ch if seen <= 2 else MASK)
        else:
            out.append(ch)
    masked = "".join(out)
    # Fewer than three digits is no number at all; show nothing of it.
    return masked if seen > 2 else re.sub(r"\d", MASK, value)


def _mask_text(value: str) -> str:
    keep = value.strip()[0]
    return keep + MASK * max(len(value.strip()) - 1, 0)


def kind_of_key(key) -> str | None:
    """Whether a JSON key names an email, a phone number, or neither.

    Only the KEY decides, and only string values are ever masked, so the
    booleans beside them (`hide_email_on_forms`, `nar1_show_phone`) pass
    through untouched.
    """
    if not isinstance(key, str):
        return None
    k = key.lower()
    if k.startswith(("hide_", "show_", "nar1_show")):
        return None
    # A plural key holds a LIST of them (`emails`, `company_phones`): same kind.
    # `addresses` is safe -- its singular, "addresse", names nothing below.
    if k.endswith("s") and len(k) > 1:
        plural = kind_of_key(k[:-1])
        if plural:
            return plural
    if (k == "email" or k.endswith("_email") or k.endswith("email_address")
            or k.endswith("emailaddr")):
        return EMAIL
    if (k in ("phone", "mobile", "fax", "tel", "tel_no", "telephone", "phone_number")
            or k.endswith(("_phone", "_mobile", "_fax", "_tel_no", "_telephone",
                           "phone_number"))):
        return PHONE
    return None


def kind_of_contact_type(contact_type) -> str | None:
    """A `contacts` row's type, sorted the same way (Viewpoint's vocabulary
    includes `phone`, `mobile`, `fax` and `email`; a website is left alone)."""
    if not isinstance(contact_type, str):
        return None
    t = contact_type.lower()
    if "mail" in t:
        return EMAIL
    if any(word in t for word in ("phone", "mobile", "fax", "tel")):
        return PHONE
    return None


def mask_value(value, kind: str):
    if not isinstance(value, str):
        return value
    return mask_email(value) if kind == EMAIL else mask_phone(value)


def mask_payload(obj: Any) -> Any:
    """A copy of `obj` with every email and phone number masked, at any depth.

    Three shapes are recognised: a key that names the contact (`email`,
    `company_phone`, `persons.email` inside an officer row), a `contacts` row
    (`contact_type` + `contact_value`), and a "what changed" row whose `key` or
    `field` names the contact (the profile's particulars-changes alert).
    """
    if isinstance(obj, list):
        return [mask_payload(item) for item in obj]
    if not isinstance(obj, dict):
        return obj

    out = {}
    for key, value in obj.items():
        kind = kind_of_key(key)
        if kind and isinstance(value, str):
            out[key] = mask_value(value, kind)
        elif kind and isinstance(value, list):
            # `emails: ["a@x.com", ...]` -- strings masked, anything else walked.
            out[key] = [mask_value(v, kind) if isinstance(v, str) else mask_payload(v)
                        for v in value]
        else:
            out[key] = mask_payload(value)

    contact_kind = kind_of_contact_type(obj.get("contact_type"))
    if contact_kind and isinstance(obj.get("contact_value"), str):
        out["contact_value"] = mask_value(obj["contact_value"], contact_kind)

    change_kind = kind_of_key(obj.get("key")) or kind_of_key(obj.get("field"))
    if change_kind:
        for key in _CHANGE_VALUE_KEYS:
            if isinstance(obj.get(key), str):
                out[key] = mask_value(obj[key], change_kind)
    return out


def is_masked(user: dict | None) -> bool:
    return bool((user or {}).get("mask_contact"))


def is_masked_echo(user: dict | None, incoming, stored, kind: str) -> bool:
    """True when a masked user has sent back the mask of what is stored.

    That is never an edit: it is the masked string they were shown, and saving
    it would replace a real address with `T****@gmail.com`. A value that
    differs from the mask is a real edit and is let through.
    """
    if not is_masked(user) or not isinstance(incoming, str) or not stored:
        return False
    return incoming.strip() == mask_value(str(stored), kind).strip()


def _caller(request: Request) -> dict | None:
    header = request.headers.get("authorization") or ""
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or not token:
        return None
    # The route's own guard resolved this token moments ago, so this is a
    # cache hit (middleware.auth, 30s), not a second Supabase round trip.
    return auth_mod._resolve_user(token)


def mask_response(request: Request, response):
    """The response a masked caller receives; anyone else gets it unchanged."""
    if not (200 <= response.status_code < 300):
        return response
    if "application/json" not in (response.headers.get("content-type") or ""):
        return response
    body = getattr(response, "body", None)
    if not body or not is_masked(_caller(request)):
        return response
    masked = mask_payload(json.loads(body))
    rewritten = JSONResponse(content=masked, status_code=response.status_code,
                             background=response.background)
    # The RAW header list, not a dict: a dict would fold repeated headers
    # (`set-cookie`) into one. Length and type are the new body's own.
    rewritten.raw_headers.extend(
        (k, v) for k, v in response.raw_headers
        if k.lower() not in (b"content-length", b"content-type"))
    return rewritten


class ContactMaskRoute(APIRoute):
    """`APIRouter(route_class=ContactMaskRoute)` masks every route it carries."""

    def get_route_handler(self):
        handler = super().get_route_handler()

        async def masked_handler(request: Request):
            return mask_response(request, await handler(request))

        return masked_handler

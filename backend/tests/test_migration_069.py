"""Migration 069 — `users.mask_contact` (Levi 2026-12-08).

File-level assertions only: the column is plain, and what it DOES is tested in
test_contact_mask.py.
"""
import importlib.util
import os
from unittest.mock import patch

_HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
M069 = "069_users_mask_contact.py"


def _migration():
    path = os.path.join(_HERE, "alembic", "versions", M069)
    spec = importlib.util.spec_from_file_location("m069", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _statements(direction: str) -> list[str]:
    m = _migration()
    seen: list[str] = []
    with patch.object(m.op, "execute", side_effect=lambda sql: seen.append(str(sql))):
        getattr(m, direction)()
    return seen


def test_069_revises_068_and_is_the_head():
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    m = _migration()
    assert (m.revision, m.down_revision) == ("069", "068")
    script = ScriptDirectory.from_config(Config(os.path.join(_HERE, "alembic.ini")))
    assert script.get_heads() == ["069"]


def test_every_existing_account_stays_unmasked():
    # NOT NULL DEFAULT false: nobody's screen changes the day this runs.
    sql = " ".join(_statements("upgrade"))
    assert "ALTER TABLE public.users" in sql
    assert "ADD COLUMN IF NOT EXISTS mask_contact boolean NOT NULL DEFAULT false" in sql


def test_the_downgrade_drops_the_column():
    sql = " ".join(_statements("downgrade"))
    assert "DROP COLUMN IF EXISTS mask_contact" in sql

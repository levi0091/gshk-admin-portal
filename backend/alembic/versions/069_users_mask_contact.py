"""A portal user can be set to see client contact details MASKED —
`users.mask_contact`.

Revision ID: 069
Revises: 068
Create Date: 2026-12-08

Levi 2026-12-08: "In edit and create user functions add a checkbox called
'Mask Contact'. What it does, is mask (1) email (2) contact number to become
e.g. TXXXX@gmail.com or 65xxxxxxx in Body Corporate and Natural Persons. When a
case workflow is created, it is still shown to verify who you're sending to."

The flag lives on the USER, not the role: two people holding the same role can
differ in whether they may read a client's mailbox and phone number, and a role
that silently started masking would change what everybody holding it sees.

NOT NULL DEFAULT false, so every existing account keeps seeing what it saw
yesterday and no backfill is needed. The masking itself is done by the API
(`services/contact_mask.py`) on every /companies and /persons response — the
real value never reaches the browser of a masked user, so it is not a CSS trick
a developer console can undo.

No audit code: user-management events are not audited (CLAUDE.md, PBI-11).

Code-first is survivable — `middleware/auth._profile_for` reads the column as
absent (= unmasked, which is true until this runs) — but apply to DEV, then
PROD, before relying on the flag.
REVERSIBLE: the downgrade drops the column.
"""
from alembic import op

revision = "069"
down_revision = "068"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE public.users "
               "ADD COLUMN IF NOT EXISTS mask_contact boolean NOT NULL DEFAULT false")


def downgrade() -> None:
    op.execute("ALTER TABLE public.users DROP COLUMN IF EXISTS mask_contact")

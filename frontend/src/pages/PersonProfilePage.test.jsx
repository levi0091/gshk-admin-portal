import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { describe, it, expect, vi, beforeEach } from 'vitest'

import PersonProfilePage from './PersonProfilePage.jsx'

const navigate = vi.fn()
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual('react-router-dom')
  return { ...actual, useNavigate: () => navigate, useParams: () => ({ personId: 'p1' }) }
})

vi.mock('../lib/api.js', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), del: vi.fn(),
         upload: vi.fn() },
}))
// The screen gates every write on the caller's permissions. `auth` is
// reassigned by the read-only tests at the bottom of this file; the default is
// a role that holds everything, which is what the rest of these tests describe.
let auth
vi.mock('../context/AuthContext.jsx', () => ({ useAuth: () => auth }))
import { api } from '../lib/api.js'
import { _resetLookups } from '../lib/lookups.js'
import { _resetFormContract } from '../lib/formContract.js'
import { _resetDocumentSections } from '../lib/documentSections.js'

const PERSON = {
  id: 'p1', full_name: 'John Smith Junior', given_names: 'John Smith', surname: 'Smith',
  nationality: 'British (BNO)', date_of_birth: '1979-03-14', email: 'js@x.com',
  full_name_zh: '約翰史密夫',
  former_name: 'John Smyth', former_name_zh: '約翰史密',
  alias_en: 'Johnny', alias_zh: '阿John',
  marital_status: 'MA',
  residential_address: { line1: 'Flat 3B', city: 'Mid-Levels', country: 'HK' },
  identity_documents: [
    // A real, internally consistent HKID — the check digit is computed, so a
    // made-up one here would make every validation test meaningless.
    { id: 'i1', id_type: 'hkid', id_number: 'A123456(3)', is_primary: true,
      issuing_country: 'HK', place_of_issue: 'Hong Kong' },
    { id: 'i2', id_type: 'passport', id_number: '987654321', is_primary: false,
      issuing_country: 'UK', place_of_issue: 'London' },
  ],
  documents: [
    {
      id: 'd1', document_type_code: 'id_scan', current_version: 2,
      document_versions: [
        { id: 'v1', version_number: 1, file_name: 'hkid-front.pdf', created_at: '2024-05-02' },
        { id: 'v2', version_number: 2, file_name: 'hkid-both.pdf', created_at: '2026-06-04' },
      ],
    },
  ],
  role_rollup: [
    { relation: 'officer', entity_id: 'e1', company_name: 'Skyline Capital', role: 'director', is_current: true },
    { relation: 'officer', entity_id: 'e2', company_name: 'Harbour Tech', role: 'director', is_current: true },
    { relation: 'shareholder', entity_id: 'e1', company_name: 'Skyline Capital', is_current: true },
  ],
}

const renderPage = () => render(<MemoryRouter><PersonProfilePage /></MemoryRouter>)

// A bucket is a <section> named by its heading (GSHK 2026-11-21).
const bucket = name => screen.getByRole('region', { name: new RegExp(`^${name}`) })
// The Identity Documents card, found by its `.card-title`.
const sectionCard = label =>
  screen.getAllByText(label)
    .filter(el => el.classList.contains('card-title')
                  || el.closest('.card-title'))[0].closest('.card')

// One file in the KYC & AML bucket, as the API places it.
const KYC_DOC = {
  id: 'd10', document_type_code: 'other', current_version: 1, status: 'active',
  file_name: 'clp.pdf', bucket: 'kyc', tags: ['Address Proof'],
  uploaded_at: '2026-08-11T01:05:00Z',
  document_types: { code: 'other', label: 'Other', category: 'internal' },
  document_versions: [{ id: 'v1', version_number: 1, file_name: 'clp.pdf',
                        created_at: '2026-08-11T01:05:00Z' }],
}

// The profile forms now read their dropdowns from /lookups, so api.get has to
// answer per-URL rather than returning the same payload for everything.
const LOOKUPS = {
  gender: [{ code: 'M', label: 'Male' }, { code: 'F', label: 'Female' }],
  nationality: [{ code: 'Dutch', label: 'Dutch' }, { code: 'British', label: 'British' }],
  marital_status: [{ code: 'SI', label: 'Single' }, { code: 'MA', label: 'Married' }],
  country: [{ code: 'HK', label: 'Hong Kong' }, { code: 'ZA', label: 'South Africa' }],
}

// What CR requires of each person column, as GET /form-contract serves it.
const CONTRACT = {
  persons: {
    surname: { max_length: 50, mandatory: true, cr_fields: ['indvEngSname'] },
    given_names: { max_length: 110, mandatory: false, cr_fields: ['indvEngOname'] },
    full_name_zh: { max_length: 50, mandatory: false, cr_fields: ['indvChiName'] },
    former_name: { max_length: 150, mandatory: false, cr_fields: ['indvPrevEngName'] },
    alias_en: { max_length: 150, mandatory: false, cr_fields: ['indvAlsEngName'] },
    email: { max_length: 60, mandatory: false, cr_fields: ['indvEmailAddr'] },
  },
  addresses: {
    line1: { max_length: 60, mandatory: false, cr_fields: ['flatFlrBlk'] },
    country: { max_length: 3, mandatory: true, cr_fields: ['ctryRegion'] },
  },
}

// The sections a person's documents are filed under, and the fields each
// identity type carries — as GET /documents/sections serves them (migration
// 036). WHICH FIELDS AN IDENTITY DOCUMENT SHOWS IS THIS PAYLOAD'S ANSWER, not
// the screen's: CR has no country box beside <hkid> and a Hong Kong identity
// card does not expire, so an HKID takes a number and nothing else.
const SECTIONS = {
  sections: [
    {
      key: 'identity', label: 'Identity Documents', is_identity: true,
      description: 'Passport, HKID and other identity documents',
      file_required: false,
      types: [
        { code: 'id_hkid', label: 'Hong Kong Identity Card', id_type: 'hkid' },
        { code: 'id_passport', label: 'Passport', id_type: 'passport' },
        { code: 'id_china_id', label: 'Mainland China Identity Card', id_type: 'china_id' },
        { code: 'id_other', label: 'Other Identity Document', id_type: 'other' },
      ],
    },
  ],
  buckets: [
    { key: 'kyc', label: 'KYC & AML', description: 'Address proof and AML reports',
      suggestions: ['Address Proof', 'AML Case Report', 'AML Passport Report'] },
    { key: 'other', label: 'Other Documents', description: '', suggestions: [],
      fallback: true },
  ],
  identity_fields: {
    hkid: { fields: ['id_number'], required: ['id_number'] },
    passport: {
      fields: ['id_number', 'issuing_country', 'issue_date', 'expiry_date'],
      required: ['id_number', 'issuing_country'],
    },
    china_id: {
      fields: ['id_number', 'issuing_country', 'issue_date', 'expiry_date'],
      required: ['id_number'],
    },
    other: {
      fields: ['id_number', 'issuing_country', 'issue_date', 'expiry_date'],
      required: ['id_number'],
    },
  },
}

// What the three by-company cards read (Levi 2026-10-05).
const BOOK = {
  companies: [{ entity_id: 'e1', company_name: 'Skyline Capital', roles: ['director'] }],
  default_residential_address_id: 'a1',
  residential: [{ address_id: 'a1', is_default: true, used_by: ['e1'],
    address: { line1: 'Flat 3B', city: 'Mid-Levels', country: 'HK' } }],
  correspondence: [],
  correspondence_same_as_residential: ['e1'],
  identity: [{ document_id: 'i1', id_type: 'hkid', id_number: 'A123456(3)', is_primary: true,
    used_by: ['e1'] }],
}

const mockGet = (data) =>
  api.get.mockImplementation(url => {
    if (url === '/lookups') return Promise.resolve(LOOKUPS)
    if (url.endsWith('/particulars-by-company')) return Promise.resolve(BOOK)
    if (url === '/form-contract') return Promise.resolve(CONTRACT)
    if (url.startsWith('/documents/sections')) return Promise.resolve(SECTIONS)
    if (url.startsWith('/documents/types')) {
      const category = new URL(url, 'http://x').searchParams.get('category')
      return Promise.resolve(
        SECTIONS.sections.find(s => s.key === category)?.types || [])
    }
    return Promise.resolve(data)
  })

beforeEach(() => {
  vi.clearAllMocks()
  _resetLookups()
  _resetFormContract()
  _resetDocumentSections()
  mockGet(PERSON)
  api.patch.mockResolvedValue({})
  api.upload.mockResolvedValue({ id: 'i9' })
  auth = {
    hasPermission: () => true, isSuperAdmin: true, profileLoading: false,
    profile: { id: 'u-1', display_name: 'Levi Z.', role_name: 'super_admin' },
  }
})

describe('PersonProfilePage — VIP status (migration 041)', () => {
  const STANDARD = { is_vip: false, automatic: false, reasons: [], company_count: 2, threshold: 3 }

  it('draws the VIP bar at the top, and a VIP chip beside the name', async () => {
    mockGet({
      ...PERSON, is_affiliated_agent: true,
      vip: { is_vip: true, automatic: true, reasons: ['affiliated_agent'],
             company_count: 2, threshold: 3 },
    })
    renderPage()
    await screen.findByText('Personal Information')
    expect(screen.getByText('VIP Client')).toBeInTheDocument()
    expect(screen.getByTestId('vip-chip')).toBeInTheDocument()
  })

  it('marks a person VIP, then re-reads the verdict from the server', async () => {
    const user = userEvent.setup()
    mockGet({ ...PERSON, vip: STANDARD })
    renderPage()
    await user.click(await screen.findByRole('button', { name: /Mark as VIP/ }))
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith(
      '/persons/p1', { is_vip_marked: true }))
    await waitFor(() => expect(
      api.get.mock.calls.filter(([u]) => u === '/persons/p1').length).toBe(2))
  })

  it('shows a read-only role the status and no way to change it', async () => {
    auth = { ...auth, hasPermission: (_m, level) => level === 'read' }
    mockGet({ ...PERSON, vip: STANDARD })
    renderPage()
    expect(await screen.findByText('Standard client')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Mark as VIP/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
  })

  it('draws no chip for a standard client', async () => {
    mockGet({ ...PERSON, vip: STANDARD })
    renderPage()
    await screen.findByText('Standard client')
    expect(screen.queryByTestId('vip-chip')).not.toBeInTheDocument()
  })
})

describe('PersonProfilePage', () => {
  it('renders personal information and residential address', async () => {
    renderPage()
    await screen.findByText('Personal Information')
    expect(screen.getByText('British (BNO)')).toBeInTheDocument()
    // One line, CR's lines in CR's order (Levi 2026-10-17: not bloated). A
    // line over CR's length is named beneath it — see ParticularsByCompany.
    expect(screen.getByText('Flat 3B, Mid-Levels, HK')).toBeInTheDocument()
  })

  it('shows role pills counted per relation in the header', async () => {
    renderPage()
    await screen.findByText('Personal Information')
    // two director appointments, one shareholding
    expect(screen.getByText('Director ×2')).toBeInTheDocument()
    expect(screen.getByText('Shareholder ×1')).toBeInTheDocument()
  })

  it('lists identity documents with the primary flagged', async () => {
    renderPage()
    await screen.findByText('Personal Information')
    // Once: there is no second identification card (Levi 2026-10-17).
    expect(screen.getAllByText('A123456(3)')).toHaveLength(1)
    expect(screen.getByText('987654321')).toBeInTheDocument()
    expect(screen.getByText('PRIMARY')).toBeInTheDocument()
  })

  it('keeps an identity scan on its identity record, out of the KYC bucket', async () => {
    renderPage()
    await screen.findByText('Documents')
    expect(within(bucket('KYC & AML')).getByText(/Nothing here yet/)).toBeInTheDocument()
    expect(screen.queryByText(/hkid-both\.pdf/)).toBeNull()
    expect(screen.queryByText('Document History')).toBeNull()
  })

  it('shows the role roll-up read-only and links out to each company', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByText('Appointments & Roles')
    expect(screen.getByText(/Read-only here/)).toBeInTheDocument()
    expect(screen.getByText('Director — Skyline Capital')).toBeInTheDocument()
    await user.click(screen.getAllByRole('button', { name: 'Open →' })[1])
    expect(navigate).toHaveBeenCalledWith('/companies/e2')
  })

  it('edits a person field and PATCHes only what changed', async () => {
    const user = userEvent.setup()
    renderPage()
    // Identity documents carry their own Edit buttons now — scope to the card.
    const card = (await screen.findByText('Personal Information')).closest('.card')
    await user.click(within(card).getByRole('button', { name: 'Edit' }))

    const occupation = screen.getByLabelText('Occupation')
    await user.type(occupation, 'Company Director')
    await user.click(within(card).getByRole('button', { name: 'Save' }))

    await waitFor(() => {
      expect(api.patch).toHaveBeenCalledWith('/persons/p1', { occupation: 'Company Director' })
    })
  })

  it('locks the email and phone boxes for a Mask Contact user', async () => {
    // The API sent `j***@x.com`; a box inviting them to type over an address
    // they cannot see is the wrong control (migration 069).
    auth = { ...auth, maskContact: true }
    const user = userEvent.setup()
    renderPage()
    const card = (await screen.findByText('Personal Information')).closest('.card')
    await user.click(within(card).getByRole('button', { name: 'Edit' }))

    const email = screen.getByLabelText('Email Address')
    expect(email).toBeDisabled()
    expect(email).toHaveAccessibleDescription(/Masked for your account/)
    expect(screen.getByLabelText('Phone')).toBeDisabled()
    // Everything else is still editable.
    expect(screen.getByLabelText('Occupation')).toBeEnabled()
  })

  it('leaves the email box editable for everyone else', async () => {
    const user = userEvent.setup()
    renderPage()
    const card = (await screen.findByText('Personal Information')).closest('.card')
    await user.click(within(card).getByRole('button', { name: 'Edit' }))
    expect(screen.getByLabelText('Email Address')).toBeEnabled()
  })

  it('renders an error state when the fetch fails', async () => {
    api.get.mockRejectedValue(new Error('boom'))
    renderPage()
    expect(await screen.findByText(/Failed to load person: boom/)).toBeInTheDocument()
  })
})

/**
 * Block 6 — the Natural Person Registry, in NAR1's own words.
 *
 * The labels are not cosmetic. "Given Names" and CR's "Other Names" are the
 * same field, and an operator reading the form and the screen side by side
 * had no way to know that.
 */
// PRD §8 test 11 (nd2-change-requests): the checkbox saves a real boolean, and
// the read-only line says it in words when set.
describe('PersonProfilePage — hide email on forms', () => {
  const openEdit = async user => {
    const card = (await screen.findByText('Personal Information')).closest('.card')
    await user.click(within(card).getByRole('button', { name: 'Edit' }))
    return card
  }

  it('shows "Email hidden on forms" read-only only when the flag is set', async () => {
    mockGet({ ...PERSON, hide_email_on_forms: true })
    renderPage()
    await screen.findByText('Personal Information')
    expect(screen.getByText('Email hidden on forms')).toBeInTheDocument()
  })

  it('says nothing about it for a person whose email is printed', async () => {
    mockGet({ ...PERSON, hide_email_on_forms: false })
    renderPage()
    await screen.findByText('Personal Information')
    expect(screen.queryByText('Email hidden on forms')).not.toBeInTheDocument()
  })

  it('ticking it PATCHes the real boolean true, and only that', async () => {
    const user = userEvent.setup()
    mockGet({ ...PERSON, hide_email_on_forms: false })
    renderPage()
    const card = await openEdit(user)
    await user.click(screen.getByLabelText('Do not print this email on forms (NAR1, ND2A, ND2B)'))
    await user.click(within(card).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith(
      '/persons/p1', { hide_email_on_forms: true }))
    expect(api.patch.mock.calls[0][1].hide_email_on_forms).toBe(true)
  })

  it('unticking it PATCHes the boolean false rather than dropping it', async () => {
    const user = userEvent.setup()
    mockGet({ ...PERSON, hide_email_on_forms: true })
    renderPage()
    const card = await openEdit(user)
    const box = screen.getByLabelText(/Do not print this email on forms/)
    expect(box).toBeChecked()
    await user.click(box)
    await user.click(within(card).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith(
      '/persons/p1', { hide_email_on_forms: false }))
  })

  it('sends nothing when the box is left as it was, even if the API omits the field', async () => {
    const user = userEvent.setup()
    renderPage()
    const card = await openEdit(user)
    await user.click(within(card).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(screen.queryByLabelText('Full Name')).toBeNull())
    expect(api.patch).not.toHaveBeenCalled()
  })
})

describe('PersonProfilePage — the CR form fields', () => {
  const openEdit = async (user) => {
    await screen.findByText('Personal Information')
    const card = screen.getByText('Personal Information').closest('.card')
    await user.click(within(card).getByRole('button', { name: 'Edit' }))
    return card
  }

  // -- Removals (D3) -------------------------------------------------------

  it('no longer shows Marital Status anywhere (B11)', async () => {
    const user = userEvent.setup()
    renderPage()
    await screen.findByText('Personal Information')

    expect(screen.queryByText('Marital Status')).not.toBeInTheDocument()
    await openEdit(user)
    expect(screen.queryByLabelText('Marital Status')).not.toBeInTheDocument()
  })

  it('no longer shows Place of Issue (B15)', async () => {
    renderPage()
    await screen.findByText('Personal Information')

    expect(screen.queryByText('Place of Issue')).not.toBeInTheDocument()
    expect(screen.queryByText('Hong Kong')).not.toBeInTheDocument()
  })

  // -- Labels (B12, B13, §10.5) --------------------------------------------

  it('shows a date of death only for someone who has one, and edits it like any field', async () => {
    // Levi 2026-10-18: a Deceased cessation writes it here once filed.
    const user = userEvent.setup()
    const { unmount } = renderPage()
    await screen.findByText('Personal Information')
    expect(screen.queryByText('Date of Death')).not.toBeInTheDocument()
    const card = screen.getByText('Personal Information').closest('.card')
    await user.click(within(card).getByRole('button', { name: 'Edit' }))
    expect(screen.getByLabelText('Date of Death')).toBeInTheDocument()
    unmount()
    mockGet({ ...PERSON, date_of_death: '2026-09-20' })
    renderPage()
    await screen.findByText('Personal Information')
    expect(screen.getByText('Date of Death')).toBeInTheDocument()
  })

  it('names the fields as NAR1 names them', async () => {
    renderPage()
    await screen.findByText('Personal Information')

    expect(screen.getByText('Name in English (Other Names)')).toBeInTheDocument()
    expect(screen.getByText('Name in English (Surname)')).toBeInTheDocument()
    expect(screen.getByText('Name in Chinese')).toBeInTheDocument()
    expect(screen.getByText('Email Address')).toBeInTheDocument()
    // and the Viewpoint wording is gone
    expect(screen.queryByText('Given Names')).not.toBeInTheDocument()
    expect(screen.queryByText('Former Name')).not.toBeInTheDocument()
  })

  it('shows previous names in both scripts (B12)', async () => {
    renderPage()
    await screen.findByText('Personal Information')

    expect(screen.getByText('Previous Names (English)')).toBeInTheDocument()
    expect(screen.getByText('Previous Names (Chinese)')).toBeInTheDocument()
    expect(screen.getByText('約翰史密')).toBeInTheDocument()
  })

  it('shows alias in both scripts (B12)', async () => {
    // A previous name and an alias are DIFFERENT facts. The ETL used to write
    // `former_name = FormerName or Aliases`, which filed a person's current
    // alias as a name they had abandoned.
    renderPage()
    await screen.findByText('Personal Information')

    expect(screen.getByText('Alias (English)')).toBeInTheDocument()
    expect(screen.getByText('Alias (Chinese)')).toBeInTheDocument()
    expect(screen.getByText('Johnny')).toBeInTheDocument()
    expect(screen.getByText('阿John')).toBeInTheDocument()
  })

  it('saves the new name fields', async () => {
    const user = userEvent.setup()
    renderPage()
    await openEdit(user)

    await user.clear(screen.getByLabelText('Alias (English)'))
    await user.type(screen.getByLabelText('Alias (English)'), 'JD')
    await user.click(screen.getByRole('button', { name: 'Save' }))

    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith('/persons/p1', { alias_en: 'JD' }))
  })

  // -- Identity documents (B14) --------------------------------------------

  it('lets an identity document be edited', async () => {
    // Brian annotated the Edit button on this card. Until Block 4 there was
    // no write endpoint at all, so the checksum had nowhere to apply.
    const user = userEvent.setup()
    renderPage()
    const card = (await screen.findByText(/Identity Documents/)).closest('.card')

    await user.click(within(card).getAllByRole('button', { name: 'Edit' })[0])
    await user.clear(screen.getByLabelText(/^ID Number/))
    await user.type(screen.getByLabelText(/^ID Number/), 'AB987654(3)')
    await user.click(within(card).getByRole('button', { name: 'Save' }))

    await waitFor(() => expect(api.patch).toHaveBeenCalledWith(
      '/persons/p1/identity-documents/i1',
      expect.objectContaining({ id_number: 'AB987654(3)' })))
  })

  it('refuses to save an HKID whose check digit is wrong', async () => {
    const user = userEvent.setup()
    renderPage()
    const card = (await screen.findByText(/Identity Documents/)).closest('.card')
    await user.click(within(card).getAllByRole('button', { name: 'Edit' })[0])

    await user.clear(screen.getByLabelText(/^ID Number/))
    await user.type(screen.getByLabelText(/^ID Number/), 'Z351007(9)')

    expect(within(card).getByRole('button', { name: 'Save' })).toBeDisabled()
    expect(screen.getByText(/check digit does not match/)).toBeInTheDocument()
    expect(api.patch).not.toHaveBeenCalled()
  })

  it('points a mistyped Mainland ID at the document type, not the number', async () => {
    // 29 of the 30 unparseable rows are 18-digit Mainland China IDs filed as
    // HKID. Telling someone to fix the number would have them retype a
    // correct value until they gave up.
    const user = userEvent.setup()
    renderPage()
    const card = (await screen.findByText(/Identity Documents/)).closest('.card')
    await user.click(within(card).getAllByRole('button', { name: 'Edit' })[0])

    await user.clear(screen.getByLabelText(/^ID Number/))
    await user.type(screen.getByLabelText(/^ID Number/), '440782198611028063')

    expect(screen.getByText(/change the document type/)).toBeInTheDocument()
  })

  it('does not checksum a passport, because there is nothing to checksum', async () => {
    const user = userEvent.setup()
    renderPage()
    const card = (await screen.findByText(/Identity Documents/)).closest('.card')

    await user.click(within(card).getAllByRole('button', { name: 'Edit' })[1])
    await user.clear(screen.getByLabelText(/^ID Number/))
    await user.type(screen.getByLabelText(/^ID Number/), 'Z351007')

    expect(within(card).getByRole('button', { name: 'Save' })).toBeEnabled()
  })

  it('does not offer Place of Issue in the identity document editor', async () => {
    const user = userEvent.setup()
    renderPage()
    const card = (await screen.findByText(/Identity Documents/)).closest('.card')

    await user.click(within(card).getAllByRole('button', { name: 'Edit' })[0])

    expect(screen.queryByLabelText('Place of Issue')).not.toBeInTheDocument()
  })

  it('flags a stored HKID that would fail, without freezing the record', async () => {
    // D4 grandfathering: 31 real rows are in this state. They are shown so
    // somebody fixes them, and every other field on the record stays editable.
    mockGet({
      ...PERSON,
      identity_documents: [{ id: 'i1', id_type: 'hkid',
                             id_number: '440782198611028063', is_primary: true }],
    })
    renderPage()
    const card = (await screen.findByText(/Identity Documents/)).closest('.card')

    expect(within(card).getByText(/change the document type/)).toBeInTheDocument()
    expect(within(card).getAllByRole('button', { name: 'Edit' })[0]).toBeEnabled()
  })

  // -- Highlighting (§5.3) --------------------------------------------------

  it('marks a person field longer than CR accepts', async () => {
    mockGet({ ...PERSON, surname: 'S'.repeat(60) })
    renderPage()
    await screen.findByText('Personal Information')

    expect(await screen.findByText(/60 characters/)).toBeInTheDocument()
  })

  it('marks a mandatory field CR requires and nobody filled in', async () => {
    mockGet({ ...PERSON, surname: '' })
    renderPage()
    await screen.findByText('Personal Information')

    expect(await screen.findByText(/requires this on the return/)).toBeInTheDocument()
  })

  it('says nothing about an empty field CR does not require', async () => {
    mockGet({ ...PERSON, alias_en: null, alias_zh: null })
    renderPage()
    await screen.findByText('Personal Information')

    expect(screen.queryByText(/requires this on the return/)).not.toBeInTheDocument()
  })
})

/**
 * Document sections (Levi 2026-09-04, migration 036).
 *
 * "The upload document button on the top right is not prominent. You should
 * have it inside the identity documents section... if there are other big
 * category documents such as proof of address then it should warrant its own
 * section... If there are no documents the section should still be there but
 * empty, and there should still be a button to add document to that section."
 */
describe('PersonProfilePage — document sections', () => {
  it('renders Identity Documents, then one KYC & AML bucket', async () => {
    renderPage()
    await screen.findByText('Documents')

    expect(screen.getByText(/Identity Documents/)).toBeInTheDocument()
    const kyc = bucket('KYC & AML')
    expect(within(kyc).getByText(/Nothing here yet/)).toBeInTheDocument()
    expect(within(kyc).getByRole('button', { name: /Upload/ })).toBeInTheDocument()
    // The typed sections are gone, and so is the empty fallback.
    expect(screen.queryByText('Proof of Address')).toBeNull()
    expect(screen.queryByRole('region', { name: /^Other Documents/ })).toBeNull()
  })

  it('drops the page-header Upload button in favour of per-section ones', async () => {
    // One button in the header offered every document type at once from a place
    // that named no section — which is how a passport got filed as an
    // "Identity Document Scan".
    renderPage()
    await screen.findByText(/Identity Documents/)

    const header = document.querySelector('.pg-hdr')
    expect(within(header).queryByRole('button', { name: /Upload/ })).toBeNull()
  })

  it('names the identity section button for what it actually does', async () => {
    renderPage()
    const card = (await screen.findByText(/Identity Documents/)).closest('.card')
    expect(within(card).getByRole('button', { name: 'Add Identity Document' }))
      .toBeInTheDocument()
  })

  it('opens the identity dialog scoped to the identity types', async () => {
    const user = userEvent.setup()
    renderPage()
    const card = (await screen.findByText(/Identity Documents/)).closest('.card')

    await user.click(within(card).getByRole('button', { name: 'Add Identity Document' }))
    const dialog = await screen.findByRole('dialog', { name: 'Identity Document' })
    expect(within(dialog).getByRole('option', { name: 'Passport' })).toBeInTheDocument()
    // A Utility Bill is not an identity document and is not offered here.
    expect(within(dialog).queryByRole('option', { name: 'Utility Bill' })).toBeNull()
  })

  it('uploads picked files straight into KYC & AML, with no type to choose', async () => {
    const user = userEvent.setup()
    api.upload.mockResolvedValue({ ...KYC_DOC, id: 'd20', file_name: 'aml.pdf', tags: [] })
    renderPage()
    await screen.findByText('Documents')

    const input = within(bucket('KYC & AML')).getByLabelText('Choose files for KYC & AML')
    await user.upload(input, new File(['%PDF'], 'aml.pdf', { type: 'application/pdf' }))

    await waitFor(() => expect(api.upload).toHaveBeenCalledTimes(1))
    const [path, form] = api.upload.mock.calls[0]
    expect(path).toBe('/persons/p1/documents')
    expect(form.get('bucket')).toBe('kyc')
    expect(form.get('document_type_code')).toBeNull()
    expect(await within(bucket('KYC & AML')).findByText('aml.pdf')).toBeInTheDocument()
  })

  it('says "unavailable", not "none", when the sections cannot be loaded', async () => {
    // An empty list is indistinguishable from a failed fetch, and a screen that
    // treats them the same renders a director as holding no identity documents
    // because a lookup call timed out.
    api.get.mockImplementation(url => {
      if (url === '/lookups') return Promise.resolve(LOOKUPS)
      if (url === '/form-contract') return Promise.resolve(CONTRACT)
      if (url.startsWith('/documents/sections')) return Promise.reject(new Error('gateway'))
      return Promise.resolve(PERSON)
    })
    renderPage()
    await screen.findByText('Personal Information')

    expect(await screen.findByText(/not because there\s+are none/)).toBeInTheDocument()
    expect(screen.queryByText(/No identity documents on file/)).toBeNull()
  })
})

/** Levi 2026-09-04, points 3 and 5. */
describe('PersonProfilePage — the identity card and the history', () => {
  it('no longer shows a Renewal Reminder (nobody asked for it)', async () => {
    const user = userEvent.setup()
    renderPage()
    const card = (await screen.findByText(/Identity Documents/)).closest('.card')

    expect(screen.queryByText('Renewal Reminder')).not.toBeInTheDocument()
    await user.click(within(card).getAllByRole('button', { name: 'Edit' })[0])
    expect(screen.queryByLabelText(/Renewal Reminder/)).not.toBeInTheDocument()
  })

  it('names the identity document by type rather than shouting the code', async () => {
    renderPage()
    const card = (await screen.findByText(/Identity Documents/)).closest('.card')

    expect(within(card).getByText('Hong Kong Identity Card')).toBeInTheDocument()
    expect(within(card).getByText('Passport')).toBeInTheDocument()
  })

  it('offers an HKID no expiry date, because a Hong Kong ID card has none', async () => {
    const user = userEvent.setup()
    renderPage()
    const card = (await screen.findByText(/Identity Documents/)).closest('.card')

    await user.click(within(card).getAllByRole('button', { name: 'Edit' })[0])
    expect(screen.queryByLabelText('Expiry Date')).not.toBeInTheDocument()
  })

  it('still shows a stored value the type does not carry, rather than hiding it', async () => {
    // Viewpoint HKID rows carry an issuing country CR has no box for. Dropping
    // it from the screen would be quietly discarding data the operator can
    // still see in the source system.
    renderPage()
    const card = (await screen.findByText(/Identity Documents/)).closest('.card')
    expect(within(card).getAllByText('Issuing Country/Region').length).toBe(2)
  })

  it('links straight to the scan attached to an identity document', async () => {
    mockGet({
      ...PERSON,
      identity_documents: [{ id: 'i1', id_type: 'passport', id_number: '987654321',
                             issuing_country: 'GB', scan_document_id: 'doc-9' }],
    })
    renderPage()
    const card = (await screen.findByText(/Identity Documents/)).closest('.card')
    expect(within(card).getByRole('button', { name: 'Download scan' })).toBeInTheDocument()
  })

  it('offers no scan download where there is no scan', async () => {
    renderPage()
    const card = (await screen.findByText(/Identity Documents/)).closest('.card')
    expect(within(card).queryByRole('button', { name: 'Download scan' })).toBeNull()
  })

  // -- The primary document (Levi 2026-09-04) ------------------------------
  //
  // "if there is only one identity document then that identity document is the
  // primary document by default. if there is a second one then the user can
  // choose which is the primary one".

  it('offers no primary choice when there is only one document', async () => {
    mockGet({
      ...PERSON,
      identity_documents: [{ id: 'i1', id_type: 'hkid', id_number: 'A123456(3)',
                             is_primary: false }],
    })
    renderPage()
    const card = (await screen.findByText(/Identity Documents/)).closest('.card')

    // It IS the primary one — there is nothing else it could be — so the pill
    // shows and the button that could not change anything does not.
    expect(within(card).getByText('PRIMARY')).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Make primary' })).toBeNull()
  })

  it('lets the operator choose between two, and promotes the one they pick', async () => {
    const user = userEvent.setup()
    renderPage()
    const card = (await screen.findByText(/Identity Documents/)).closest('.card')

    // PERSON's HKID is flagged primary; the passport is the one on offer.
    const promote = within(card).getAllByRole('button', { name: 'Make primary' })
    expect(promote).toHaveLength(1)
    await user.click(promote[0])

    await waitFor(() => expect(api.patch).toHaveBeenCalledWith(
      '/persons/p1/identity-documents/i2', { is_primary: true }))
  })

  it('marks the document the SYSTEM quotes, not just the flagged column', async () => {
    // 483 of DEV's HKID rows carry no primary flag at all, and the registry
    // still quotes the oldest. A screen showing no primary would disagree with
    // the Identity column beside it.
    mockGet({
      ...PERSON,
      identity_documents: [
        { id: 'i1', id_type: 'hkid', id_number: 'A123456(3)', is_primary: false,
          created_at: '2024-01-01' },
        { id: 'i2', id_type: 'passport', id_number: '987654321', is_primary: false,
          issuing_country: 'GB', created_at: '2025-01-01' },
      ],
    })
    renderPage()
    const card = (await screen.findByText(/Identity Documents/)).closest('.card')

    expect(within(card).getAllByText('PRIMARY')).toHaveLength(1)
    const hkidCard = within(card).getByText('Hong Kong Identity Card').closest('.id-doc-group')
    expect(within(hkidCard).getByText('PRIMARY')).toBeInTheDocument()
  })

  // -- Removing (Levi 2026-09-04) -------------------------------------------

  it('removes an identity document, naming what goes and what stays', async () => {
    const user = userEvent.setup()
    api.del.mockResolvedValue({ deleted: true })
    renderPage()
    const card = (await screen.findByText(/Identity Documents/)).closest('.card')

    await user.click(within(card).getAllByRole('button', { name: 'Remove' })[0])
    const dialog = await screen.findByRole('alertdialog', { name: 'Remove identity document' })
    expect(within(dialog).getByText(/A123456\(3\)/)).toBeInTheDocument()
    expect(within(dialog).getByText(/recorded in the audit trail/)).toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(api.del).toHaveBeenCalledWith(
      '/persons/p1/identity-documents/i1'))
  })

  it('does not remove anything until the dialog is confirmed', async () => {
    const user = userEvent.setup()
    renderPage()
    const card = (await screen.findByText(/Identity Documents/)).closest('.card')

    await user.click(within(card).getAllByRole('button', { name: 'Remove' })[0])
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }))

    expect(api.del).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('downloads and removes an uploaded document from its bucket', async () => {
    const user = userEvent.setup()
    api.del.mockResolvedValue({})
    mockGet({ ...PERSON, documents: [KYC_DOC] })
    renderPage()
    await screen.findByText('Documents')
    const kyc = bucket('KYC & AML')

    expect(within(kyc).getByRole('button', { name: 'Download clp.pdf' })).toBeInTheDocument()
    expect(within(kyc).getByText('Address Proof')).toBeInTheDocument()
    await user.click(within(kyc).getByRole('button', { name: 'Remove clp.pdf' }))

    const dialog = await screen.findByRole('alertdialog', { name: 'Remove document' })
    expect(within(dialog).getByText(/recorded in the audit trail/)).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }))

    await waitFor(() => expect(api.del).toHaveBeenCalledWith('/documents/d10'))
  })

  it('does not list a removed document', async () => {
    mockGet({ ...PERSON, documents: [{ ...KYC_DOC, status: 'deleted', file_name: 'wrong.pdf' }] })
    renderPage()
    await screen.findByText('Documents')
    expect(screen.queryByText('wrong.pdf')).toBeNull()
  })

  it('shows the upload date quietly, and the exact time on hover', async () => {
    mockGet({ ...PERSON, documents: [{ ...KYC_DOC, uploaded_at: '2026-06-04T09:30:00Z' }] })
    renderPage()
    await screen.findByText('Documents')
    const date = within(bucket('KYC & AML')).getByText('04 Jun 2026')
    // Hong Kong wall-clock: 09:30 UTC is 17:30 the same day in HK.
    expect(date.getAttribute('title')).toMatch(/17:30/)
  })
})

/**
 * The tester role on a person: `persons:read` + `persons:write`, and no
 * `documents` module at all (Levi 2026-09-04 — "I should be able to
 * edit/create and save person profile").
 *
 * The point of this block is that the two are asked SEPARATELY. A person's own
 * fields and their identity RECORDS are `persons:write` — an identity document
 * is part of the person, not an upload, and `POST
 * /persons/{id}/identity-documents` is gated accordingly. A file filed under
 * Proof of Address is the `documents` module, which this role does not hold.
 */
describe('PersonProfilePage — the tester role (persons read+write)', () => {
  const holding = (...perms) => (module, permission) =>
    perms.includes(`${module}:${permission}`)

  beforeEach(() => {
    auth = {
      isSuperAdmin: false,
      hasPermission: holding('companies:read', 'persons:read', 'persons:write'),
      profile: { display_name: 'Tester', role_name: 'tester' },
    }
  })

  it('shows no read-only banner — this role CAN edit a person', async () => {
    renderPage()
    await screen.findByText('Personal Information')

    // Scoped to the permission banner: "Appointments & Roles" carries its own
    // "Read-only here" note about where roles are edited, which is a different
    // statement and stays whatever the permissions are.
    expect(screen.queryAllByRole('note')
      .filter(n => /persons \(write\)/.test(n.textContent))).toHaveLength(0)
  })

  it('lets them edit and save the person', async () => {
    const user = userEvent.setup()
    renderPage()
    const card = (await screen.findByText('Personal Information')).closest('.card')

    const edit = within(card).getByRole('button', { name: /^Edit$/ })
    expect(edit).toBeEnabled()
    await user.click(edit)
    expect(within(card).getByRole('button', { name: /^Save$/ })).toBeInTheDocument()
  })

  it('lets them add and edit an identity document', async () => {
    // `persons:write`, NOT `documents:write` — the record is part of the
    // person even when it carries a scan.
    renderPage()
    await screen.findByText(/Identity Documents/)
    const card = sectionCard('Identity Documents')

    expect(within(card).getByRole('button', { name: /Add Identity Document/ }))
      .toBeEnabled()
    for (const b of within(card).getAllByRole('button', { name: /^Edit$|^Remove$/ })) {
      expect(b).toBeEnabled()
    }
  })

  // REVERSED (Levi 2026-09-07, migration 040). This asserted that the same
  // role could add a director's PASSPORT RECORD and yet not file the proof of
  // address underneath it, because documents were a separate grant. Nobody
  // wanted that distinction: a person's papers now follow the person.
  it('can file a person\'s other documents too, not just identity records', async () => {
    renderPage()
    await screen.findByText('Documents')
    const kyc = bucket('KYC & AML')

    expect(within(kyc).getByRole('button', { name: /Upload/ })).toBeEnabled()
    expect(within(kyc).getByText(/Nothing here yet/)).toBeInTheDocument()
  })
})

describe('PersonProfilePage — a persons:read-only role', () => {
  const holding = (...perms) => (module, permission) =>
    perms.includes(`${module}:${permission}`)

  beforeEach(() => {
    auth = {
      isSuperAdmin: false,
      hasPermission: holding('persons:read'),
      profile: { display_name: 'Reader', role_name: 'reader' },
    }
  })

  it('says once, at the top, that the screen is read-only', async () => {
    renderPage()
    await screen.findByText('Personal Information')

    const note = screen.getAllByRole('note')
      .find(n => /Read-only/.test(n.textContent))
    expect(note).toBeTruthy()
    expect(note).toHaveTextContent('persons (write)')
  })

  it('still shows the person', async () => {
    renderPage()
    expect(await screen.findByText('Personal Information')).toBeInTheDocument()
    expect(screen.getByText('British (BNO)')).toBeInTheDocument()
  })

  it('renders no Edit at all', async () => {
    renderPage()
    const card = (await screen.findByText('Personal Information')).closest('.card')

    expect(within(card).queryByRole('button', { name: /^Edit$/ }))
      .not.toBeInTheDocument()
  })

  it('renders no identity-document action, but still lists the documents', async () => {
    renderPage()
    await screen.findByText(/Identity Documents/)
    const card = sectionCard('Identity Documents')

    expect(within(card).queryByRole('button', { name: /Add Identity Document/ }))
      .not.toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: /^Edit$/ })).not.toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: /^Remove$/ })).not.toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: /Make primary/ }))
      .not.toBeInTheDocument()
    // The reading half survives: CR files every director by an identity
    // number, so which ones are on record is the point of the card.
    expect(within(card).getAllByText(/Hong Kong Identity Card|Passport/).length)
      .toBeGreaterThan(0)
  })

  it('DOWNLOADS a filed document on persons:read, but cannot change it', async () => {
    // Reversed with the module (migration 040): reading the person is reading
    // what is filed against them. The write half is still withheld, which is
    // the line that was ever worth drawing.
    //
    // It replaces a `Download scan` assertion that could not fail: no identity
    // document in this file's fixture carries a `scan_document_id`, so that
    // button was absent for every role and the test proved nothing about
    // permissions. A KYC & AML file is what this test downloads instead.
    mockGet({ ...PERSON, documents: [KYC_DOC] })
    renderPage()
    await screen.findByText('Documents')
    const card = bucket('KYC & AML')

    expect(within(card).getByRole('button', { name: 'Download clp.pdf' })).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: /Upload/ })).not.toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: /^Remove/ })).not.toBeInTheDocument()
    expect(within(card).queryByRole('textbox')).not.toBeInTheDocument()
  })
})

describe('PersonProfilePage — soft delete (migration 049)', () => {
  const only = (...perms) => (module, permission) =>
    perms.includes(`${module}:${permission}`)
  const DELETED = {
    ...PERSON, deleted_at: '2026-09-20T02:00:00Z',
    deleted_by_name: 'Levi Z.', deleted_reason: 'created by mistake',
  }

  it('offers Delete only to a role holding persons:delete', async () => {
    auth = { ...auth, hasPermission: only('persons:read', 'persons:write', 'companies:delete') }
    renderPage()
    await screen.findByText('Personal Information')
    expect(screen.queryByRole('button', { name: 'Delete person' })).not.toBeInTheDocument()
  })

  it('asks the server what blocks it before asking why', async () => {
    const base = api.get.getMockImplementation()
    api.get.mockImplementation(u => (u === '/persons/p1/deletion-check'
      ? Promise.resolve({
        can_delete: false, cases: [],
        links: [{ company_id: 'e1', company_name: 'Skyline Capital',
                  br_number: '2100031', roles: ['Director'] }] })
      : base(u)))
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByRole('button', { name: 'Delete person' }))
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete person' })
    expect(await within(dialog).findByRole('link', { name: 'Skyline Capital' }))
      .toHaveAttribute('href', '/companies/e1')
    expect(within(dialog).queryByRole('button', { name: 'Delete person' }))
      .not.toBeInTheDocument()
  })

  it('shows a deleted person read-only, with Restore', async () => {
    mockGet(DELETED)
    renderPage()
    await screen.findByText('This person has been deleted.')
    expect(screen.getByText('created by mistake')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Restore person' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete person' })).not.toBeInTheDocument()
  })

  it('says "not available" for a 404, with the way back', async () => {
    const base = api.get.getMockImplementation()
    api.get.mockImplementation(u => (u === '/persons/p1'
      ? Promise.reject(Object.assign(new Error('Person not found'), { status: 404 }))
      : base(u)))
    renderPage()
    expect(await screen.findByText('This person is not available')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Back to Natural Person Registry' }))
      .toHaveAttribute('href', '/persons')
  })
})

describe('PersonProfilePage — identification and addresses by company (Levi 2026-10-05)', () => {
  it('shows one Addresses card, and each identity document names its companies', async () => {
    // Levi 2026-10-17: "keep the design as simple as possible ... make sure the
    // profile page is not bloated". One card for both kinds of address; a
    // document's companies on the Identity Documents card it already lives on.
    renderPage()
    const card = await screen.findByRole('region', { name: 'Addresses' })
    const res = within(card).getByRole('region', { name: 'Residential addresses' })
    expect(within(res).getByText('Flat 3B, Mid-Levels, HK')).toBeInTheDocument()
    expect(within(res).getByText('Default')).toBeInTheDocument()
    expect(within(res).getByText('Skyline Capital')).toBeInTheDocument()
    expect(within(card).getByRole('region', { name: 'Correspondence addresses' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Identification by company' })).not.toBeInTheDocument()
    const hkid = sectionCard('Identity Documents')
    expect(within(hkid).getByText('Filed for')).toBeInTheDocument()
    expect(within(hkid).getByText('Skyline Capital')).toBeInTheDocument()
    // Personal Information no longer repeats the residential address.
    expect(screen.queryByText('Residential Address')).not.toBeInTheDocument()
  })
})

// migration 067 (Levi 2026-11-28): correspondence by default, residential on request.
describe('PersonProfilePage — address shown on forms', () => {
  const openEdit = async user => {
    const card = (await screen.findByText('Personal Information')).closest('.card')
    await user.click(within(card).getByRole('button', { name: 'Edit' }))
    return card
  }

  it('reads as the correspondence address when the API omits the field', async () => {
    renderPage()
    await screen.findByText('Personal Information')
    expect(screen.getByText('Address shown on forms')).toBeInTheDocument()
    expect(screen.getByText(/Correspondence address \(residential if none on record\)/))
      .toBeInTheDocument()
  })

  it('choosing residential PATCHes it, and only it', async () => {
    const user = userEvent.setup()
    mockGet({ ...PERSON, address_on_forms: 'correspondence' })
    renderPage()
    const card = await openEdit(user)
    await user.selectOptions(screen.getByLabelText('Address shown on forms (NAR1, ND2A, ND2B)'),
      'residential')
    await user.click(within(card).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith(
      '/persons/p1', { address_on_forms: 'residential' }))
  })

  it('sends nothing for it when left at the default the API did not send', async () => {
    const user = userEvent.setup()
    renderPage()
    const card = await openEdit(user)
    await user.type(screen.getByLabelText('Occupation'), 'x')
    await user.click(within(card).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(api.patch).toHaveBeenCalled())
    expect(api.patch.mock.calls[0][1]).not.toHaveProperty('address_on_forms')
  })
})

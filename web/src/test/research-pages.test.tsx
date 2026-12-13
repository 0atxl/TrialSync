import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CohortAtlasPage } from '../pages/CohortAtlasPage'
import { RecruitmentOverviewPage } from '../pages/RecruitmentOverviewPage'
import { EligibilityRagPage } from '../pages/EligibilityRagPage'

vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ token: 'token' }) }))
vi.mock('../components/CohortGraph', () => ({
  CohortGraph: ({ mode, nodes, edges, expanded, onToggleExpanded, onPreview }: { mode: string; nodes: Array<{ id: string; label: string }>; edges: unknown[]; expanded: boolean; onToggleExpanded: () => void; onPreview?: (id: string) => Promise<unknown> }) => <div role="img" aria-label={mode === 'similarity' ? `Patient network containing ${nodes.length} records.` : `Atlas containing ${nodes.length} patient and reference records.`} data-edge-count={edges.length}>
    <button type="button" aria-label="Zoom in" />
    <button type="button" aria-label={expanded ? 'Exit expanded graph' : 'Expand graph'} onClick={onToggleExpanded} />
    {onPreview && nodes[0] && <button type="button" aria-label={`Preview ${nodes[0].label}`} onMouseEnter={() => { void onPreview(nodes[0].id) }} />}
  </div>,
}))

function json(value: unknown, status = 200) { return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } }) }
afterEach(() => vi.unstubAllGlobals())

const worklist = [
  { screening_id: 'screen-1', patient_name: 'Avery Brooks', trial_title: 'Respiratory follow-up', screening_date: '2026-08-01', workflow_status: 'not_started', next_action: 'start_follow_up', updated_at: '2026-08-01T10:00:00Z', estimate: null },
  { screening_id: 'screen-2', patient_name: 'Riley Chen', trial_title: 'Mobility study', screening_date: '2026-08-02', workflow_status: 'information_needed', next_action: 'review_day30', updated_at: '2026-08-02T10:00:00Z', estimate: null },
  { screening_id: 'screen-3', patient_name: 'Sam Rivera', trial_title: 'Support study', screening_date: '2026-08-03', workflow_status: 'ready', next_action: 'predict', updated_at: '2026-08-03T10:00:00Z', estimate: null },
  { screening_id: 'screen-4', patient_name: 'Jordan Lee', trial_title: 'Retention study', screening_date: '2026-08-04', workflow_status: 'predicted', next_action: 'view_prediction', updated_at: '2026-08-04T10:00:00Z', estimate: { probability: 0.64, threshold: 0.21, research_label: 'higher', horizon_day: 90, created_at: '2026-08-04T10:00:00Z' } },
]

const run = { run_id: 'r6-active', active: true, status: 'ready', contract_version: 'r6-v3', generated_at: '2026-08-20', screening_date: '2026-08-20', member_count: 750, trial_count: 20, pair_count: 15000, engine_version: 'engine-1', representations: {}, message: null }
const points = [
  { member_id: 'member-1', label: 'Participant 0001', date_of_birth: '1980-01-01', sex: 'female', conditions: ['asthma'], cluster_label: 'fact_cluster_0', is_noise: false, x: -1, y: 1 },
  { member_id: 'member-2', label: 'Participant 0002', date_of_birth: '1970-01-01', sex: 'male', conditions: ['hypertension'], cluster_label: null, is_noise: true, x: 1, y: -1 },
]
const clusters = { run_id: run.run_id, representation: 'patient_fact', representation_version: 'facts-v1', display_projection_only: true, distance_distribution: {}, selected_parameters: { eps: 0.6, min_samples: 10 }, selection_reason: 'bounded selection', cluster_count: 1, noise_fraction: 0.5, clusters: [{ label: 'fact_cluster_0', size: 1 }], points, condition_composition: [] }
const screening = { id: 'screen-1', patient_snapshot_id: 'snapshot-1', patient_snapshot: { external_id: 'patient-1', display_name: 'Avery Brooks' }, trial_version: { title: 'Respiratory follow-up' } }
const externalContext = { run_id: run.run_id, representation: 'patient_fact', representation_version: 'facts-v1', out_of_sample: true, association: { cluster_label: null, is_unassigned: true, eps: .6, nearest_core_member_id: null, nearest_core_distance: null, competing_labels: [], method: 'dbscan_core_radius_v1' }, projection: { x: .2, y: .4, display_only: true }, vector_checksum: 'checksum', unsupported_concepts: [], disclaimer: 'context' }
const externalSimilarity = { run_id: run.run_id, representation: 'patient_fact', representation_version: 'facts-v1', out_of_sample: true, query_vector_checksum: 'checksum', unsupported_concepts: [], index_metadata: { index_type: 'IndexFlatIP', vector_count: 750, dimension: 97 }, neighbors: [{ rank: 1, member_id: 'member-1', label: 'Participant 0001', cosine_similarity: .982, feature_differences: [] }], disclaimer: 'similarity' }

describe('population research pages', () => {
  it('keeps retrieval visible when Gemini is unavailable', async () => {
    const criterion = {
      trial_version_id: 'version-1', trial_id: 'trial-1', trial_title: 'Asthma study',
      registry_id: 'SYN-R7', criterion_id: 'criterion-1', kind: 'inclusion', order: 1,
      source_text: 'Adults with asthma', checksum: 'a'.repeat(64),
      index_version: 'r7-approved-criteria-v1', retrieval_score: 1.2,
    }
    const fetchMock = vi.fn((input: string, init?: RequestInit) => {
      if (input.endsWith('/patients')) return Promise.resolve(json([{
        id: 'patient-1', external_id: 'SYN-P1', display_name: 'Fictional Avery',
        date_of_birth: '1980-01-01', sex: 'female', facts: [], unsupported_details: [],
        consistency_issues: [], created_at: '2026-08-30T00:00:00Z', updated_at: '2026-08-30T00:00:00Z',
      }, {
        id: 'patient-2', display_name: 'Fictional Riley', facts: [],
      }]))
      if (input.endsWith('/eligibility-rag/match') && init?.method === 'POST') return Promise.resolve(json({
        id: 'run-1', patient_snapshot_id: 'snapshot-1', index_version: criterion.index_version,
        corpus_checksum: 'b'.repeat(64), retriever_version: 'r7-lexical-bm25-v2',
        candidates: [
          { rank: 1, trial_version_id: 'version-1', trial_id: 'trial-1', trial_title: 'Asthma study', registry_id: 'SYN-R7', retrieval_score: 1.2, matched_criteria: [criterion], criteria: [criterion] },
          { rank: 2, trial_version_id: 'version-2', trial_id: 'trial-2', trial_title: 'Asthma study B', registry_id: 'SYN-R7B', retrieval_score: 1.2, matched_criteria: [criterion], criteria: [criterion] },
        ],
        summaries: [{ trial_version_id: 'version-1', summary: 'Unvalidated prose must stay hidden.' }],
        citation_status: 'unavailable', provider: 'gemini_web_gateway', model: 'gemini-web',
        prompt_version: 'r7-grounded-summary-v2', provider_message: 'Geminicon cannot be reached. Start the standalone local gateway and try again.',
        created_at: '2026-08-30T00:00:00Z',
      }))
      throw new Error(`unexpected request ${input}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter initialEntries={['/research/eligibility']}><EligibilityRagPage /></MemoryRouter>)

    const heading = screen.getByRole('heading', { name: 'Trial discovery' })
    expect(heading.closest('header')).toHaveClass('page-heading', 'research-page-heading')
    expect(await screen.findByRole('option', { name: /Fictional Avery/ })).toBeInTheDocument()
    expect(fetchMock.mock.calls[0]?.[0]).not.toContain('/api/v1/api/v1')
    await userEvent.click(screen.getByRole('button', { name: 'Find relevant trials' }))
    expect(await screen.findByRole('heading', { name: 'Asthma study' })).toBeInTheDocument()
    expect(fetchMock.mock.calls[1]?.[0]).not.toContain('/api/v1/api/v1')
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({ patient_id: 'patient-1' })
    expect(screen.getByText(/Trial ranking is still available/)).toBeInTheDocument()
    expect(screen.getByText(/Screening determines the recorded eligibility result/i)).toBeInTheDocument()
    expect(screen.queryByText(/Gemini summaries are disabled/)).not.toBeInTheDocument()
    expect(screen.getByText(/Start the standalone local gateway/)).toBeInTheDocument()
    expect(screen.queryByText('Unvalidated prose must stay hidden.')).not.toBeInTheDocument()
    expect(screen.queryByText('SYN-P1')).not.toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: /Inclusion criterion 1/ })[0]).toHaveAttribute('href', '#criterion-criterion-1')
    expect(screen.getAllByText(/Adults with asthma/).length).toBeGreaterThan(0)
    for (const disclosure of screen.getAllByText('Technical details')) {
      expect(disclosure.closest('details')).not.toHaveAttribute('open')
    }
    const secondTrial = screen.getByRole('button', { name: /Asthma study B/ })
    await userEvent.click(secondTrial)
    expect(secondTrial).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('heading', { name: 'Asthma study B' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Asthma study' })).not.toBeInTheDocument()
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Patient' }), 'patient-2')
    expect(screen.queryByRole('heading', { name: 'Asthma study' })).not.toBeInTheDocument()
    expect(within(screen.getByLabelText('Selected patient context')).getByText('Fictional Riley')).toBeInTheDocument()
  })

  it.each([201, 503])('shows validated citations and handles screening launch (HTTP %s)', async (status) => {
    let completeScreening: (response: Response) => void = () => { throw new Error('Screening was not requested') }
    const criterion = {
      trial_version_id: 'version-1', trial_id: 'trial-1', trial_title: 'Asthma study',
      registry_id: 'SYN-R7', criterion_id: 'criterion-1', kind: 'inclusion', order: 1,
      source_text: 'Adults with asthma', checksum: 'a'.repeat(64), index_version: 'r7-approved-criteria-v1',
    }
    const fetchMock = vi.fn((input: string, init?: RequestInit) => {
      if (input.endsWith('/patients')) return Promise.resolve(json([{
        id: 'patient-1', display_name: 'Fictional Avery', facts: [],
      }]))
      if (input.endsWith('/eligibility-rag/match')) return Promise.resolve(json({
        id: 'run-1', candidates: [{ rank: 1, ...criterion, criteria: [criterion], matched_criteria: [criterion], retrieval_score: 1.2 }],
        citation_status: 'validated', provider: 'gemini_web_gateway',
        summaries: [{
          trial_version_id: 'version-1', summary: 'Asthma is recorded; confirm all criteria.',
          summary_criterion_ids: ['criterion-1'], model: 'gemini-web', prompt_version: 'r7-grounded-summary-v2',
          matched_items: [{ text: 'The asthma diagnosis is recorded.', criterion_ids: ['criterion-1'] }],
          conflicting_items: [], missing_information_items: [],
        }],
        created_at: '2026-08-30T00:00:00Z',
      }))
      if (input.endsWith('/runs/run-1/screen/version-1') && init?.method === 'POST') {
        return new Promise<Response>((resolve) => { completeScreening = resolve })
      }
      throw new Error(`unexpected request ${input}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter initialEntries={['/research/eligibility']}><Routes>
      <Route path="/research/eligibility" element={<EligibilityRagPage />} />
      <Route path="/screenings/canonical-screening" element={<h1>Recorded screening</h1>} />
    </Routes></MemoryRouter>)

    await screen.findByRole('option', { name: 'Fictional Avery' })
    await userEvent.click(screen.getByRole('button', { name: 'Find relevant trials' }))
    const summary = await screen.findByLabelText('Eligibility summary')
    expect(within(summary).getByText('The asthma diagnosis is recorded.')).toBeInTheDocument()
    expect(within(summary).getAllByRole('link', { name: 'Inclusion criterion 1' })[0]).toHaveAttribute('href', '#criterion-criterion-1')
    const criteria = screen.getByText('All trial criteria').closest('details')
    expect(criteria).not.toHaveAttribute('open')
    await userEvent.click(within(summary).getAllByRole('link', { name: 'Inclusion criterion 1' })[0])
    expect(criteria).toHaveAttribute('open')
    expect(document.getElementById('criterion-criterion-1')).toHaveFocus()
    await userEvent.click(screen.getByRole('button', { name: 'Run screening' }))
    expect(screen.getByRole('button', { name: 'Running screening…' })).toBeDisabled()
    expect(screen.getByRole('combobox', { name: 'Patient' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Find relevant trials' })).toBeDisabled()
    completeScreening(json(status === 201 ? { screening_id: 'canonical-screening' } : {}, status))
    if (status === 201) {
      expect(await screen.findByRole('heading', { name: 'Recorded screening' })).toBeInTheDocument()
    } else {
      expect(await screen.findByRole('alert')).toHaveTextContent('Screening could not be started')
      expect(screen.getByRole('heading', { name: 'Asthma study' })).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Run screening' })).toBeEnabled()
      expect(screen.getByRole('combobox', { name: 'Patient' })).toBeEnabled()
    }
  })

  it('recovers from a patient-loading error without showing a successful empty state', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ error: { message: 'Unavailable' } }, 503))
      .mockResolvedValueOnce(json([{ id: 'patient-1', display_name: 'Avery Brooks', facts: [] }]))
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter><EligibilityRagPage /></MemoryRouter>)
    expect(await screen.findByRole('alert')).toHaveTextContent('Patient records could not be loaded')
    expect(screen.queryByText('Add a patient to get started')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Retry loading patients' }))
    expect(await screen.findByRole('option', { name: 'Avery Brooks' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByText('Start with the patient record')).toBeInTheDocument()
  })

  it('gives an empty workspace a direct patient-entry action', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(json([]))))
    render(<MemoryRouter><EligibilityRagPage /></MemoryRouter>)
    expect(await screen.findByRole('heading', { name: 'Add a patient to get started' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Create or import a patient' })).toHaveAttribute('href', '/patients/new')
    expect(screen.queryByRole('button', { name: 'Find relevant trials' })).not.toBeInTheDocument()
  })

  it.each([200, 503])('distinguishes no matches from a discovery error (HTTP %s)', async (status) => {
    vi.stubGlobal('fetch', vi.fn((input: string) => Promise.resolve(input.endsWith('/patients')
      ? json([{ id: 'patient-1', display_name: 'Avery Brooks', facts: [] }])
      : json(status === 200 ? { id: 'run-1', candidates: [], summaries: null } : {}, status))))
    render(<MemoryRouter><EligibilityRagPage /></MemoryRouter>)
    await screen.findByRole('option', { name: 'Avery Brooks' })
    await userEvent.click(screen.getByRole('button', { name: 'Find relevant trials' }))
    if (status === 200) {
      expect(await screen.findByRole('heading', { name: 'No relevant trials found' })).toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    } else {
      expect(await screen.findByRole('alert')).toHaveTextContent('Relevant trials could not be found')
      expect(screen.queryByText('No relevant trials found')).not.toBeInTheDocument()
    }
  })

  it('filters the dropout worklist and deep-links each next action', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(json(worklist))))
    render(<MemoryRouter initialEntries={['/research/recruitment']}><RecruitmentOverviewPage /></MemoryRouter>)

    expect(await screen.findByText('Avery Brooks')).toBeInTheDocument()
    expect(screen.getByText('64.0%')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Start follow-up' })).toHaveAttribute('href', '/screenings/screen-1/dropout')
    await userEvent.click(screen.getByRole('button', { name: /Information needed 1/ }))
    expect(screen.getByText('Riley Chen')).toBeInTheDocument()
    expect(screen.queryByText('Avery Brooks')).not.toBeInTheDocument()
    expect(screen.queryByText(/separate from eligibility/i)).not.toBeInTheDocument()
    expect(screen.queryByText(/xgboost/i)).not.toBeInTheDocument()
  })

  it('renders the two-space Atlas and retrieves exact neighbors for a selected member', async () => {
    const fetchMock = vi.fn((input: string, init?: RequestInit) => {
      if (input.endsWith('/cohorts/runs')) return Promise.resolve(json({ status: 'ready', active_run_id: run.run_id, message: null, runs: [run] }))
      if (input.includes('/clusters?')) return Promise.resolve(json(clusters))
      if (input.includes('/members?')) return Promise.resolve(json({ run_id: run.run_id, representation: 'patient_fact', total: 750, offset: 0, limit: 50, members: points }))
      if (input.endsWith('/screenings')) return Promise.resolve(json([screening, { ...screening, id: 'screen-older', patient_snapshot_id: 'snapshot-older' }]))
      if (input.endsWith('/cohort-context')) return Promise.resolve(json(externalContext))
      if (input.endsWith('/members/member-1')) return Promise.resolve(json({ run_id: run.run_id, member_id: 'member-1', label: 'Participant 0001', date_of_birth: '1980-01-01', sex: 'female', conditions: ['asthma'], facts: [{ fact_type: 'observation', concept: 'hba1c', value: '5.5', unit: '%', assertion: 'present', effective_date: '2026-08-01' }], representations: { patient_fact: { cluster_label: 'fact_cluster_0', is_noise: false, x: -1, y: 1 }, screening_profile: { cluster_label: 'screening_cluster_0', is_noise: false, x: .5, y: .2 } } }))
      if (input.endsWith('/similarity/queries') && init?.method === 'POST') return Promise.resolve(json({ run_id: run.run_id, representation: 'patient_fact', query_member_id: 'member-1', index_metadata: { index_type: 'IndexFlatIP', vector_count: 750, dimension: 97 }, neighbors: [{ rank: 1, member_id: 'member-2', label: 'Participant 0002', cosine_similarity: .991, feature_differences: [{ feature: 'observation:hba1c:value', query_value: 5.5, neighbor_value: 5.7, absolute_difference: .2 }] }] }))
      throw new Error(`unexpected request ${input}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter initialEntries={['/research/cohorts']}><CohortAtlasPage /></MemoryRouter>)

    await screen.findByRole('img', { name: /Atlas containing 3 patient and reference records/ })
    const patientSearch = screen.getByRole('combobox', { name: 'Find a patient' })
    expect(patientSearch).toBeInTheDocument()
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    await userEvent.type(patientSearch, 'Participant')
    expect(within(screen.getByRole('listbox')).getAllByRole('option')).toHaveLength(2)
    await userEvent.clear(patientSearch)
    await userEvent.hover(screen.getByRole('button', { name: 'Preview Participant 0001' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([input]) => input.endsWith('/similarity/queries'))).toBe(true))
    await userEvent.click(screen.getByRole('button', { name: 'Zoom in' }))
    await userEvent.click(screen.getByRole('button', { name: 'Expand graph' }))
    expect(screen.getByLabelText('Expanded cohort graph')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Exit expanded graph' }))
    expect(screen.getAllByText('Group 1').length).toBeGreaterThan(0)
    await userEvent.click(screen.getByText('Browse reference records'))
    await userEvent.click(screen.getByRole('button', { name: 'Inspect Participant 0001' }))
    expect(await screen.findByRole('heading', { name: 'Nearest records' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: /Patient network containing 2 records/ })).toHaveAttribute('data-edge-count', '1')
    expect(screen.getByText('5.5 %')).toBeInTheDocument()
    expect(screen.queryByText('0.991')).not.toBeInTheDocument()
    expect(screen.queryByText('member-1')).not.toBeInTheDocument()
    expect(screen.getByText('Technical details').closest('details')).not.toHaveAttribute('open')
    expect(screen.queryByText(/Similar records do not establish eligibility/i)).not.toBeInTheDocument()
    expect(JSON.parse(String(fetchMock.mock.calls.find(([input]) => input.endsWith('/similarity/queries'))?.[1]?.body))).toMatchObject({ neighbor_count: 5 })
    await userEvent.click(screen.getByRole('button', { name: /^All patients$/ }))
    expect(screen.getByRole('heading', { name: 'Patient map' })).toBeInTheDocument()
    expect(screen.queryByText('5.5 %')).not.toBeInTheDocument()
  })

  it('deep-links a saved screening into its patient network', async () => {
    const fetchMock = vi.fn((input: string) => {
      if (input.endsWith('/cohorts/runs')) return Promise.resolve(json({ status: 'ready', active_run_id: run.run_id, message: null, runs: [run] }))
      if (input.includes('/clusters?')) return Promise.resolve(json(clusters))
      if (input.includes('/members?')) return Promise.resolve(json({ run_id: run.run_id, representation: 'patient_fact', total: 750, offset: 0, limit: 50, members: points }))
      if (input.endsWith('/screenings')) return Promise.resolve(json([screening]))
      if (input.endsWith('/cohort-context')) return Promise.resolve(json(externalContext))
      if (input.endsWith('/similarity')) return Promise.resolve(json(externalSimilarity))
      if (input.endsWith('/screenings/screen-1')) return Promise.resolve(json(screening))
      throw new Error(`unexpected request ${input}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter initialEntries={['/research/cohorts?screening=screen-1&representation=patient_fact&tool=cohort']}><CohortAtlasPage /></MemoryRouter>)

    expect((await screen.findAllByRole('heading', { name: 'Avery Brooks' })).length).toBeGreaterThan(0)
    expect(screen.getByText('Respiratory follow-up')).toBeInTheDocument()
    expect(screen.getAllByText('Not assigned to a stable group').length).toBeGreaterThan(0)
    expect(screen.getAllByRole('link', { name: 'Review screening' })[0]).toHaveAttribute('href', '/screenings/screen-1')
    expect(fetchMock.mock.calls.some(([input]) => input.endsWith('/similarity'))).toBe(true)
    expect(screen.getByRole('heading', { name: 'Nearest records' })).toBeInTheDocument()
  })

  it('opens saved-screening similarity with patient placement context', async () => {
    const fetchMock = vi.fn((input: string) => {
      if (input.endsWith('/cohorts/runs')) return Promise.resolve(json({ status: 'ready', active_run_id: run.run_id, message: null, runs: [run] }))
      if (input.includes('/clusters?')) return Promise.resolve(json(clusters))
      if (input.includes('/members?')) return Promise.resolve(json({ run_id: run.run_id, representation: 'patient_fact', total: 750, offset: 0, limit: 50, members: points }))
      if (input.endsWith('/screenings')) return Promise.resolve(json([screening]))
      if (input.endsWith('/similarity')) return Promise.resolve(json(externalSimilarity))
      if (input.endsWith('/cohort-context')) return Promise.resolve(json(externalContext))
      if (input.endsWith('/screenings/screen-1')) return Promise.resolve(json(screening))
      throw new Error(`unexpected request ${input}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<MemoryRouter initialEntries={['/research/cohorts?screening=screen-1&representation=patient_fact&tool=similarity']}><CohortAtlasPage /></MemoryRouter>)

    expect((await screen.findAllByRole('heading', { name: 'Avery Brooks' })).length).toBeGreaterThan(0)
    expect(screen.getByRole('heading', { name: 'Nearest records' })).toBeInTheDocument()
    expect(screen.getAllByText('Participant 0001')).not.toHaveLength(0)
    expect(fetchMock.mock.calls.some(([input]) => input.endsWith('/cohort-context'))).toBe(true)
  })
})

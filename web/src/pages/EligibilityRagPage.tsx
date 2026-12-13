import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowRight, ChevronDown, ClipboardList, FileSearch, Info, Search, UserRound } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'

import { useAuth } from '../auth/AuthContext'
import { ResearchNav } from '../components/ResearchNav'
import { StateMessage, TechnicalDetails } from '../components/UiPrimitives'
import {
  apiRequest,
  type EligibilityRagRun,
  type Patient,
  type RagCandidate,
  type RagCandidateSummary,
  type RagCriterion,
  type RagSummaryItem,
} from '../api/client'
import { formatDate } from '../utils/dates'

function criterionLabel(criterion: RagCriterion) {
  return `${criterion.kind === 'inclusion' ? 'Inclusion' : 'Exclusion'} criterion ${criterion.order}`
}

function revealCriterion(id: string) {
  const target = document.getElementById(`criterion-${id}`)
  const disclosure = target?.closest('details')
  if (disclosure) disclosure.open = true
  target?.focus()
}

function CitationLinks({ ids, criteria }: { ids: string[]; criteria: RagCriterion[] }) {
  return <span className="rag-citations">{ids.map((id) => {
    const criterion = criteria.find((item) => item.criterion_id === id)
    return <a key={id} href={`#criterion-${id}`} onClick={() => revealCriterion(id)}>{criterion ? criterionLabel(criterion) : 'Referenced criterion'}</a>
  })}</span>
}

function SummaryList({ title, items, criteria }: { title: string; items: RagSummaryItem[]; criteria: RagCriterion[] }) {
  return <section className="rag-summary-group">
    <h4>{title}<span>{items.length}</span></h4>
    {items.length ? <ul>{items.map((item, index) => <li key={`${title}-${index}`}>
      <span>{item.text}</span>
      <CitationLinks ids={item.criterion_ids} criteria={criteria} />
    </li>)}</ul> : <p className="muted">None flagged in this summary.</p>}
  </section>
}

function CandidateResult({ candidate, summary, run, screening, onScreen }: {
  candidate: RagCandidate
  summary: RagCandidateSummary | undefined
  run: EligibilityRagRun
  screening: boolean
  onScreen: (runId: string, trialVersionId: string) => Promise<void>
}) {
  return <article id="rag-trial-review" className="rag-candidate" aria-labelledby="rag-trial-title">
    <header className="rag-candidate-heading">
      <div><span className="rag-rank-label">Trial {candidate.rank} of {run.candidates.length}</span><h2 id="rag-trial-title">{candidate.trial_title}</h2><p>{candidate.registry_id} · {candidate.criteria.length} criteria to review</p></div>
      <Link className="text-button" to={`/trials/${candidate.trial_id}`}>Open trial <ArrowRight size={14} aria-hidden="true" /></Link>
    </header>
    {summary ? <section className="rag-generated" aria-label="Eligibility summary">
      <h3>Eligibility summary</h3>
      <p className="rag-summary-text">{summary.summary}</p>
      <CitationLinks ids={summary.summary_criterion_ids} criteria={candidate.criteria} />
      <div className="rag-summary-grid">
        <SummaryList title="Recorded matches" items={summary.matched_items} criteria={candidate.criteria} />
        <SummaryList title="Possible conflicts" items={summary.conflicting_items} criteria={candidate.criteria} />
        <SummaryList title="Information needed" items={summary.missing_information_items} criteria={candidate.criteria} />
      </div>
    </section> : null}
    <section className="rag-matches"><h3>Why this trial appears</h3>
      <p>These criteria relate to the selected patient’s recorded details.</p>
      {candidate.matched_criteria.map((criterion) => <a href={`#criterion-${criterion.criterion_id}`} onClick={() => revealCriterion(criterion.criterion_id)} key={criterion.criterion_id}>
        <span>{criterionLabel(criterion)}</span><strong>{criterion.source_text}</strong><ArrowRight size={15} aria-hidden="true" />
      </a>)}
    </section>
    <details className="rag-complete-criteria"><summary><ClipboardList size={16} aria-hidden="true" />All trial criteria<span>{candidate.criteria.length}</span><ChevronDown size={15} aria-hidden="true" /></summary>
      <ol>{candidate.criteria.map((criterion) => <li id={`criterion-${criterion.criterion_id}`} key={criterion.criterion_id} tabIndex={-1}>
        <span>{criterionLabel(criterion)}</span><p>{criterion.source_text}</p>
      </li>)}</ol>
    </details>
    <footer>
      <p><strong>Ready to check eligibility?</strong><span>Screening checks every criterion against the recorded evidence.</span></p>
      <button className="primary-button" disabled={screening} onClick={() => void onScreen(run.id, candidate.trial_version_id)}>
        {screening ? 'Running screening…' : 'Run screening'} <ArrowRight size={16} aria-hidden="true" />
      </button>
    </footer>
    <TechnicalDetails>
      <dl className="technical-details-list">
        <div><dt>Retrieval score</dt><dd>{candidate.retrieval_score.toFixed(3)}</dd></div>
        <div><dt>Trial version ID</dt><dd>{candidate.trial_version_id}</dd></div>
        <div><dt>Created</dt><dd>{formatDate(run.created_at)}</dd></div>
        <div><dt>Provider</dt><dd>{run.provider}</dd></div>
        <div><dt>Model</dt><dd>{run.model ?? 'Unavailable'}</dd></div>
        <div><dt>Run ID</dt><dd>{run.id}</dd></div>
        <div><dt>Patient snapshot ID</dt><dd>{run.patient_snapshot_id}</dd></div>
        <div><dt>Index version</dt><dd>{run.index_version}</dd></div>
        <div><dt>Retriever version</dt><dd>{run.retriever_version}</dd></div>
        <div><dt>Corpus checksum</dt><dd>{run.corpus_checksum}</dd></div>
        <div><dt>Prompt version</dt><dd>{run.prompt_version}</dd></div>
      </dl>
    </TechnicalDetails>
  </article>
}

export function EligibilityRagPage() {
  const { token } = useAuth()
  const navigate = useNavigate()
  const [patients, setPatients] = useState<Patient[]>([])
  const [selected, setSelected] = useState('')
  const [run, setRun] = useState<EligibilityRagRun | null>(null)
  const [activeTrial, setActiveTrial] = useState('')
  const [screening, setScreening] = useState(false)
  const [state, setState] = useState<'loading' | 'ready' | 'matching' | 'error'>('loading')
  const [error, setError] = useState('')

  const loadPatients = useCallback(async () => {
    setState('loading'); setError('')
    try {
      const items = await apiRequest<Patient[]>('/patients', {}, token)
      setPatients(items); setSelected(items[0]?.id ?? ''); setState('ready')
    } catch { setError('Patient records could not be loaded. Try again.'); setState('error') }
  }, [token])

  useEffect(() => { void loadPatients() }, [loadPatients])

  const selectedPatient = useMemo(() => patients.find((patient) => patient.id === selected) ?? null, [patients, selected])
  const summaryByTrial = useMemo(() => new Map((run?.citation_status === 'validated' ? run.summaries ?? [] : []).map((item) => [item.trial_version_id, item])), [run])
  const candidate = run?.candidates.find((item) => item.trial_version_id === activeTrial) ?? run?.candidates[0]

  async function match() {
    if (!selected) return
    setState('matching'); setError(''); setRun(null)
    try {
      const result = await apiRequest<EligibilityRagRun>('/eligibility-rag/match', { method: 'POST', body: JSON.stringify({ patient_id: selected }) }, token)
      setRun(result); setActiveTrial(result.candidates[0]?.trial_version_id ?? '')
      setState('ready')
    } catch {
      setError('Relevant trials could not be found. Review the patient record and try again.'); setState('error')
    }
  }

  async function screen(runId: string, trialVersionId: string) {
    setScreening(true); setError('')
    try {
      const result = await apiRequest<{ screening_id: string }>(`/eligibility-rag/runs/${runId}/screen/${trialVersionId}`, { method: 'POST' }, token)
      navigate(`/screenings/${result.screening_id}`)
    } catch { setError('Screening could not be started. Try again.') }
    finally { setScreening(false) }
  }

  return <section className="route-entry workspace-page research-page rag-page">
    <ResearchNav />
    <header className="page-heading research-page-heading"><div><h1>Trial discovery</h1>
      <p>Find relevant trials for a patient, then review the criteria and run screening.</p></div>
      <Link className="secondary-button" to="/patients/new">Add patient</Link>
    </header>
    {patients.length > 0 ? <section className="rag-start-panel" aria-label="Patient selection">
      <div className="rag-patient-field"><label htmlFor="rag-patient">Patient</label>
        <select id="rag-patient" value={selected} disabled={screening || state === 'loading' || state === 'matching'} onChange={(event) => { setSelected(event.target.value); setRun(null); setActiveTrial(''); setError(''); setState('ready') }}>
          {patients.map((patient) => <option key={patient.id} value={patient.id}>{patient.display_name || 'Unnamed patient'}</option>)}
        </select></div>
      {selectedPatient ? <section className="rag-patient-context" aria-label="Selected patient context">
        <UserRound size={18} aria-hidden="true" />
        <div><strong>{selectedPatient.display_name || 'Unnamed patient'}</strong><p>{selectedPatient.date_of_birth ? `Born ${formatDate(selectedPatient.date_of_birth)}` : 'Birth date not recorded'} · {selectedPatient.sex || 'Sex not recorded'} · {selectedPatient.facts.length} clinical details</p></div>
        <Link to={`/patients/${selectedPatient.id}`}>Review patient</Link>
      </section> : null}
      <button className="primary-button" disabled={!selected || screening || state === 'loading' || state === 'matching'} onClick={() => void match()}><Search size={16} aria-hidden="true" />{state === 'matching' ? 'Finding trials…' : 'Find relevant trials'}</button>
    </section> : null}
    {state === 'loading' || state === 'matching' ? <StateMessage state="loading" title={state === 'loading' ? 'Loading patient records…' : 'Finding relevant trials…'}>
      {state === 'matching' ? <p>Reviewing trial criteria and preparing the summary. Your screening records are unchanged.</p> : null}
    </StateMessage> : null}
    {error ? <StateMessage state="error" title="Trial discovery unavailable" action={patients.length === 0 ? <button className="secondary-button" onClick={() => void loadPatients()}>Retry loading patients</button> : null}><p>{error}</p></StateMessage> : null}
    {state === 'ready' && patients.length === 0 ? <StateMessage state="empty" title="Add a patient to get started"><p>Create or import a patient record, then return here to find relevant trials.</p><Link to="/patients/new">Create or import a patient <ArrowRight size={14} aria-hidden="true" /></Link></StateMessage> : null}
    {state === 'ready' && patients.length > 0 && !run ? <div className="rag-intro"><FileSearch size={30} aria-hidden="true" /><h2>Start with the patient record</h2><p>Find trials related to their clinical details. Review a trial’s summary and criteria before running screening.</p></div> : null}
    {run && run.candidates.length === 0 ? <StateMessage state="empty" title="No relevant trials found"><p>No approved trial criteria matched this record. Review the patient’s clinical details or add trial criteria, then try again.</p><Link to="/trials">Review trials <ArrowRight size={14} aria-hidden="true" /></Link></StateMessage> : null}
    {run && candidate ? <>
      <div className="rag-results-heading"><h2>{run.candidates.length} relevant {run.candidates.length === 1 ? 'trial' : 'trials'}</h2><p>Suggestions support review. Screening determines the recorded eligibility result.</p></div>
      {run.citation_status !== 'validated' ? <div className="rag-summary-notice" role="status"><Info size={17} aria-hidden="true" /><div><strong>Summary unavailable</strong><p>Trial ranking is still available. Review the criteria or try again later.</p>{run.provider === 'gemini_web_gateway' && run.provider_message ? <p>{run.provider_message}</p> : null}</div></div> : null}
      <div className="rag-workspace">
        <p className="visually-hidden" role="status">Reviewing {candidate.trial_title}</p>
        <nav className="rag-shortlist" aria-label="Relevant trials">
          <h3>Review a trial</h3>
          <ol>{run.candidates.map((item) => <li key={item.trial_version_id}>
            <button type="button" aria-controls="rag-trial-review" disabled={screening} aria-pressed={item.trial_version_id === candidate.trial_version_id} onClick={() => setActiveTrial(item.trial_version_id)}>
              <span className="rag-shortlist-rank">{String(item.rank).padStart(2, '0')}</span>
              <span className="rag-shortlist-copy"><strong>{item.trial_title}</strong><span>{item.registry_id}</span><small>{item.matched_criteria.length} related {item.matched_criteria.length === 1 ? 'criterion' : 'criteria'} · {item.criteria.length} total</small></span>
              <ArrowRight size={15} aria-hidden="true" />
            </button>
          </li>)}</ol>
        </nav>
        <CandidateResult key={candidate.trial_version_id} candidate={candidate} summary={summaryByTrial.get(candidate.trial_version_id)} run={run} screening={screening} onScreen={screen} />
      </div>
    </> : null}
  </section>
}

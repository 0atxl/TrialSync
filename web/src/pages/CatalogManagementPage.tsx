import { Plus, Search } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'

import { ApiError, apiRequest, type ClinicalConcept, type TerminologySuggestion, type TerminologySuggestionResponse } from '../api/client'
import { useAuth } from '../auth/AuthContext'
import { useToast } from '../components/ToastProvider'
import { StateMessage } from '../components/UiPrimitives'

type Category = ClinicalConcept['fact_type']
const categories = { condition: 'Condition', medication: 'Medication', observation: 'Lab or observation' }
const sources = { condition: 'NLM', medication: 'RxNorm', observation: 'LOINC' }
const categoryOptions = Object.entries(categories).map(([value, label]) =>
  <option key={value} value={value}>{label}</option>,
)

function TermEditor({ term, initialCategory, initialName, onClose, onSaved }: {
  term: ClinicalConcept | null
  initialCategory: Category
  initialName: string
  onClose: () => void
  onSaved: (saved: ClinicalConcept) => void
}) {
  const { token } = useAuth()
  const dialog = useRef<HTMLDialogElement>(null)
  const lookup = useRef<AbortController | null>(null)
  const [name, setName] = useState(term?.display_label ?? initialName)
  const [category, setCategory] = useState(term?.fact_type ?? initialCategory)
  const [unit, setUnit] = useState(term?.fixed_unit ?? '')
  const [guidance, setGuidance] = useState(term?.help_text ?? '')
  const [screening, setScreening] = useState(term?.screening_supported ?? true)
  const [selected, setSelected] = useState<TerminologySuggestion | null>(null)
  const [suggestions, setSuggestions] = useState<TerminologySuggestion[]>([])
  const [notice, setNotice] = useState('')
  const [searching, setSearching] = useState(false)
  const [saving, setSaving] = useState(false)
  const [retiring, setRetiring] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const element = dialog.current!
    if (element.showModal) element.showModal()
    else element.setAttribute('open', '')
    element.querySelector('input')?.focus()
    return () => {
      lookup.current?.abort()
      element.close?.()
    }
  }, [])

  function clearLookup() {
    lookup.current?.abort()
    setSearching(false)
    setSelected(null)
    setSuggestions([])
    setNotice('')
  }

  async function search() {
    clearLookup()
    const controller = new AbortController()
    lookup.current = controller
    setSearching(true)
    try {
      const result = await apiRequest<TerminologySuggestionResponse>(
        `/clinical-concepts/suggestions?query=${encodeURIComponent(name.trim())}&fact_type=${category}`,
        { signal: controller.signal }, token,
      )
      if (controller.signal.aborted) return
      setSuggestions(result.suggestions)
      setNotice(result.unavailable_sources.join(' ') || (result.suggestions.length ? '' : 'No matches found. You can still save this term manually.'))
    } catch {
      if (!controller.signal.aborted) setNotice('Lookup unavailable. You can still save this term manually.')
    } finally {
      if (!controller.signal.aborted) setSearching(false)
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    const action = term && (retiring || !term.active) ? (term.active ? 'retire' : 'restore') : ''
    const fields = {
      display_label: name.trim(),
      help_text: guidance.trim() || null,
      screening_supported: screening,
    }
    try {
      const path = term ? `/clinical-concepts/${term.id}` : '/clinical-concepts'
      const saved = await apiRequest<ClinicalConcept>(action ? `${path}/${action}` : path, {
        method: term && !action ? 'PATCH' : 'POST',
        body: action ? undefined : JSON.stringify(term ? fields : {
          ...fields, fact_type: category, fixed_unit: unit.trim() || null,
          terminology_system: selected?.source ?? null, terminology_code: selected?.code ?? null,
        }),
      }, token)
      onSaved(saved)
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'Could not save this change. Try again.')
      setSaving(false)
    }
  }

  const lifecycle = term && (retiring || !term.active)
  const incomplete = !name.trim() || (category === 'observation' && !unit.trim()) || (term && !guidance.trim())
  return <dialog className="confirmation-dialog catalog-editor" ref={dialog} aria-labelledby="term-title"
    onCancel={(event) => { event.preventDefault(); if (!saving) onClose() }}>
    <form onSubmit={submit}>
      <h2 id="term-title">{lifecycle ? (retiring ? 'Retire term?' : 'Restore term?') : term ? 'Edit term' : 'Add term'}</h2>
      {lifecycle ? <p><strong>{term.display_label}</strong> {retiring
        ? 'will disappear from new patient entries and trial criteria. Existing records stay unchanged.'
        : `will be available again in ${screening ? 'patient records and trial criteria' : 'patient records only'}.`}</p> :
        <fieldset disabled={saving}>
          <label>Display name<input value={name} maxLength={120} required onChange={e => { clearLookup(); setName(e.target.value) }} /></label>
          <div className="catalog-fields">
            <label>Category<select disabled={!!term} value={category} onChange={e => {
              clearLookup()
              setCategory(e.target.value as Category)
              setUnit('')
            }}>{categoryOptions}</select></label>
            {category === 'observation' && <label>Fixed unit<input disabled={!!term} value={unit} required maxLength={40} placeholder="e.g. mg/L" onChange={e => setUnit(e.target.value)} /></label>}
          </div>
          {!term && <div className="terminology-lookup">
            <button className="text-button" type="button" disabled={searching || name.trim().length < 2 || name.trim().length > 100} onClick={() => void search()}>
              <Search size={14} aria-hidden="true" /> {searching ? 'Searching…' : `Search ${sources[category]}`}
            </button>
            {notice && <p role="status">{notice}</p>}
            {suggestions.length > 0 && <div className="terminology-suggestions">{suggestions.map(item =>
              <button type="button" key={item.code} onClick={() => {
                setName(item.display_label)
                if (category === 'observation') setUnit(item.fixed_unit ?? '')
                if (item.source !== 'conditions') setSelected(item)
                setSuggestions([])
                setNotice(item.source === 'conditions' ? 'Condition name selected.' : `${sources[category]} · ${item.code}`)
              }}>
                <strong>{item.display_label}</strong>
                <span>{sources[category]} · {item.code}{item.fixed_unit && ` · ${item.fixed_unit}`}</span>
                {item.detail && <small>{item.detail}</small>}
              </button>)}</div>}
          </div>}
          <label>Entry guidance<textarea rows={2} maxLength={300} required={!!term} value={guidance} onChange={e => setGuidance(e.target.value)} placeholder={term ? "Instructions for entering this term" : "Optional instructions for entering this term"} /></label>
          <label className="catalog-checkbox">
            <input type="checkbox" checked={screening} onChange={e => setScreening(e.target.checked)} />
            <span>Allow in trial criteria<small>Patient records can always use active terms.</small></span>
          </label>
        </fieldset>}
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="catalog-actions">
        {term?.active && !retiring && <button className="text-button danger" type="button" disabled={saving} onClick={() => { setError(''); setRetiring(true) }}>Retire term</button>}
        <button className="secondary-button" type="button" disabled={saving} onClick={() => {
          if (retiring) { setRetiring(false); setError('') } else onClose()
        }}>{retiring ? 'Back' : 'Cancel'}</button>
        <button className={retiring ? 'danger-button' : 'primary-button'} type="submit" disabled={saving || (!lifecycle && !!incomplete)}>
          {saving ? 'Saving…' : retiring ? 'Confirm retirement' : lifecycle ? 'Restore term' : term ? 'Save changes' : 'Save term'}
        </button>
      </div>
    </form>
  </dialog>
}

export function CatalogManagementPage() {
  const { token, user } = useAuth()
  const { showToast } = useToast()
  const [concepts, setConcepts] = useState<ClinicalConcept[]>([])
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<Category | ''>('')
  const [status, setStatus] = useState('active')
  const [editor, setEditor] = useState<ClinicalConcept | 'new' | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')

  const load = useCallback(async () => {
    if (!user?.is_catalog_admin) return
    setState('loading')
    try {
      setConcepts(await apiRequest<ClinicalConcept[]>('/clinical-concepts', {}, token))
      setState('ready')
    } catch {
      setState('error')
    }
  }, [token, user?.is_catalog_admin])

  useEffect(() => { void load() }, [load])

  if (!user?.is_catalog_admin) {
    return <section className="route-entry workspace-page narrow-page"><header className="page-heading"><h1>Clinical catalog</h1></header><div className="form-error" role="alert">This account is not allowed to manage the shared clinical catalog.</div><Link className="secondary-button" to="/patients">Back to patients</Link></section>
  }

  const search = query.trim().toLowerCase()
  const visible = concepts.filter(item => {
    if (category && item.fact_type !== category) return false
    if (status === 'retired' ? item.active : !item.active) return false
    if (status === 'trials' && !item.screening_supported) return false
    if (status === 'records' && item.screening_supported) return false
    return [item.display_label, item.key, item.help_text, item.terminology_code, item.fixed_unit]
      .some(value => value?.toLowerCase().includes(search))
  })

  function saved(item: ClinicalConcept) {
    setConcepts(current => editor === 'new' ? [item, ...current] : current.map(row => row.id === item.id ? item : row))
    if (editor === 'new') { setQuery(''); setCategory(''); setStatus('active') }
    const title = editor === 'new' ? 'Term added' : !item.active ? 'Term retired' : editor?.active ? 'Term updated' : 'Term restored'
    showToast({ variant: 'success', title, message: item.display_label })
    setEditor(null)
  }

  return <section className="route-entry workspace-page catalog-page">
    <header className="page-heading">
      <h1>Clinical catalog</h1>
      <button className="primary-button" disabled={state !== 'ready'} onClick={() => setEditor('new')}><Plus size={16} aria-hidden="true" /> Add term</button>
    </header>
    {state === 'loading' ? <StateMessage state="loading" title="Loading terms…" /> :
      state === 'error' ? <StateMessage state="error" title="Could not load the catalog" action={<button className="secondary-button" onClick={() => void load()}>Try again</button>} /> :
      <>
        <div className="list-toolbar catalog-toolbar">
          <label>Search terms<input type="search" placeholder="Name, code, unit or guidance" value={query} onChange={e => setQuery(e.target.value)} /></label>
          <label>Filter by category<select value={category} onChange={e => setCategory(e.target.value as Category | '')}><option value="">All categories</option>{categoryOptions}</select></label>
          <label>Availability<select value={status} onChange={e => setStatus(e.target.value)}>
            <option value="active">All active terms</option><option value="trials">Trial criteria</option>
            <option value="records">Patient records only</option><option value="retired">Retired</option>
          </select></label>
          <span role="status">{visible.length} {visible.length === 1 ? 'term' : 'terms'}</span>
        </div>
        {visible.length === 0 ? <StateMessage state="empty" title={concepts.length ? 'No matching terms' : 'No terms yet'}
          action={concepts.length ? <button className="text-button" onClick={() => { setQuery(''); setCategory(''); setStatus('active') }}>Clear filters</button> : undefined} /> :
          <table className="catalog-table">
            <thead><tr><th>Term</th><th>Category</th><th>Unit</th><th>Available in</th><th><span className="visually-hidden">Actions</span></th></tr></thead>
            <tbody>{visible.map(item => <tr key={item.id}>
              <th scope="row">{item.display_label}{item.terminology_code && <small>{sources[item.fact_type]} · {item.terminology_code}</small>}</th>
              <td>{categories[item.fact_type]}</td><td>{item.fixed_unit ?? '—'}</td>
              <td>{!item.active ? 'Retired' : item.screening_supported ? 'Patients and trials' : 'Patients only'}</td>
              <td><button className="text-button" aria-label={`${item.active ? 'Edit' : 'Restore'} ${item.display_label}`} onClick={() => setEditor(item)}>{item.active ? 'Edit' : 'Restore'}</button></td>
            </tr>)}</tbody>
          </table>}
      </>}
    {editor && <TermEditor term={editor === 'new' ? null : editor} initialCategory={category || 'condition'} initialName={visible.length ? '' : query.trim().slice(0, 120)} onClose={() => setEditor(null)} onSaved={saved} />}
  </section>
}

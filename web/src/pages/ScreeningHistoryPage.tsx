import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'

import { apiRequest, type Screening, type ScreeningState } from '../api/client'
import { useAuth } from '../auth/AuthContext'
import { Pagination } from '../components/Pagination'
import { formatDate } from '../utils/dates'
import { stateLabel } from './screeningHelpers'

const screeningStates: ScreeningState[] = ['potentially_eligible', 'likely_ineligible', 'needs_review']
const datePattern = /^\d{4}-\d{2}-\d{2}$/
const PAGE_SIZE = 15

export function ScreeningHistoryPage() {
  const { token, logout } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const [items, setItems] = useState<Screening[]>([])
  const requestedState = searchParams.get('result')
  const [state, setState] = useState<'all' | ScreeningState>(
    requestedState && screeningStates.includes(requestedState as ScreeningState)
      ? requestedState as ScreeningState
      : 'all',
  )
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(1)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    try { setItems(await apiRequest('/screenings', {}, token)); setError('') }
    catch (exception) {
      setError(exception instanceof Error && 'status' in exception && (exception as { status: number }).status === 401 ? 'Your session has expired. Sign in again.' : 'Screening history could not be loaded.')
    } finally { setLoading(false) }
  }, [token])
  useEffect(() => { void load() }, [load])

  const from = searchParams.get('from')
  const to = searchParams.get('to')
  const validFrom = from && datePattern.test(from) ? from : null
  const validTo = to && datePattern.test(to) ? to : null
  const hasDateFilter = Boolean(validFrom || validTo)

  const filtered = useMemo(() => items.filter((item) =>
    (state === 'all' || item.overall_state === state)
    && (!validFrom || item.screening_date >= validFrom)
    && (!validTo || item.screening_date <= validTo)
    && `${item.patient_snapshot?.display_name} ${item.trial_version?.title}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  ), [items, query, state, validFrom, validTo])

  useEffect(() => {
    setPage(1)
  }, [query, state, validFrom, validTo])

  const paginated = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE
    return filtered.slice(start, start + PAGE_SIZE)
  }, [filtered, page])

  function changeState(nextState: 'all' | ScreeningState) {
    setState(nextState)
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      if (nextState === 'all') next.delete('result')
      else next.set('result', nextState)
      return next
    })
  }

  function clearDateFilter() {
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      next.delete('from')
      next.delete('to')
      return next
    })
  }

  function changeDate(key: 'from' | 'to', value: string) {
    setSearchParams((current) => {
      const next = new URLSearchParams(current)
      if (value) next.set(key, value)
      else next.delete(key)
      return next
    })
  }

  return <section className="route-entry workspace-page">
    <header className="page-heading"><h1>Screenings</h1><div className="page-actions"><Link className="secondary-button" to="/batches/new">Batch screening</Link><Link className="primary-button" to="/screenings/new">New screening</Link></div></header>
    <div className="history-toolbar">
      <label className="search-field"><span>Search history</span><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Patient or trial" /></label>
      <label>Result<select value={state} onChange={(event) => changeState(event.target.value as typeof state)}><option value="all">All results</option><option value="potentially_eligible">Potentially eligible</option><option value="likely_ineligible">Likely ineligible</option><option value="needs_review">Needs review</option></select></label>
      <label>From<input type="date" value={validFrom ?? ''} onChange={(event) => changeDate('from', event.target.value)} /></label>
      <label>To<input type="date" value={validTo ?? ''} onChange={(event) => changeDate('to', event.target.value)} /></label>
    </div>
    {hasDateFilter ? <div className="history-active-filter"><span>Date filter applied</span><button className="text-button" type="button" onClick={clearDateFilter}>Clear dates</button></div> : null}
    {error ? <div className="form-error" role="alert">{error} {error.includes('expired') && <button className="text-button" onClick={logout}>Sign in</button>}</div> : loading ? <div className="loading-state">Loading saved screenings…</div> : filtered.length === 0 ? <div className="empty-state"><h2>No matching screenings</h2><p>Adjust the filters or run a new screening.</p></div> : <>
      <section className="history-table" aria-label="Screening history">
        <div className="history-table-head" aria-hidden="true"><span>Patient and trial</span><span>Result</span><span>Criteria</span><span>Date</span><span /></div>
        {paginated.map((item) => <article className="history-compact-row" key={item.id}><div><strong>{item.patient_snapshot?.display_name ?? 'Unnamed patient'}</strong><small>{item.trial_version?.title ?? 'Untitled trial'}</small></div><span className={`state state-${item.overall_state}`}>{stateLabel(item.overall_state)}</span><span className="criterion-counts">{item.counts.pass_count} pass · {item.counts.fail_count} fail · {item.counts.unknown_count} unknown</span><time dateTime={item.screening_date}>{formatDate(item.screening_date)}</time><Link className="row-action" to={`/screenings/${item.id}`}>Review evidence</Link></article>)}
      </section>
      <Pagination currentPage={page} totalItems={filtered.length} pageSize={PAGE_SIZE} onPageChange={setPage} />
    </>}
  </section>
}

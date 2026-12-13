import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'

import {
  ApiError,
  apiRequest,
  type CohortClusters,
  type CohortContext,
  type CohortMemberDetail,
  type CohortMembers,
  type CohortPoint,
  type CohortRuns,
  type CohortSimilarity,
  type ResearchRepresentation,
  type Screening,
  type ScreeningSimilarity,
} from '../api/client'
import { useAuth } from '../auth/AuthContext'
import { CohortGraph, type CohortGraphEdge, type CohortGraphNode } from '../components/CohortGraph'
import { Pagination } from '../components/Pagination'
import { ResearchNav } from '../components/ResearchNav'
import { TechnicalDetails } from '../components/UiPrimitives'
import { formatDate } from '../utils/dates'

const clusterPalette = ['#2d6d73', '#a7783e', '#755f8f', '#4f7d5d', '#a15f68', '#507394']
const PAGE_SIZE = 25
const NEIGHBOR_COUNT = 5
type AtlasView = 'similarity' | 'landscape'
type LocalNetwork = { nodes: CohortGraphNode[]; edges: CohortGraphEdge[]; centerId: string }
type WorkspaceAtlasEntry = { screening: Screening; context: CohortContext; node: CohortGraphNode }

function errorMessage(error: unknown, fallback: string) {
  return error instanceof ApiError || error instanceof Error ? error.message : fallback
}

function featureLabel(value: string) {
  const known: Record<string, string> = {
    bmi: 'BMI',
    egfr: 'eGFR',
    hba1c: 'HbA1c',
    systolic_bp: 'Systolic blood pressure',
    type2_diabetes: 'Type 2 diabetes',
  }
  if (known[value]) return known[value]
  const readable = value.replaceAll(':', ' · ').replaceAll('_', ' ')
  return readable.charAt(0).toUpperCase() + readable.slice(1)
}

function groupLabel(value: string | null) {
  if (!value) return 'Not assigned to a stable group'
  const number = value.match(/cluster_(\d+)$/)?.[1]
  return number === undefined ? 'Patient group' : `Group ${Number(number) + 1}`
}

function referenceNode(point: CohortPoint): CohortGraphNode {
  return {
    id: point.member_id,
    label: point.label || 'Unnamed reference profile',
    kind: 'reference',
    clusterLabel: point.cluster_label,
    isNoise: point.is_noise,
    x: point.x,
    y: point.y,
  }
}

function patientNetwork(source: CohortGraphNode, neighbors: ScreeningSimilarity['neighbors'], points: Map<string, CohortPoint>): LocalNetwork {
  const additions = neighbors.map((neighbor) => referenceNode(points.get(neighbor.member_id) ?? {
    member_id: neighbor.member_id,
    label: neighbor.label,
    date_of_birth: '',
    sex: '',
    conditions: [],
    cluster_label: null,
    is_noise: true,
    x: 0,
    y: 0,
  }))
  const nextEdges = neighbors.map((neighbor) => ({ source: source.id, target: neighbor.member_id, rank: neighbor.rank }))
  return { nodes: [source, ...additions], edges: nextEdges, centerId: source.id }
}

export function CohortAtlasPage() {
  const { token } = useAuth()
  const [searchParams, setSearchParams] = useSearchParams()
  const screeningId = searchParams.get('screening')
  const requestedRepresentation = searchParams.get('representation')
  const [representation, setRepresentation] = useState<ResearchRepresentation>(requestedRepresentation === 'screening_profile' ? 'screening_profile' : 'patient_fact')
  const [runs, setRuns] = useState<CohortRuns | null>(null)
  const [clusters, setClusters] = useState<CohortClusters | null>(null)
  const [members, setMembers] = useState<CohortMembers | null>(null)
  const [clusterFilter, setClusterFilter] = useState('all')
  const [page, setPage] = useState(1)
  const [selected, setSelected] = useState<CohortMemberDetail | null>(null)
  const [neighbors, setNeighbors] = useState<CohortSimilarity | null>(null)
  const [externalContext, setExternalContext] = useState<CohortContext | null>(null)
  const [externalNeighbors, setExternalNeighbors] = useState<ScreeningSimilarity | null>(null)
  const [externalScreening, setExternalScreening] = useState<Screening | null>(null)
  const [workspaceEntries, setWorkspaceEntries] = useState<WorkspaceAtlasEntry[]>([])
  const [localNetwork, setLocalNetwork] = useState<LocalNetwork | null>(null)
  const [atlasView, setAtlasView] = useState<AtlasView>(screeningId ? 'similarity' : 'landscape')
  const [loading, setLoading] = useState(true)
  const [detailLoading, setDetailLoading] = useState(false)
  const [error, setError] = useState('')
  const [graphSearch, setGraphSearch] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const previewCache = useRef(new Map<string, Promise<CohortGraphEdge[]>>())

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    setSelected(null)
    setNeighbors(null)
    try {
      const runResponse = await apiRequest<CohortRuns>('/research/cohorts/runs', {}, token)
      setRuns(runResponse)
      if (!runResponse.active_run_id || runResponse.status !== 'ready') throw new Error(runResponse.message ?? 'The active cohort run is unavailable.')
      const offset = (page - 1) * PAGE_SIZE
      const query = new URLSearchParams({ representation, limit: String(PAGE_SIZE), offset: String(offset) })
      if (clusterFilter === 'noise') query.set('noise', 'true')
      else if (clusterFilter !== 'all') query.set('cluster_label', clusterFilter)
      const [clusterResponse, memberResponse, screeningResponse] = await Promise.all([
        apiRequest<CohortClusters>(`/research/cohorts/runs/${runResponse.active_run_id}/clusters?representation=${representation}`, {}, token),
        apiRequest<CohortMembers>(`/research/cohorts/runs/${runResponse.active_run_id}/members?${query}`, {}, token),
        apiRequest<Screening[]>('/screenings', {}, token),
      ])
      setClusters(clusterResponse)
      setMembers(memberResponse)
      const uniqueScreenings = [...screeningResponse.reduce((byPatient, screening) => {
        const patientKey = screening.patient_snapshot.external_id
        if (!byPatient.has(patientKey)) byPatient.set(patientKey, screening)
        return byPatient
      }, new Map<string, Screening>()).values()]
      const projectedWorkspacePatients = await Promise.allSettled(uniqueScreenings.map(async (screening) => {
        const context = await apiRequest<CohortContext>(`/research/screenings/${screening.id}/cohort-context`, { method: 'POST', body: JSON.stringify({ representation }) }, token)
        return {
          screening,
          context,
          node: {
            id: `workspace:${screening.id}`,
            label: screening.patient_snapshot?.display_name ?? 'Unnamed patient',
            kind: 'workspace' as const,
            clusterLabel: context.association.cluster_label,
            isNoise: context.association.is_unassigned,
            x: context.projection.x,
            y: context.projection.y,
          },
        }
      }))
      const availableWorkspaceEntries = projectedWorkspacePatients.flatMap((result) => result.status === 'fulfilled' ? [result.value] : [])
      setWorkspaceEntries(availableWorkspaceEntries)

      if (screeningId) {
        const [contextResponse, neighborResponse, selectedScreening] = await Promise.all([
          apiRequest<CohortContext>(`/research/screenings/${screeningId}/cohort-context`, { method: 'POST', body: JSON.stringify({ representation }) }, token),
          apiRequest<ScreeningSimilarity>(`/research/screenings/${screeningId}/similarity`, { method: 'POST', body: JSON.stringify({ representation, neighbor_count: NEIGHBOR_COUNT }) }, token),
          apiRequest<Screening>(`/screenings/${screeningId}`, {}, token),
        ])
        const points = new Map(clusterResponse.points.map((point) => [point.member_id, point]))
        const patientName = selectedScreening.patient_snapshot?.display_name ?? 'Unnamed patient'
        const patientNode: CohortGraphNode = {
          id: `workspace:${selectedScreening.id}`,
          label: patientName,
          kind: 'workspace',
          clusterLabel: contextResponse.association.cluster_label,
          isNoise: contextResponse.association.is_unassigned,
        }
        setExternalContext(contextResponse)
        setExternalNeighbors(neighborResponse)
        setExternalScreening(selectedScreening)
        setLocalNetwork(patientNetwork(patientNode, neighborResponse.neighbors, points))
        setAtlasView('similarity')
      } else {
        setExternalContext(null)
        setExternalNeighbors(null)
        setExternalScreening(null)
        setLocalNetwork(null)
        setAtlasView('landscape')
      }
    } catch (caught) {
      setError(errorMessage(caught, 'The Cohort Atlas could not be loaded.'))
    } finally {
      setLoading(false)
    }
  }, [clusterFilter, page, representation, screeningId, token])

  useEffect(() => { void load() }, [load])
  useEffect(() => { previewCache.current.clear() }, [representation, runs?.active_run_id])
  useEffect(() => {
    if (!expanded) return
    const close = (event: KeyboardEvent) => { if (event.key === 'Escape') setExpanded(false) }
    document.addEventListener('keydown', close)
    return () => document.removeEventListener('keydown', close)
  }, [expanded])

  const pointById = useMemo(() => new Map(clusters?.points.map((point) => [point.member_id, point]) ?? []), [clusters])

  const selectMember = useCallback(async (member: CohortPoint) => {
    if (!runs?.active_run_id) return
    setDetailLoading(true)
    setError('')
    try {
      const [detail, similar] = await Promise.all([
        apiRequest<CohortMemberDetail>(`/research/cohorts/runs/${runs.active_run_id}/members/${member.member_id}`, {}, token),
        apiRequest<CohortSimilarity>('/research/similarity/queries', { method: 'POST', body: JSON.stringify({ run_id: runs.active_run_id, representation, member_id: member.member_id, neighbor_count: NEIGHBOR_COUNT }) }, token),
      ])
      setSelected(detail)
      setNeighbors(similar)
      setExternalContext(null)
      setExternalNeighbors(null)
      setExternalScreening(null)
      setLocalNetwork(patientNetwork(referenceNode(member), similar.neighbors, pointById))
      setAtlasView('similarity')
    } catch (caught) {
      setError(errorMessage(caught, 'Reference profile context could not be loaded.'))
    } finally {
      setDetailLoading(false)
    }
  }, [pointById, representation, runs?.active_run_id, token])

  const selectWorkspacePatient = useCallback(async (entry: WorkspaceAtlasEntry) => {
    setDetailLoading(true)
    setError('')
    try {
      const result = await apiRequest<ScreeningSimilarity>(`/research/screenings/${entry.screening.id}/similarity`, { method: 'POST', body: JSON.stringify({ representation, neighbor_count: NEIGHBOR_COUNT }) }, token)
      setSelected(null)
      setNeighbors(null)
      setExternalContext(entry.context)
      setExternalNeighbors(result)
      setExternalScreening(entry.screening)
      setLocalNetwork(patientNetwork(entry.node, result.neighbors, pointById))
      setAtlasView('similarity')
    } catch (caught) {
      setError(errorMessage(caught, 'Similar records could not be loaded.'))
    } finally {
      setDetailLoading(false)
    }
  }, [pointById, representation, token])

  const graphSelect = useCallback((id: string) => {
    const workspaceEntry = workspaceEntries.find((entry) => entry.node.id === id)
    if (workspaceEntry) { void selectWorkspacePatient(workspaceEntry); return }
    if (id === localNetwork?.centerId && externalScreening) return
    const point = pointById.get(id)
    if (point) void selectMember(point)
  }, [externalScreening, localNetwork?.centerId, pointById, selectMember, selectWorkspacePatient, workspaceEntries])

  const previewConnections = useCallback((id: string) => {
    if (!runs?.active_run_id) return Promise.resolve([])
    const key = `${representation}:${id}`
    const cached = previewCache.current.get(key)
    if (cached) return cached
    const workspaceEntry = workspaceEntries.find((entry) => entry.node.id === id)
    const request = workspaceEntry
      ? apiRequest<ScreeningSimilarity>(`/research/screenings/${workspaceEntry.screening.id}/similarity`, { method: 'POST', body: JSON.stringify({ representation, neighbor_count: NEIGHBOR_COUNT }) }, token)
      : apiRequest<CohortSimilarity>('/research/similarity/queries', { method: 'POST', body: JSON.stringify({ run_id: runs.active_run_id, representation, member_id: id, neighbor_count: NEIGHBOR_COUNT }) }, token)
    const connections = request.then((result) => result.neighbors.map((neighbor) => ({ source: id, target: neighbor.member_id, rank: neighbor.rank })))
    previewCache.current.set(key, connections)
    return connections
  }, [representation, runs?.active_run_id, token, workspaceEntries])

  const changeRepresentation = (next: ResearchRepresentation) => {
    setRepresentation(next)
    setClusterFilter('all')
    setPage(1)
    const updated = new URLSearchParams(searchParams)
    updated.set('representation', next)
    setSearchParams(updated, { replace: true })
  }

  const selectSearchResult = () => {
    const term = graphSearch.trim().toLocaleLowerCase()
    if (!term || !clusters) return
    const workspaceMatch = workspaceEntries.find((entry) => entry.node.label.toLocaleLowerCase() === term)
      ?? workspaceEntries.find((entry) => entry.node.label.toLocaleLowerCase().includes(term))
    if (workspaceMatch) { void selectWorkspacePatient(workspaceMatch); return }
    const match = clusters.points.find((point) => point.label.toLocaleLowerCase() === term)
      ?? clusters.points.find((point) => point.label.toLocaleLowerCase().includes(term))
    if (match) void selectMember(match)
  }

  const searchSuggestions = useMemo(() => {
    const term = graphSearch.trim().toLocaleLowerCase()
    if (!term || !clusters) return []
    return [
      ...workspaceEntries.map((entry) => ({ id: entry.node.id, label: entry.node.label })),
      ...clusters.points.map((point) => ({ id: point.member_id, label: point.label })),
    ].filter((item) => item.label.toLocaleLowerCase().includes(term)).slice(0, 6)
  }, [clusters, graphSearch, workspaceEntries])

  const chooseSearchSuggestion = (id: string, label: string) => {
    setGraphSearch(label)
    setSearchOpen(false)
    const workspaceEntry = workspaceEntries.find((entry) => entry.node.id === id)
    if (workspaceEntry) { void selectWorkspacePatient(workspaceEntry); return }
    const point = pointById.get(id)
    if (point) void selectMember(point)
  }

  const landscapeNodes = useMemo(() => {
    const shown = (node: CohortGraphNode) => clusterFilter === 'all' || (clusterFilter === 'noise' ? node.isNoise : node.clusterLabel === clusterFilter)
    return [...(clusters?.points.map(referenceNode) ?? []), ...workspaceEntries.map((entry) => entry.node)].filter(shown)
  }, [clusterFilter, clusters, workspaceEntries])
  const graphNodes = atlasView === 'similarity' ? localNetwork?.nodes ?? [] : landscapeNodes
  const graphEdges = atlasView === 'similarity' ? localNetwork?.edges ?? [] : []
  const graphSelectedId = selected?.member_id ?? (atlasView === 'similarity' ? localNetwork?.centerId ?? null : null)
  const showInspector = atlasView === 'similarity' && (detailLoading || Boolean((selected && neighbors) || (externalContext && externalNeighbors && externalScreening)))

  return <section className="route-entry workspace-page research-page atlas-page">
    <ResearchNav />
    <header className="page-heading research-page-heading"><div><h1>Cohort Atlas</h1><p>Compare a patient with similar records or explore all patients on one map.</p></div></header>
    {error && <div className="form-error atlas-error" role="alert">{error}<button className="text-button" type="button" onClick={() => { void load() }}>Retry</button></div>}
    {loading ? <div className="loading-state">Loading patient map…</div> : clusters && members && runs?.active_run_id ? <>
      <div className={`atlas-layout${showInspector ? '' : ' atlas-layout-map-only'}`}>
        <section className={`atlas-map-panel${expanded ? ' is-expanded' : ''}`} aria-label={expanded ? 'Expanded cohort graph' : undefined}>
          <div className="atlas-panel-head"><h2>{atlasView === 'similarity' ? graphNodes.find((node) => node.id === graphSelectedId)?.label ?? 'Selected patient' : 'Patient map'}</h2><div className="atlas-view-switch" role="group" aria-label="Atlas view"><button type="button" className={atlasView === 'landscape' ? 'active' : ''} onClick={() => setAtlasView('landscape')}>All patients</button><button type="button" className={atlasView === 'similarity' ? 'active' : ''} disabled={!localNetwork} onClick={() => setAtlasView('similarity')}>Patient network</button></div></div>
          <div className="atlas-toolbar">
            <div className="atlas-search"><label htmlFor="atlas-patient-search">Find a patient</label><div className="atlas-search-control"><input id="atlas-patient-search" role="combobox" aria-autocomplete="list" aria-expanded={searchOpen && searchSuggestions.length > 0} aria-controls="atlas-search-results" autoComplete="off" value={graphSearch} onFocus={() => setSearchOpen(true)} onBlur={() => setSearchOpen(false)} onChange={(event) => { setGraphSearch(event.target.value); setSearchOpen(true) }} onKeyDown={(event) => { if (event.key === 'Enter') { setSearchOpen(false); selectSearchResult() } else if (event.key === 'Escape') setSearchOpen(false) }} placeholder="Search by name" /><button type="button" onClick={() => { setSearchOpen(false); selectSearchResult() }} aria-label="Find a patient"><Search size={15} aria-hidden="true" /></button>{searchOpen && searchSuggestions.length > 0 && <div className="atlas-search-results" id="atlas-search-results" role="listbox">{searchSuggestions.map((suggestion) => <button type="button" role="option" aria-selected="false" key={suggestion.id} onMouseDown={(event) => event.preventDefault()} onClick={() => chooseSearchSuggestion(suggestion.id, suggestion.label)}>{suggestion.label}</button>)}</div>}</div></div>
            <label>Perspective<select value={representation} onChange={(event) => changeRepresentation(event.target.value as ResearchRepresentation)}><option value="patient_fact">Recorded characteristics</option><option value="screening_profile">Eligibility evidence patterns</option></select></label>
            {atlasView === 'landscape' ? <label>Group<select value={clusterFilter} onChange={(event) => { setClusterFilter(event.target.value); setPage(1) }}><option value="all">All groups</option>{clusters.clusters.map((cluster) => <option key={cluster.label} value={cluster.label}>{groupLabel(cluster.label)} · {cluster.size}</option>)}<option value="noise">Not grouped</option></select></label> : <p className="atlas-toolbar-note">Select a point to center its 5 nearest records.</p>}
          </div>
          <CohortGraph mode={atlasView} nodes={graphNodes} edges={graphEdges} selectedId={graphSelectedId} expanded={expanded} onToggleExpanded={() => setExpanded((value) => !value)} onSelect={graphSelect} onPreview={atlasView === 'landscape' ? previewConnections : undefined} />
          <p className="atlas-map-note">{atlasView === 'similarity' ? 'Lines connect the selected patient to the 5 nearest records. Selecting another point replaces this network.' : 'Hover a point to preview its 5 nearest records. Select it to open the patient network.'}</p>
          {atlasView === 'landscape' && <AtlasLegend clusters={clusters} workspaceCount={workspaceEntries.length} />}
        </section>
        {showInspector && <aside className="atlas-inspector" aria-live="polite">{detailLoading ? <div className="research-loading">Loading patient details…</div> : selected && neighbors ? <MemberInspector member={selected} representation={representation} clusters={clusters} neighbors={neighbors.neighbors} /> : externalContext && externalNeighbors && externalScreening ? <ExternalNeighborInspector context={externalContext} result={externalNeighbors} screening={externalScreening} /> : null}</aside>}
      </div>
      <details className="atlas-reference-browser"><summary>Browse reference records</summary><MemberTable members={members} selectedId={selected?.member_id ?? null} onSelect={(member) => { void selectMember(member) }} page={page} pageSize={PAGE_SIZE} onPageChange={setPage} /></details>
      <TechnicalDetails><dl className="technical-details-list"><div><dt>Run ID</dt><dd>{runs.active_run_id}</dd></div><div><dt>Representation version</dt><dd>{clusters.representation_version}</dd></div><div><dt>Grouping method</dt><dd>DBSCAN</dd></div><div><dt>Display projection</dt><dd>PCA</dd></div><div><dt>Similarity index</dt><dd>FAISS cosine</dd></div><div><dt>Grouping parameters</dt><dd>epsilon {clusters.selected_parameters.eps} · minimum samples {clusters.selected_parameters.min_samples}</dd></div></dl></TechnicalDetails>
    </> : !error && <div className="empty-state"><h2>Cohort data is not available</h2><p>Try again after the research dataset has been prepared.</p></div>}
  </section>
}

function AtlasLegend({ clusters, workspaceCount }: { clusters: CohortClusters; workspaceCount: number }) {
  return <div className="atlas-legend" aria-label="Patient group legend">{workspaceCount > 0 && <span><i className="workspace" />Saved patients <strong>{workspaceCount}</strong></span>}{clusters.clusters.map((cluster, index) => <span key={cluster.label}><i style={{ background: clusterPalette[index % clusterPalette.length] }} />{groupLabel(cluster.label)} <strong>{cluster.size}</strong></span>)}<span><i className="noise" />Not grouped <strong>{Math.round(clusters.noise_fraction * clusters.points.length)}</strong></span></div>
}

function MemberTable({ members, selectedId, onSelect, page, pageSize, onPageChange }: { members: CohortMembers; selectedId: string | null; onSelect: (point: CohortPoint) => void; page: number; pageSize: number; onPageChange: (page: number) => void }) {
  return <section className="atlas-table-section"><div className="section-heading"><h2>Reference records</h2><span>Showing {members.members.length} of {members.total}</span></div><div className="atlas-member-table" aria-label="Reference records"><div className="atlas-table-head"><span>Patient</span><span>Recorded characteristics</span><span>Group</span><span>Birth date</span></div>{members.members.map((member) => <button type="button" aria-label={`Inspect ${member.label}`} className={member.member_id === selectedId ? 'selected' : ''} key={member.member_id} onClick={() => onSelect(member)}><span><strong>{member.label || 'Unnamed reference record'}</strong><small>{member.sex ? featureLabel(member.sex) : 'Biological sex not recorded'}</small></span><span>{member.conditions.map(featureLabel).join(', ') || 'No recorded conditions'}</span><span>{groupLabel(member.cluster_label)}</span><span>{formatDate(member.date_of_birth)}</span></button>)}</div><Pagination currentPage={page} totalItems={members.total} pageSize={pageSize} onPageChange={onPageChange} /></section>
}

function MemberInspector({ member, representation, clusters, neighbors }: { member: CohortMemberDetail; representation: ResearchRepresentation; clusters: CohortClusters; neighbors: CohortSimilarity['neighbors'] }) {
  const state = member.representations[representation]
  const size = clusters.clusters.find((cluster) => cluster.label === state.cluster_label)?.size
  const observations = member.facts.filter((fact) => fact.fact_type === 'observation' && fact.assertion !== 'absent')
  const medications = member.facts.filter((fact) => fact.fact_type === 'medication' && fact.assertion !== 'absent')
  return <div><p className="eyebrow">Reference record</p><h2>{member.label || 'Unnamed reference record'}</h2><dl className="inspector-facts"><div><dt>Group</dt><dd>{groupLabel(state.cluster_label)}{size ? ` · ${size} records` : ''}</dd></div><div><dt>Conditions</dt><dd>{member.conditions.map(featureLabel).join(', ') || 'None recorded'}</dd></div><div><dt>Patient details</dt><dd>{member.sex ? featureLabel(member.sex) : 'Sex not recorded'} · Born {formatDate(member.date_of_birth)}</dd></div></dl>{observations.length > 0 && <section className="atlas-observations"><h3>Recent observations</h3>{observations.slice(0, 5).map((fact, index) => <p key={`${fact.concept}:${index}`}><span>{featureLabel(fact.concept)}</span><strong>{fact.value ?? 'Recorded'}{fact.unit ? ` ${fact.unit}` : ''}</strong></p>)}</section>}{medications.length > 0 && <p><strong>Medications:</strong> {medications.slice(0, 5).map((fact) => featureLabel(fact.concept)).join(', ')}</p>}<NeighborList neighbors={neighbors} /></div>
}

function ExternalNeighborInspector({ context, result, screening }: { context: CohortContext; result: ScreeningSimilarity; screening: Screening }) {
  return <div><p className="eyebrow">Saved patient</p><h2>{screening.patient_snapshot?.display_name ?? 'Unnamed patient'}</h2><p>{screening.trial_version?.title ?? 'Untitled trial'}</p><dl className="inspector-facts"><div><dt>Group</dt><dd>{groupLabel(context.association.cluster_label)}</dd></div></dl><NeighborList neighbors={result.neighbors} /><Link className="text-link" to={`/screenings/${screening.id}`}>Review screening</Link></div>
}

function NeighborList({ neighbors }: { neighbors: CohortSimilarity['neighbors'] }) {
  return <section className="atlas-similar"><h3>Nearest records</h3><ol className="atlas-neighbors">{neighbors.map((neighbor) => <li key={neighbor.member_id}><details><summary><span>{neighbor.rank}</span><span><strong>{neighbor.label || 'Unnamed reference record'}</strong></span></summary><div><h4>Compared details</h4>{neighbor.feature_differences.slice(0, 4).map((difference) => <p key={difference.feature}><span>{difference.criterion_context?.criterion_text ?? featureLabel(difference.feature)}</span><small>{difference.query_value ?? 'not recorded'} → {difference.neighbor_value ?? 'not recorded'}</small></p>)}</div></details></li>)}</ol></section>
}

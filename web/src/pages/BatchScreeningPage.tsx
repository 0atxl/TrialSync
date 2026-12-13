import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'

import { apiRequest, type Patient, type Trial } from '../api/client'
import { useAuth } from '../auth/AuthContext'
import { StateMessage } from '../components/UiPrimitives'

const PATIENT_LIMIT = 50
const TRIAL_LIMIT = 10
const PAIR_LIMIT = 500

export function BatchScreeningPage() {
  const { token } = useAuth()
  const navigate = useNavigate()
  const [patients, setPatients] = useState<Patient[]>([])
  const [trials, setTrials] = useState<Trial[]>([])
  const [patientIds, setPatientIds] = useState<string[]>([])
  const [versionIds, setVersionIds] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    try {
      const [records, protocols] = await Promise.all([
        apiRequest<Patient[]>('/patients', {}, token),
        apiRequest<Trial[]>('/trials', {}, token),
      ])
      setPatients(records)
      setTrials(protocols)
      setError('')
    } catch {
      setLoadError('Batch screening inputs could not be loaded.')
    } finally {
      setLoading(false)
    }
  }, [token])

  useEffect(() => { void load() }, [load])

  const pairCount = patientIds.length * versionIds.length
  const blocked = !patientIds.length || !versionIds.length
    || patientIds.length > PATIENT_LIMIT || versionIds.length > TRIAL_LIMIT
    || pairCount > PAIR_LIMIT
  const toggle = (id: string, selected: string[], setSelected: (items: string[]) => void) => {
    setSelected(selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id])
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (blocked) {
      setError('Select at least one patient and trial within the configured limits.')
      return
    }
    setSaving(true)
    try {
      const batch = await apiRequest<{ id: string }>('/screening-batches', {
        method: 'POST',
        body: JSON.stringify({ patient_ids: patientIds, trial_version_ids: versionIds }),
      }, token)
      navigate(`/batches/${batch.id}`)
    } catch {
      setError('The batch could not be created. No partial results were saved.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="route-entry workspace-page">
      <Link className="back-link" to="/screenings">← Screening history</Link>
      <header className="page-heading">
        <h1>Batch screening</h1>
      </header>
      {loading ? <StateMessage state="loading" title="Loading batch inputs…" /> : loadError ? (
        <StateMessage state="error" title={loadError} action={<button className="secondary-button" type="button" onClick={() => void load()}>Retry</button>} />
      ) : (
        <form onSubmit={submit}>
          <div className="batch-picker">
            <fieldset disabled={saving}>
              <legend>Patients</legend>
              {patients.length ? patients.map((patient) => (
                <label className="check-row" key={patient.id}>
                  <input type="checkbox" checked={patientIds.includes(patient.id)} onChange={() => toggle(patient.id, patientIds, setPatientIds)} />
                  <span><strong>{patient.display_name}</strong><small>{patient.facts.length} clinical detail{patient.facts.length === 1 ? '' : 's'}</small></span>
                </label>
              )) : <div className="empty-state"><p>Add a patient before running a batch.</p></div>}
            </fieldset>
            <fieldset disabled={saving}>
              <legend>Trials</legend>
              {trials.length ? trials.flatMap((trial) => {
                const current = trial.versions.filter((version) => version.status === 'approved').at(-1)
                if (!current) return [(
                  <label className="check-row check-row-disabled" key={trial.id}>
                    <input type="checkbox" disabled />
                    <span><strong>{trial.title}</strong><small>Save criteria to enable screening</small></span>
                  </label>
                )]
                return [(
                  <label className="check-row" key={current.id}>
                    <input type="checkbox" checked={versionIds.includes(current.id)} onChange={() => toggle(current.id, versionIds, setVersionIds)} />
                    <span><strong>{trial.title}</strong><small>{current.criteria.length} criteria</small></span>
                  </label>
                )]
              }) : <div className="empty-state"><p>Add a trial and save its criteria before running a batch.</p></div>}
            </fieldset>
          </div>
          <div className={`pair-preview ${pairCount > PAIR_LIMIT ? 'pair-warning' : ''}`}>
            <strong>{pairCount} screening pair{pairCount === 1 ? '' : 's'}</strong>
            <span>Limit: {PATIENT_LIMIT} patients × {TRIAL_LIMIT} trials, up to {PAIR_LIMIT} pairs.</span>
          </div>
          {error && <div className="form-error" role="alert">{error}</div>}
          <button className="primary-button" disabled={blocked || saving} type="submit">{saving ? 'Running batch…' : 'Run batch screening'}</button>
        </form>
      )}
    </section>
  )
}

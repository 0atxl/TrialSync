export function HelpPage() {
  return <section className="route-entry workspace-page help-page">
    <header className="page-heading"><div><h1>Help</h1><p>Follow the main TrialSync workflows from reviewed records to evidence-backed results.</p></div></header>

    <div className="help-callout">
      <strong>Synthetic academic prototype</strong>
      <span>TrialSync is not clinically validated and must not be used for clinical decisions or enrollment.</span>
    </div>

    <nav className="help-index" aria-label="Help topics">
      <a href="#patients">Patients</a>
      <a href="#trials">Trials</a>
      <a href="#screening">Screening</a>
      <a href="#research">Research</a>
      <a href="#reports">Reports</a>
    </nav>

    <div className="help-docs">
      <section className="help-section" id="patients">
        <p className="eyebrow">Patient records</p>
        <h2>Create or import a patient</h2>
        <ol className="help-steps">
          <li>Choose <strong>Add patient</strong>, then start with manual entry or import a supported document.</li>
          <li>Confirm the patient name, date of birth, biological sex, and clinical details.</li>
          <li>Review uncertain or unsupported imported information before saving. Unsupported details remain visible but are not screening evidence.</li>
          <li>Open the patient record to review active facts and recent screenings. Later edits apply only to future screenings; saved screening snapshots do not change.</li>
        </ol>
      </section>

      <section className="help-section" id="trials">
        <p className="eyebrow">Trial protocols</p>
        <h2>Create and approve trial criteria</h2>
        <ol className="help-steps">
          <li>Choose <strong>Add trial</strong>, then enter a protocol manually or import a document.</li>
          <li>Review inclusion and exclusion criteria, including any information that still needs mapping.</li>
          <li>Save the current protocol only after its criteria are ready. Screening uses the approved criteria as they were saved at that time.</li>
        </ol>
      </section>

      <section className="help-section" id="screening">
        <p className="eyebrow">Deterministic screening</p>
        <h2>Run and understand screening</h2>
        <p>Choose a patient and trial, then select <strong>Run screening</strong>. TrialSync evaluates the saved patient snapshot against the approved trial criteria using fixed rules.</p>
        <div className="help-state-grid">
          <div><strong>Pass</strong><p>The saved evidence satisfies an inclusion criterion or rules out an exclusion criterion.</p></div>
          <div><strong>Fail</strong><p>The saved evidence does not satisfy an inclusion criterion or confirms an exclusion criterion.</p></div>
          <div><strong>Unknown</strong><p>Required information is missing, stale, conflicting, unsupported, or otherwise unresolved.</p></div>
        </div>
        <p>A failed required criterion produces <strong>Likely ineligible</strong>. All required criteria passing produces <strong>Potentially eligible</strong>. Any unresolved required criterion produces <strong>Needs review</strong>.</p>
      </section>

      <section className="help-section" id="research">
        <p className="eyebrow">Research workspaces</p>
        <h2>Use each research result for its intended task</h2>
        <div className="help-workflow-list">
          <div><h3>Dropout-risk research</h3><p>For a potentially eligible screening, record baseline and day-30 follow-up information, review the current research-risk estimate, and inspect factors associated with it. Model scenarios are non-causal and do not predict the effect of an intervention.</p></div>
          <div><h3>Cohort Atlas</h3><p>Use <strong>All patients</strong> to find saved patients and explore patient groups. Use <strong>Patient network</strong> to review the 5 nearest records for one patient. A group is not a diagnosis or risk class, and similarity is not eligibility evidence.</p></div>
          <div><h3>Eligibility assistant</h3><p>Select a patient to find relevant trials, review the criterion text that led to each result, and note possible matches, conflicts, and missing information. Run authoritative screening to create the recorded eligibility result.</p></div>
          <div><h3>Deterministic screening</h3><p>Use the saved criterion-by-criterion result as the authoritative record. Research estimates, groups, similar records, and generated summaries do not change it.</p></div>
        </div>
      </section>

      <section className="help-section" id="reports">
        <p className="eyebrow">Evidence-backed report</p>
        <h2>Download a screening report</h2>
        <p>Open a saved screening, review the patient, trial, result, criterion evidence, and missing information, then choose <strong>Download report</strong>. The PDF reflects that immutable saved screening.</p>
      </section>
    </div>
  </section>
}

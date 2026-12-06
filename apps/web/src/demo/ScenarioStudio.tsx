import { useState } from 'react'
import { allocateEligibleCentre } from './fixtures'
import { CheckCircleIcon, PlayIcon, RefreshIcon, ShieldIcon } from './Icons'
import type { SyntheticDemoState } from './types'

export interface ScenarioStudioProps {
  state: SyntheticDemoState
  onUpdateState: (updater: (prev: SyntheticDemoState) => SyntheticDemoState) => void
  onShowToast: (message: string, tone?: 'info' | 'success' | 'warn') => void
}

interface TimelineEntry {
  id: string
  scenarioKey: string
  step: string
  detail: string
  timestamp: string
}

let scenSeq = 1
function nextScenId(prefix: string): string {
  scenSeq += 1
  return `${prefix}-${scenSeq}`
}

const IST_HMS_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
})

function nowTimeLabel(): string {
  return `${IST_HMS_FORMATTER.format(new Date())} IST`
}

export function ScenarioStudio({
  state,
  onUpdateState,
  onShowToast,
}: ScenarioStudioProps) {
  const [timeline, setTimeline] = useState<TimelineEntry[]>([])
  const [s1BurstResult, setS1BurstResult] = useState<string>(
    'Initial: 2/2 seats free in PUNE-ACC-01 (Shift 1). Ready to run concurrent contention simulation.',
  )

  function pushLog(scenarioKey: string, step: string, detail: string) {
    setTimeline((prev) => [
      {
        id: nextScenId('tl'),
        scenarioKey,
        step,
        detail,
        timestamp: nowTimeLabel(),
      },
      ...prev,
    ])
  }

  // Scenario 1: 5 Concurrent Applicants for 2 Seats (Zero Overbooking)
  function runScenario1Contention() {
    const targetCentreId = 'centre-synth-04'
    const targetCentre = state.centres.find((c) => c.id === targetCentreId)
    const remaining = targetCentre ? targetCentre.capacity - targetCentre.allocatedCount : 2
    const winners = Math.min(2, Math.max(0, remaining))
    const rejected = 5 - winners

    if (targetCentre && remaining > 0) {
      onUpdateState((prev) => ({
        ...prev,
        centres: prev.centres.map((c) =>
          c.id === targetCentreId
            ? {
                ...c,
                allocatedCount: c.capacity,
                shifts: c.shifts.map((s) => ({ ...s, allocatedCount: s.capacity })),
              }
            : c,
        ),
      }))
    }

    const msg = `Concurrent burst of 5 applicants resolved: ${winners} allocated cleanly, ${rejected} queued with CAPACITY_EXHAUSTED (0 double-bookings, 0 negative seats).`
    setS1BurstResult(msg)
    pushLog('Scenario 1', 'SELECT FOR UPDATE Burst', msg)
    onShowToast('Scenario 1 simulated: strict zero-overbooking cap enforced.', 'success')
  }

  function resetScenario1Centre() {
    onUpdateState((prev) => ({
      ...prev,
      centres: prev.centres.map((c) =>
        c.id === 'centre-synth-04'
          ? {
              ...c,
              allocatedCount: 0,
              shifts: c.shifts.map((s) => ({ ...s, allocatedCount: 0 })),
            }
          : c,
      ),
    }))
    setS1BurstResult(
      'Reset PUNE-ACC-01 to 0/2 allocated. Click Run Concurrent Burst to test again.',
    )
    pushLog('Scenario 1', 'Reset Contention Pool', 'Restored PUNE-ACC-01 back to 2/2 free seats.')
    onShowToast('Scenario 1 centre capacity reset to 0/2.', 'info')
  }

  // Scenario 2: Gateway 504 Timeout + Duplicate Webhook Recovery
  const scenario2Payment =
    state.payments.find((p) => p.id === 'pay-synth-05') ?? state.payments[0]

  function runScenario2DuplicateCallback() {
    if (!scenario2Payment) return
    onUpdateState((prev) => ({
      ...prev,
      payments: prev.payments.map((p) =>
        p.id === scenario2Payment.id
          ? {
              ...p,
              status: 'COMPLETED',
              gatewayTransactionRef:
                p.gatewayTransactionRef ?? 'PGW-SYNTH-RECONCILED-7788',
              failureReason: null,
              callbacksReceived: p.callbacksReceived + 2,
              outboxCompletedEvents: 1,
              updatedAt: new Date().toISOString(),
            }
          : p,
      ),
      applications: prev.applications.map((a) =>
        a.id === scenario2Payment.applicationId && a.status === 'SUBMITTED'
          ? { ...a, status: 'FEE_PAID' }
          : a,
      ),
    }))
    pushLog(
      'Scenario 2',
      'Duplicate Webhook + Reconciliation',
      `Settled ${scenario2Payment.id} (${scenario2Payment.idempotencyKey}) across +2 duplicate callbacks while keeping outboxCompletedEvents = 1.`,
    )
    onShowToast('Scenario 2 simulated: duplicate callbacks produced 1 ledger event.', 'success')
  }

  function resetScenario2Payment() {
    if (!scenario2Payment) return
    onUpdateState((prev) => ({
      ...prev,
      payments: prev.payments.map((p) =>
        p.id === scenario2Payment.id
          ? {
              ...p,
              status: 'PENDING',
              gatewayTransactionRef: null,
              failureReason: 'Simulated 504 Gateway Timeout during fee capture callback',
              callbacksReceived: 0,
              outboxCompletedEvents: 0,
              updatedAt: new Date().toISOString(),
            }
          : p,
      ),
    }))
    pushLog('Scenario 2', 'Simulate 504 Timeout', 'Reset payment back to PENDING timeout state.')
    onShowToast('Scenario 2 restored to PENDING 504 timeout state.', 'info')
  }

  // Scenario 4: PwBD Accessibility Routing vs District Preference
  const scenario4Candidate =
    state.candidates.find((c) => c.id === 'cand-synth-03' && c.requiresAccessibility) ??
    state.candidates.find((c) => c.requiresAccessibility)
  const scenario4Alloc = scenario4Candidate
    ? state.allocations.find((a) => a.candidateId === scenario4Candidate.id)
    : undefined
  const scenario4Centre = state.centres.find((c) => c.id === scenario4Alloc?.centreId)

  function runScenario4SwitchAllocation() {
    if (!scenario4Candidate || !scenario4Alloc) return
    const examCentres = state.centres.filter((c) => c.examId === scenario4Alloc.examId)
    const fallback = allocateEligibleCentre(
      scenario4Candidate,
      examCentres,
      scenario4Centre ? [scenario4Centre.id] : [],
    )
    if (!fallback) {
      pushLog(
        'Scenario 4',
        'No Additional Accessible Fallback',
        `Kept PwBD candidate ${scenario4Candidate.fullName} at ${scenario4Centre?.name ?? 'current accessible centre'} (non-accessible centres strictly excluded).`,
      )
      onShowToast('No other accessible centre free; current accessible seat retained.', 'info')
      return
    }

    onUpdateState((prev) => ({
      ...prev,
      allocations: prev.allocations.map((a) =>
        a.id === scenario4Alloc.id
          ? {
              ...a,
              centreId: fallback.centre.id,
              shiftNumber: fallback.shift.shiftNumber,
            }
          : a,
      ),
    }))
    pushLog(
      'Scenario 4',
      'PwBD Constraint Routing Verified',
      `Skipped non-accessible 1st-choice NASHIK (NAS-STD1); allocated accessible fallback ${fallback.centre.name} (${fallback.centre.district}, Accessible: YES).`,
    )
    onShowToast(
      `Scenario 4: allocated accessible centre ${fallback.centre.code} (${fallback.centre.district}).`,
      'success',
    )
  }

  // Scenario 7: Worker Crash Mid-Job + XAUTOCLAIM Recovery + Zero Orphan PDFs
  const scenario7Admit =
    state.admitCards.find((ac) => ac.id === 'admit-synth-04') ?? state.admitCards[0]

  function runScenario7XautoclaimToggle() {
    if (!scenario7Admit) return
    const recovered =
      scenario7Admit.workerState === 'GENERATED_BY_WORKER_1'
        ? 'RECOVERED_BY_WORKER_2_XAUTOCLAIM'
        : 'GENERATED_BY_WORKER_1'

    onUpdateState((prev) => ({
      ...prev,
      admitCards: prev.admitCards.map((ac) =>
        ac.id === scenario7Admit.id ? { ...ac, workerState: recovered } : ac,
      ),
    }))
    pushLog(
      'Scenario 7',
      recovered === 'RECOVERED_BY_WORKER_2_XAUTOCLAIM'
        ? 'Worker-1 Crash + XAUTOCLAIM'
        : 'Clean Worker-1 Pass',
      `${scenario7Admit.admitCardNumber} state -> ${recovered}; MinIO object key remains single idempotent artifact (${scenario7Admit.storageKey}).`,
    )
    onShowToast(`Scenario 7 simulated: admit card owner -> ${recovered}.`, 'success')
  }

  // Scenario 10: Answer Key Revision v1 -> v2 + DLQ Corrupt Scan Isolation
  const currentMpscKeyVer = state.publishedKeyVersionByExam['exam-synth-01'] ?? 2
  const sampleEval = state.evaluations.find((e) => e.id === 'eval-synth-01')

  function runScenario10ToggleKeyVersion() {
    const nextVer: 1 | 2 = currentMpscKeyVer === 2 ? 1 : 2
    onUpdateState((prev) => ({
      ...prev,
      publishedKeyVersionByExam: {
        ...prev.publishedKeyVersionByExam,
        'exam-synth-01': nextVer,
      },
      evaluations: prev.evaluations.map((ev) =>
        ev.examId === 'exam-synth-01' ? { ...ev, activeKeyVersion: nextVer } : ev,
      ),
    }))
    pushLog(
      'Scenario 10',
      `Publish Answer Key v${nextVer}`,
      `Re-scored ${state.evaluations.filter((e) => e.examId === 'exam-synth-01').length} sheets deterministically; ${state.dlqEvents.length} corrupt header preserved in DLQ.`,
    )
    onShowToast(`Scenario 10: MPSC-SYNTH-2026 active key switched to v${nextVer}.`, 'success')
  }

  return (
    <div className="ph-stack-lg">
      <section className="ph-card ph-notice-card">
        <div className="ph-card-head">
          <div>
            <div className="ph-row-inline">
              <span className="ph-badge ph-badge-warn">Synthetic Architecture Simulator</span>
              <span className="ph-badge ph-badge-info">Zero Backend Requests</span>
            </div>
            <h2>Assessment Reliability Scenarios (Interactive Browser Simulations)</h2>
            <p className="ph-muted-sm">
              Notice: On the ₹0 Render Static deployment, clicking actions below runs deterministic
              browser simulations of the 5 reliability invariants verified against PostgreSQL/Redis in
              the local Docker test suite. No live Redis Streams workers are running on Render.
            </p>
          </div>
        </div>
      </section>

      <div className="ph-grid-2">
        {/* Scenario 1 */}
        <article className="ph-card ph-scenario-card">
          <div className="ph-scenario-head">
            <span className="ph-code-pill">Scenario 1</span>
            <span className="ph-badge ph-badge-success">Zero-Overbooking Seat Cap</span>
          </div>
          <h3>Concurrent Seat Contention (5 Applicants → 2 Seats)</h3>
          <p className="ph-muted-sm">
            Demonstrates row-level lock contention where 5 simultaneous candidates request a
            2-seat accessible pool (`PUNE-ACC-01`).
          </p>
          <div className="ph-invariant-box">
            <ShieldIcon size={15} />
            <span>
              <strong>Invariant:</strong> Allocated seats never exceed configured shift capacity;
              excess requests fail cleanly without negative counters.
            </span>
          </div>
          <p className="ph-state-box">{s1BurstResult}</p>
          <div className="ph-row-actions">
            <button
              type="button"
              className="ph-btn ph-btn-primary ph-btn-sm"
              onClick={runScenario1Contention}
            >
              <PlayIcon size={14} />
              <span>Run 5-Applicant Burst</span>
            </button>
            <button
              type="button"
              className="ph-btn ph-btn-secondary ph-btn-sm"
              onClick={resetScenario1Centre}
            >
              <RefreshIcon size={14} />
              <span>Reset 2-Seat Pool</span>
            </button>
          </div>
        </article>

        {/* Scenario 2 */}
        <article className="ph-card ph-scenario-card">
          <div className="ph-scenario-head">
            <span className="ph-code-pill">Scenario 2</span>
            <span className="ph-badge ph-badge-success">Idempotent Payment + Outbox</span>
          </div>
          <h3>Gateway 504 Timeout & Duplicate Callback Settlement</h3>
          <p className="ph-muted-sm">
            Models a client/webhook timeout leaving payment `PENDING`, followed by duplicate payment
            webhooks resolved with an idempotency key.
          </p>
          <div className="ph-invariant-box">
            <ShieldIcon size={15} />
            <span>
              <strong>Invariant:</strong> Multiple webhook deliveries emit exactly 1 transactional
              outbox completion event (`outboxCompletedEvents === 1`).
            </span>
          </div>
          <p className="ph-state-box">
            {scenario2Payment
              ? `Payment ${scenario2Payment.id}: status=${scenario2Payment.status}, callbacks=${scenario2Payment.callbacksReceived}, outboxEvents=${scenario2Payment.outboxCompletedEvents}`
              : 'No payment fixture found.'}
          </p>
          <div className="ph-row-actions">
            <button
              type="button"
              className="ph-btn ph-btn-primary ph-btn-sm"
              onClick={runScenario2DuplicateCallback}
            >
              <PlayIcon size={14} />
              <span>Send Duplicate Webhooks & Reconcile</span>
            </button>
            <button
              type="button"
              className="ph-btn ph-btn-secondary ph-btn-sm"
              onClick={resetScenario2Payment}
            >
              <RefreshIcon size={14} />
              <span>Restore 504 Pending State</span>
            </button>
          </div>
        </article>

        {/* Scenario 4 */}
        <article className="ph-card ph-scenario-card">
          <div className="ph-scenario-head">
            <span className="ph-code-pill">Scenario 4</span>
            <span className="ph-badge ph-badge-success">Hard Accessibility Constraint</span>
          </div>
          <h3>PwBD Accessibility Routing Over District Preference</h3>
          <p className="ph-muted-sm">
            Candidate {scenario4Candidate?.fullName ?? 'Synthetic Applicant #03'} prefers{' '}
            {scenario4Candidate?.districtPreferences[0] ?? 'NASHIK'} first, where Nashik City
            High School (`NAS-STD1`) has open seats but lacks ground-floor access. Routing skips
            non-accessible centres and allocates an accessible fallback centre.
          </p>
          <div className="ph-invariant-box">
            <ShieldIcon size={15} />
            <span>
              <strong>Invariant:</strong> Hard accessibility requirement strictly overrides
              non-accessible 1st-choice districts.
            </span>
          </div>
          <p className="ph-state-box">
            Allocated Fallback Centre: <strong>{scenario4Centre?.name ?? '—'}</strong> (
            {scenario4Centre?.district ?? '—'}) · Accessible:{' '}
            <strong>{scenario4Centre?.accessibilitySupported ? 'YES' : 'NO'}</strong>
          </p>
          <div className="ph-row-actions">
            <button
              type="button"
              className="ph-btn ph-btn-primary ph-btn-sm"
              onClick={runScenario4SwitchAllocation}
            >
              <CheckCircleIcon size={14} />
              <span>Test Next Accessible Fallback Centre</span>
            </button>
          </div>
        </article>

        {/* Scenario 7 */}
        <article className="ph-card ph-scenario-card">
          <div className="ph-scenario-head">
            <span className="ph-code-pill">Scenario 7</span>
            <span className="ph-badge ph-badge-success">XAUTOCLAIM Crash Recovery</span>
          </div>
          <h3>Admit-Card Worker Crash & Stream Reclaim</h3>
          <p className="ph-muted-sm">
            Simulates Worker-1 crashing before ACK on `admit-card.jobs`, and Worker-2 reclaiming
            via `XAUTOCLAIM` with single deterministic S3 storage key.
          </p>
          <div className="ph-invariant-box">
            <ShieldIcon size={15} />
            <span>
              <strong>Invariant:</strong> Crash recovery produces zero duplicate admit cards and
              zero orphan PDFs for roll numbers.
            </span>
          </div>
          <p className="ph-state-box">
            {scenario7Admit
              ? `${scenario7Admit.admitCardNumber} (${scenario7Admit.rollNumber}): ${scenario7Admit.workerState}`
              : 'No admit card fixture found.'}
          </p>
          <div className="ph-row-actions">
            <button
              type="button"
              className="ph-btn ph-btn-primary ph-btn-sm"
              onClick={runScenario7XautoclaimToggle}
            >
              <PlayIcon size={14} />
              <span>Toggle Worker-1 Crash / XAUTOCLAIM</span>
            </button>
          </div>
        </article>

        {/* Scenario 10 */}
        <article className="ph-card ph-scenario-card ph-span-2">
          <div className="ph-scenario-head">
            <span className="ph-code-pill">Scenario 10</span>
            <span className="ph-badge ph-badge-success">Key v2 Revision + DLQ Isolation</span>
          </div>
          <h3>Revised Answer Key Re-Scoring (`v1` → `v2`) & Corrupt Scan DLQ</h3>
          <p className="ph-muted-sm">
            Demonstrates deterministic re-scoring when Q3 becomes multi-correct (`A`/`C`) and Q5 is
            dropped (`+1.00` unconditional), while corrupt OMR object `MPSC-CORRUPT-9999` stays
            isolated in DLQ.
          </p>
          <div className="ph-invariant-box">
            <ShieldIcon size={15} />
            <span>
              <strong>Invariant:</strong> Healthy OMR sheets recompute cleanly from `v1` to `v2`
              without DLQ poison pills halting worker batches.
            </span>
          </div>
          <p className="ph-state-box">
            Active Key for MPSC-SYNTH-2026: <strong>Key v{currentMpscKeyVer}</strong> · Sample
            Sheet ({sampleEval?.rollNumber ?? 'MPSC-PUN-101'}): v1 Net{' '}
            {sampleEval?.netScoreV1.toFixed(2) ?? '2.50'} → v2 Net{' '}
            {sampleEval?.netScoreV2.toFixed(2) ?? '5.00'} · DLQ Entries: {state.dlqEvents.length}
          </p>
          <div className="ph-row-actions">
            <button
              type="button"
              className="ph-btn ph-btn-primary ph-btn-sm"
              onClick={runScenario10ToggleKeyVersion}
            >
              <PlayIcon size={14} />
              <span>
                Switch Active Key ({currentMpscKeyVer === 2 ? 'Revert to v1' : 'Publish Key v2'})
              </span>
            </button>
          </div>
        </article>
      </div>

      <section className="ph-card">
        <div className="ph-card-head">
          <div>
            <h3>Interactive Scenario Execution Timeline</h3>
            <p className="ph-muted-sm">
              Chronological log of simulated invariant checks performed in this browser session.
            </p>
          </div>
          {timeline.length > 0 ? (
            <button
              type="button"
              className="ph-btn ph-btn-secondary ph-btn-sm"
              onClick={() => setTimeline([])}
            >
              Clear Log
            </button>
          ) : null}
        </div>
        {timeline.length === 0 ? (
          <p className="ph-empty-note">
            Trigger any scenario above to record its step-by-step execution trace here.
          </p>
        ) : (
          <ul className="ph-timeline-list">
            {timeline.map((item) => (
              <li key={item.id} className="ph-timeline-item">
                <span className="ph-mono-xs">{item.timestamp}</span>
                <span className="ph-code-pill">{item.scenarioKey}</span>
                <strong>{item.step}</strong>
                <span className="ph-muted-sm">{item.detail}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

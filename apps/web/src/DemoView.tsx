import { useState } from 'react'
import {
  createInitialSyntheticPayment,
  DEPLOYMENT_BOUNDARY_MATRIX,
  SYNTHETIC_ALLOCATIONS,
  SYNTHETIC_SCORES,
  type SyntheticPaymentState,
} from './demoFixtures'

type DemoTabId = 'candidate' | 'exams' | 'evaluation' | 'scenarios'

function badgeClassForDemoStatus(status: string): string {
  const upper = status.toUpperCase()
  if (['COMPLETED', 'ALLOCATED', 'PUBLISHED', 'SCHEDULED'].includes(upper)) return 'badge badge-ok'
  if (['PENDING', 'SUBMITTED', 'DRAFT', 'SUPERSEDED', 'UNSETTLED'].includes(upper)) return 'badge badge-warn'
  if (['FAILED', 'CANCELLED'].includes(upper)) return 'badge badge-err'
  return 'badge badge-neutral'
}

function nowTimeLabel(): string {
  return new Date().toLocaleTimeString()
}

export interface DemoViewProps {
  onSwitchToLive?: () => void
}

export function DemoView({ onSwitchToLive }: DemoViewProps) {
  const [activeTab, setActiveTab] = useState<DemoTabId>('candidate')
  const [synthPay, setSynthPay] = useState<SyntheticPaymentState>(createInitialSyntheticPayment)
  const [synthAllocSimulated, setSynthAllocSimulated] = useState(true)
  const [synthKeyVersion, setSynthKeyVersion] = useState<1 | 2>(2)
  const [synthDlqInjected, setSynthDlqInjected] = useState(true)

  const simulateGatewayTimeout = () => {
    setSynthPay((prev) => ({
      ...prev,
      gatewayLedgerStatus: 'COMPLETED',
      transactionRef: prev.transactionRef ?? 'SYNTH-PGW-TIMEOUT-0001',
      eventLog: [
        ...prev.eventLog,
        `[${nowTimeLabel()}] [SYNTHETIC] Gateway HTTP 504 timeout -> Payment stays PENDING (not falsely failed).`,
      ],
    }))
  }

  const simulateIdempotentCallback = (lateLabel: string) => {
    setSynthPay((prev) => {
      const txRef = prev.transactionRef ?? 'SYNTH-PGW-CB-0001'
      const firstSettlement = prev.status === 'PENDING'
      return {
        ...prev,
        status: 'COMPLETED',
        gatewayLedgerStatus: 'COMPLETED',
        transactionRef: txRef,
        callbacksProcessed: prev.callbacksProcessed + 1,
        outboxCompletedEvents: 1,
        eventLog: [
          ...prev.eventLog,
          `[${nowTimeLabel()}] [SYNTHETIC] ${lateLabel} -> idempotent=${String(!firstSettlement)}, status=COMPLETED, outboxCompletedEvents=1 (in-memory only).`,
        ],
      }
    })
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <h1>ParikshaHub</h1>
            <p>Static Synthetic Demo Mode (₹0 Render Hosting — No Live Backend Connected)</p>
          </div>
          <div className="health-strip">
            {onSwitchToLive && (
              <div className="mode-switch">
                <button type="button" className="btn btn-primary" disabled>
                  Synthetic Demo
                </button>
                <button type="button" className="btn" onClick={onSwitchToLive}>
                  Live Local APIs
                </button>
              </div>
            )}
            <span className="health-pill">
              <span className="dot dot-pending" />
              Static UI (Synthetic Data)
            </span>
            <span className="health-pill">
              <span className="dot dot-down" />
              DB / Redis / MinIO / Workers: Local Docker Only
            </span>
          </div>
        </div>
      </header>

      <div className="mode-banner" role="status">
        <div className="mode-banner-inner">
          <span>
            <strong>SYNTHETIC FREE DEMO MODE:</strong> Hosted on Render Static Tier (₹0/month). No backend servers,
            PostgreSQL, Redis, MinIO, or background workers are deployed here. All records shown are{' '}
            <strong>synthetic sample data</strong> with zero real PII or real financial transactions. Run{' '}
            <code>docker compose up -d --build</code> locally to use Live Local APIs.
          </span>
        </div>
      </div>

      <nav className="nav-tabs" aria-label="Primary Views">
        <div className="nav-tabs-inner">
          <button
            type="button"
            className={`tab-btn ${activeTab === 'candidate' ? 'active' : ''}`}
            onClick={() => setActiveTab('candidate')}
          >
            Candidate &amp; Payment
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === 'exams' ? 'active' : ''}`}
            onClick={() => setActiveTab('exams')}
          >
            Allocation &amp; Admit Cards
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === 'evaluation' ? 'active' : ''}`}
            onClick={() => setActiveTab('evaluation')}
          >
            Scanning &amp; Evaluation
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === 'scenarios' ? 'active' : ''}`}
            onClick={() => setActiveTab('scenarios')}
          >
            Admin Scenarios &amp; Health
          </button>
        </div>
      </nav>

      <main className="main-content">
        {activeTab === 'candidate' && (
          <div className="grid-2">
            <section className="card">
              <h2>
                [SYNTHETIC] Scenario 1 — Payment Timeout &amp; Idempotent Callbacks{' '}
                <span className="badge badge-warn">SIMULATED IN BROWSER</span>
              </h2>
              <p className="muted">
                Demonstrates how `payment-worker` and `application-service` handle a gateway 504 timeout followed by
                duplicate and +1h-late callbacks without creating duplicate payments or downstream events.
              </p>
              <div className="kv-grid">
                <div className="kv-item">
                  <div className="k">Applicant (Synthetic)</div>
                  <div className="v">{synthPay.applicantLabel}</div>
                </div>
                <div className="kv-item">
                  <div className="k">Placeholder Email</div>
                  <div className="v mono">{synthPay.syntheticEmail}</div>
                </div>
                <div className="kv-item">
                  <div className="k">Payment Status</div>
                  <div className="v">
                    <span className={badgeClassForDemoStatus(synthPay.status)}>{synthPay.status}</span>
                  </div>
                </div>
                <div className="kv-item">
                  <div className="k">Outbox `PaymentCompleted`</div>
                  <div className="v">
                    {synthPay.outboxCompletedEvents} (callbacks: {synthPay.callbacksProcessed})
                  </div>
                </div>
              </div>
              <div className="row-actions">
                <button type="button" className="btn btn-secondary" onClick={simulateGatewayTimeout}>
                  1. Simulate 504 Timeout
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => simulateIdempotentCallback('Success Callback #1')}
                >
                  2. Simulate Callback #1
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => simulateIdempotentCallback('Duplicate Callback (+1h Late)')}
                >
                  3. Simulate +1h Late Callback
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => setSynthPay(createInitialSyntheticPayment())}
                >
                  Reset Simulation
                </button>
              </div>
            </section>

            <section className="card">
              <h2>[SYNTHETIC] Simulated Trace &amp; Payment State</h2>
              <pre className="json-pre">
                {JSON.stringify(
                  {
                    mode: 'SYNTHETIC_DEMO_ONLY',
                    realDatabaseWrite: false,
                    ...synthPay,
                  },
                  null,
                  2,
                )}
              </pre>
            </section>
          </div>
        )}

        {activeTab === 'exams' && (
          <section className="card">
            <h2>
              [SYNTHETIC] Scenarios 2 &amp; 4 — Deterministic Allocation &amp; XAUTOCLAIM Recovery{' '}
              <span className="badge badge-warn">SIMULATED DATA</span>
            </h2>
            <p className="muted">
              No real PostgreSQL or MinIO bucket is attached in Static Demo Mode. Sample rows reflect how the real
              local `allocation-worker` and `admit-card-worker` enforce district preferences, accessibility
              reservation, and pending recovery (`XAUTOCLAIM`).
            </p>
            <div className="row-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setSynthAllocSimulated((v) => !v)}
              >
                {synthAllocSimulated ? 'Show Mid-Batch Crash Snapshot' : 'Simulate XAUTOCLAIM Recovery'}
              </button>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Roll Number</th>
                    <th>Applicant (Synthetic)</th>
                    <th>District Prefs</th>
                    <th>Assigned Centre / Shift</th>
                    <th>Worker Recovery State</th>
                    <th>Simulated MinIO Key</th>
                  </tr>
                </thead>
                <tbody>
                  {SYNTHETIC_ALLOCATIONS.map((row) => (
                    <tr key={row.rollNumber}>
                      <td className="mono">{row.rollNumber}</td>
                      <td>
                        {row.applicantLabel}{' '}
                        {row.requiresAccessibility ? <span className="badge badge-ok">Accessible Need</span> : null}
                      </td>
                      <td>{row.districtPreference}</td>
                      <td>
                        {row.centreCode} ({row.centreDistrict}) — Shift {row.shiftNumber}, Seat {row.seatNumber}
                      </td>
                      <td>
                        <span
                          className={
                            row.recoveryState === 'INITIAL_WORKER' || synthAllocSimulated
                              ? 'badge badge-ok'
                              : 'badge badge-warn'
                          }
                        >
                          {row.recoveryState === 'INITIAL_WORKER'
                            ? 'COMPLETED_BY_WORKER_1'
                            : synthAllocSimulated
                              ? 'RECOVERED_BY_WORKER_2_XAUTOCLAIM'
                              : 'PENDING_IN_REDIS_PEL'}
                        </span>
                      </td>
                      <td className="mono">{row.simulatedAdmitCardKey}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {activeTab === 'evaluation' && (
          <section className="card">
            <h2>
              [SYNTHETIC] Scenarios 7 &amp; 10 — DLQ Isolation, Revised Key v2 &amp; Shift Normalisation{' '}
              <span className="badge badge-warn">SIMULATED DATA</span>
            </h2>
            <p className="muted">
              Illustrates DLQ isolation of a corrupt OMR scan alongside key revision (`v1` -&gt; `v2` with multi-answer
              acceptance and dropped question +1 bonus) and 2dp shift normalisation.
            </p>
            <div className="row-actions">
              <button
                type="button"
                className={`btn ${synthKeyVersion === 1 ? 'btn-primary' : ''}`}
                onClick={() => setSynthKeyVersion(1)}
              >
                View Key v1 Scores
              </button>
              <button
                type="button"
                className={`btn ${synthKeyVersion === 2 ? 'btn-primary' : ''}`}
                onClick={() => setSynthKeyVersion(2)}
              >
                View Revised Key v2 + Diff
              </button>
              <button type="button" className="btn" onClick={() => setSynthDlqInjected((v) => !v)}>
                {synthDlqInjected ? 'Corrupt Scan Status: Isolated in :dlq (1)' : 'Show Valid Batch Only'}
              </button>
            </div>
            {synthDlqInjected && (
              <div className="notice notice-warn" style={{ marginTop: '0.75rem' }}>
                <strong>[SYNTHETIC DLQ SAMPLE]:</strong> 1 malformed/corrupt scan routed to{' '}
                <code>parikshahub:events:evaluations:dlq</code> (`PermanentScoringError`) while 3/3 valid synthetic
                sheets completed scoring.
              </div>
            )}
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Roll Number</th>
                    <th>Shift</th>
                    <th>Key Version</th>
                    <th>Net Raw Score</th>
                    <th>Normalised (2dp)</th>
                    <th>Revision Explanation</th>
                  </tr>
                </thead>
                <tbody>
                  {SYNTHETIC_SCORES.map((s) => (
                    <tr key={s.rollNumber}>
                      <td className="mono">{s.rollNumber}</td>
                      <td>{s.shiftNumber}</td>
                      <td>v{synthKeyVersion}</td>
                      <td>{synthKeyVersion === 1 ? s.rawV1 : s.rawV2}</td>
                      <td>{synthKeyVersion === 1 ? s.normV1 : s.normV2}</td>
                      <td>{synthKeyVersion === 1 ? 'Baseline v1 scoring (+1 / -0.25 / 0)' : s.diffSummary}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {activeTab === 'scenarios' && (
          <>
            <section className="card">
              <h2>Deployment Boundary: Render ₹0 Static Tier vs Local Docker Stack</h2>
              <p className="muted">
                Backend APIs, PostgreSQL, Redis, MinIO, and Redis Streams workers are intentionally{' '}
                <strong>not</strong> hosted on Render&apos;s free tier (no free background workers, expiring free DB,
                no auth/RBAC yet). Full verification runs locally via Docker Compose and Node test runners.
              </p>
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Component</th>
                      <th>Public Render ₹0</th>
                      <th>Local Docker Stack</th>
                      <th>Reason / Boundary</th>
                    </tr>
                  </thead>
                  <tbody>
                    {DEPLOYMENT_BOUNDARY_MATRIX.map((item) => (
                      <tr key={item.component}>
                        <td>{item.component}</td>
                        <td>
                          <span
                            className={item.renderHosted.startsWith('YES') ? 'badge badge-ok' : 'badge badge-err'}
                          >
                            {item.renderHosted}
                          </span>
                        </td>
                        <td className="mono">{item.localDockerOnly}</td>
                        <td>{item.notes}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="card">
              <h2>Local Full-Stack &amp; E2E Scenario Commands</h2>
              <pre className="json-pre">
                {[
                  '# 1. Start full 19-container local stack:',
                  'cp .env.example .env && docker compose up -d --build',
                  '',
                  '# 2. Run all 5 mandatory assessment scenarios (isolated parikshahub_test DB):',
                  'npm run scenarios',
                  '',
                  '# 3. Run DLQ & seeded randomized invariant suites:',
                  'npm run test:invariants',
                ].join('\n')}
              </pre>
            </section>
          </>
        )}
      </main>
    </div>
  )
}

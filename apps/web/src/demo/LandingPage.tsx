import {
  AwardIcon,
  BuildingIcon,
  CheckCircleIcon,
  CreditCardIcon,
  FileCheckIcon,
  PlayIcon,
  QrCodeIcon,
  ShieldIcon,
  SlidersIcon,
  UserIcon,
} from './Icons'
import { DEPLOYMENT_BOUNDARY_ROWS, formatExamDateIst } from './fixtures'
import type { SyntheticDemoState } from './types'

export interface LandingPageProps {
  state: SyntheticDemoState
  onNavigate: (path: string) => void
  onSelectExamAndApply: (examId: string) => void
}

function formatInr(paise: number): string {
  return `₹${(paise / 100).toFixed(0)}`
}

export function LandingPage({
  state,
  onNavigate,
  onSelectExamAndApply,
}: LandingPageProps) {
  const totalSeats = state.centres.reduce((sum, c) => sum + c.capacity, 0)
  const allocatedSeats = state.centres.reduce((sum, c) => sum + c.allocatedCount, 0)

  const pipelineSteps = [
    {
      step: '01',
      title: 'Candidate Intake & Validation',
      detail: 'Registration, PwBD accessibility flagging, and district priority matching.',
      icon: <UserIcon size={18} />,
    },
    {
      step: '02',
      title: 'Idempotent Fee Settlement',
      detail: 'Transactional outbox protection against gateway 504 timeouts & duplicate callbacks.',
      icon: <CreditCardIcon size={18} />,
    },
    {
      step: '03',
      title: 'Centre & Shift Allocation',
      detail: 'Seat-cap enforcement with accessibility routing and printable QR admit card preview.',
      icon: <QrCodeIcon size={18} />,
    },
    {
      step: '04',
      title: 'OMR Evaluation & Key v2 Revision',
      detail: 'Deterministic scoring, DLQ isolation, shift normalisation, and mark-diff audit.',
      icon: <AwardIcon size={18} />,
    },
  ]

  return (
    <div className="ph-stack-lg">
      <section className="ph-hero">
        <div className="ph-hero-main">
          <div className="ph-hero-eyebrow">
            <ShieldIcon size={15} />
            <span>Public Examination & Recruitment Operations Portal — Static Demo</span>
          </div>
          <h1>ParikshaHub End-to-End Examination Platform</h1>
          <p className="ph-hero-lead">
            Explore the full public-sector recruitment lifecycle—from candidate registration and
            idempotent fee settlement to centre-shift seat allocation, printable QR e-admit cards,
            OMR answer evaluation, and revised answer key re-scoring—all running safely in your
            browser using synthetic fixture data.
          </p>
          <div className="ph-hero-actions">
            <button
              type="button"
              className="ph-btn ph-btn-accent"
              onClick={() => onNavigate('/candidate/dashboard')}
            >
              <UserIcon size={16} />
              <span>Open Candidate Portal</span>
            </button>
            <button
              type="button"
              className="ph-btn ph-btn-outline-light"
              onClick={() => onNavigate('/admin/overview')}
            >
              <SlidersIcon size={16} />
              <span>Open Admin Console</span>
            </button>
            <button
              type="button"
              className="ph-btn ph-btn-outline-light"
              onClick={() => onNavigate('/scenarios')}
            >
              <PlayIcon size={16} />
              <span>Run 5 Architecture Scenarios</span>
            </button>
          </div>
        </div>

        <aside className="ph-hero-metrics" aria-label="Synthetic Portal Snapshot">
          <div className="ph-hero-metric">
            <span className="ph-metric-label">Active Examinations</span>
            <strong>{state.exams.length}</strong>
            <span className="ph-metric-sub">2026 Synthetic Cycles</span>
          </div>
          <div className="ph-hero-metric">
            <span className="ph-metric-label">Registered Profiles</span>
            <strong>{state.candidates.length}</strong>
            <span className="ph-metric-sub">Browser localStorage</span>
          </div>
          <div className="ph-hero-metric">
            <span className="ph-metric-label">Seat Utilisation</span>
            <strong>
              {allocatedSeats}/{totalSeats}
            </strong>
            <span className="ph-metric-sub">{state.centres.length} Verified Centres</span>
          </div>
          <div className="ph-hero-metric">
            <span className="ph-metric-label">Evaluated Sheets</span>
            <strong>{state.evaluations.length}</strong>
            <span className="ph-metric-sub">Key v1 & v2 Audited</span>
          </div>
        </aside>
      </section>

      <section className="ph-card" aria-labelledby="ph-pipeline-heading">
        <div className="ph-card-head">
          <div>
            <h2 id="ph-pipeline-heading">Recruitment & Examination Orchestration Lifecycle</h2>
            <p className="ph-muted-sm">
              Every stage maintains strict state transitions, auditability, and fault tolerance in
              the full backend stack; simulated interactively here with synthetic data.
            </p>
          </div>
        </div>
        <div className="ph-grid-4">
          {pipelineSteps.map((item) => (
            <article key={item.step} className="ph-step-tile">
              <div className="ph-step-top">
                <span className="ph-step-num">{item.step}</span>
                <span className="ph-step-icon">{item.icon}</span>
              </div>
              <h3>{item.title}</h3>
              <p>{item.detail}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="ph-card" aria-labelledby="ph-open-exams-heading">
        <div className="ph-card-head">
          <div>
            <h2 id="ph-open-exams-heading">Notified Examinations (Synthetic Demo Directory)</h2>
            <p className="ph-muted-sm">
              Select any recruitment cycle below to inspect eligibility, apply as a candidate, or
              review key-revised scorecards.
            </p>
          </div>
          <button
            type="button"
            className="ph-btn ph-btn-secondary"
            onClick={() => onNavigate('/candidate/exams')}
          >
            <FileCheckIcon size={16} />
            <span>Browse Full Catalogue</span>
          </button>
        </div>

        <div className="ph-grid-3">
          {state.exams.map((exam) => {
            const examCentres = state.centres.filter((c) => c.examId === exam.id)
            const examApps = state.applications.filter((a) => a.examId === exam.id)
            return (
              <article key={exam.id} className="ph-exam-card">
                <div className="ph-exam-card-head">
                  <span className="ph-code-pill">{exam.code}</span>
                  <span
                    className={`ph-badge ${
                      exam.status === 'OPEN'
                        ? 'ph-badge-success'
                        : exam.status === 'RESULTS_PUBLISHED'
                          ? 'ph-badge-info'
                          : 'ph-badge-neutral'
                    }`}
                  >
                    {exam.status.replace('_', ' ')}
                  </span>
                </div>
                <h3>{exam.title}</h3>
                <p className="ph-muted-sm">{exam.department}</p>
                <dl className="ph-kv-mini">
                  <div>
                    <dt>Exam Date (IST)</dt>
                    <dd>{formatExamDateIst(exam.scheduledDate)}</dd>
                  </div>
                  <div>
                    <dt>Deadline (IST)</dt>
                    <dd>{formatExamDateIst(exam.applicationDeadline)}</dd>
                  </div>
                  <div>
                    <dt>Exam Fee</dt>
                    <dd>{formatInr(exam.feeInPaise)}</dd>
                  </div>
                  <div>
                    <dt>Shift Times &amp; Centres</dt>
                    <dd>
                      {examCentres[0]?.shifts.map((s) => s.label).join(' · ') ||
                        `${exam.shiftCount} shifts`}{' '}
                      · {examCentres.length} centres ({examApps.length} apps)
                    </dd>
                  </div>
                </dl>
                <p className="ph-eligibility-text">{exam.eligibility}</p>
                <div className="ph-card-actions">
                  <button
                    type="button"
                    className="ph-btn ph-btn-primary ph-btn-sm"
                    onClick={() => onSelectExamAndApply(exam.id)}
                  >
                    <CheckCircleIcon size={15} />
                    <span>
                      {exam.status === 'RESULTS_PUBLISHED'
                        ? 'Inspect Results / Apply'
                        : 'Apply in Candidate Portal'}
                    </span>
                  </button>
                </div>
              </article>
            )
          })}
        </div>
      </section>

      <section className="ph-card" aria-labelledby="ph-boundary-heading">
        <div className="ph-card-head">
          <div>
            <h2 id="ph-boundary-heading">
              <BuildingIcon size={18} />
              <span>Static Demo Architecture & Zero-Cost Deployment Boundary</span>
            </h2>
            <p className="ph-muted-sm">
              This public deployment runs exclusively in <code>VITE_APP_MODE=demo</code> as a
              static site with zero live backend API requests, zero database writes, and placeholder
              fixture identities only.
            </p>
          </div>
        </div>
        <div className="ph-table-wrap">
          <table className="ph-table">
            <thead>
              <tr>
                <th>Platform Layer</th>
                <th>Public Render ₹0 Static</th>
                <th>Local Docker Stack</th>
                <th>Boundary Rationale</th>
              </tr>
            </thead>
            <tbody>
              {DEPLOYMENT_BOUNDARY_ROWS.map((row) => (
                <tr key={row.component}>
                  <td>
                    <strong>{row.component}</strong>
                  </td>
                  <td>
                    <span
                      className={`ph-badge ${
                        row.renderHosted.startsWith('YES') ? 'ph-badge-success' : 'ph-badge-neutral'
                      }`}
                    >
                      {row.renderHosted}
                    </span>
                  </td>
                  <td className="ph-mono-xs">{row.localDocker}</td>
                  <td>{row.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  )
}

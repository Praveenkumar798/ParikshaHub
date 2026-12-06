import { useState, type FormEvent } from 'react'
import {
  AlertTriangleIcon,
  AwardIcon,
  BellIcon,
  BuildingIcon,
  CheckCircleIcon,
  CreditCardIcon,
  FileCheckIcon,
  PlayIcon,
  QrCodeIcon,
  RefreshIcon,
  SearchIcon,
  ShieldIcon,
  SlidersIcon,
} from './Icons'
import { ConfirmModal } from './ConfirmModal'
import { HorizontalBarChart, ScoreComparisonChart } from './Charts'
import { DEPLOYMENT_BOUNDARY_ROWS } from './fixtures'
import type {
  DistrictCode,
  SyntheticDemoState,
  SyntheticExam,
  SyntheticExamCentre,
} from './types'

export type AdminSection =
  | 'overview'
  | 'candidates'
  | 'exams-centres'
  | 'payments-admit'
  | 'evaluation-keys'
  | 'system'

export interface AdminDashboardProps {
  section: AdminSection
  state: SyntheticDemoState
  onNavigate: (path: string) => void
  onUpdateState: (updater: (prev: SyntheticDemoState) => SyntheticDemoState) => void
  onShowToast: (message: string, tone?: 'info' | 'success' | 'warn') => void
}

const DISTRICTS: DistrictCode[] = ['PUNE', 'MUMBAI', 'NAGPUR', 'NASHIK']

let adminIdSeq = 500
function nextAdminId(prefix: string): string {
  adminIdSeq += 1
  return `${prefix}-${adminIdSeq}`
}

function nowIso(): string {
  return new Date().toISOString()
}

function formatInr(paise: number): string {
  return `₹${(paise / 100).toFixed(0)}`
}

export function AdminDashboard({
  section,
  state,
  onNavigate,
  onUpdateState,
  onShowToast,
}: AdminDashboardProps) {
  // Search & filter states
  const [candSearch, setCandSearch] = useState('')
  const [candCategoryFilter, setCandCategoryFilter] = useState('ALL')
  const [payFilter, setPayFilter] = useState('ALL')

  // Create exam form state
  const [examCode, setExamCode] = useState('')
  const [examTitle, setExamTitle] = useState('')
  const [examDept, setExamDept] = useState('')
  const [examDate, setExamDate] = useState('2027-02-14')
  const [examDeadline, setExamDeadline] = useState('2027-01-20')
  const [examFeeRupees, setExamFeeRupees] = useState('600')
  const [examEligibility, setExamEligibility] = useState(
    'Graduate from recognised university (Synthetic Placeholder Rule)',
  )
  const [examFormError, setExamFormError] = useState<string | null>(null)

  // Create centre form state
  const [centreExamId, setCentreExamId] = useState(state.exams[0]?.id ?? '')
  const [centreCode, setCentreCode] = useState('')
  const [centreName, setCentreName] = useState('')
  const [centreCity, setCentreCity] = useState('Pune')
  const [centreDistrict, setCentreDistrict] = useState<DistrictCode>('PUNE')
  const [centreCapacity, setCentreCapacity] = useState('40')
  const [centreAccessible, setCentreAccessible] = useState(true)
  const [centreFormError, setCentreFormError] = useState<string | null>(null)

  // Broadcast notification state
  const [notifTitle, setNotifTitle] = useState('')
  const [notifBody, setNotifBody] = useState('')

  // Confirm modal for toggling result publication
  const [pendingPublishToggleExamId, setPendingPublishToggleExamId] = useState<string | null>(
    null,
  )

  const totalSeats = state.centres.reduce((sum, c) => sum + c.capacity, 0)
  const allocatedSeats = state.centres.reduce((sum, c) => sum + c.allocatedCount, 0)
  const completedPayments = state.payments.filter((p) => p.status === 'COMPLETED')
  const pendingOrFailedPayments = state.payments.filter((p) => p.status !== 'COMPLETED')

  function handleCreateExam(event: FormEvent) {
    event.preventDefault()
    const cleanCode = examCode.trim().toUpperCase()
    const cleanTitle = examTitle.trim()
    const cleanDept = examDept.trim()
    const feeNum = Number(examFeeRupees)

    if (cleanCode.length < 4) {
      setExamFormError('Exam code must be at least 4 characters (e.g. CLERK-2027).')
      return
    }
    if (state.exams.some((e) => e.code.toUpperCase() === cleanCode)) {
      setExamFormError(`Exam code ${cleanCode} already exists in this demo store.`)
      return
    }
    if (cleanTitle.length < 6 || cleanDept.length < 3) {
      setExamFormError('Provide a descriptive exam title and conducting department.')
      return
    }
    if (!Number.isFinite(feeNum) || feeNum <= 0) {
      setExamFormError('Exam fee must be a positive INR amount.')
      return
    }

    const newId = nextAdminId('exam-demo')
    const createdExam: SyntheticExam = {
      id: newId,
      code: cleanCode,
      title: cleanTitle,
      department: cleanDept,
      scheduledDate: examDate,
      applicationDeadline: examDeadline,
      eligibility: examEligibility.trim() || 'Recognised graduate qualification',
      feeInPaise: Math.round(feeNum * 100),
      shiftCount: 2,
      status: 'OPEN',
    }

    onUpdateState((prev) => ({
      ...prev,
      exams: [createdExam, ...prev.exams],
      publishedKeyVersionByExam: {
        ...prev.publishedKeyVersionByExam,
        [newId]: 1,
      },
      resultsPublishedByExam: {
        ...prev.resultsPublishedByExam,
        [newId]: false,
      },
      notifications: [
        {
          id: nextAdminId('notif-admin'),
          candidateId: 'ALL',
          title: `New Exam Notified (${cleanCode})`,
          message: `${cleanTitle} is now OPEN in the Candidate Portal (Deadline ${examDeadline}).`,
          category: 'SYSTEM',
          read: false,
          createdAt: nowIso(),
        },
        ...prev.notifications,
      ],
    }))

    setExamFormError(null)
    setExamCode('')
    setExamTitle('')
    setExamDept('')
    setCentreExamId(newId)
    onShowToast(`Created synthetic examination ${cleanCode}.`, 'success')
  }

  function handleCreateCentre(event: FormEvent) {
    event.preventDefault()
    const targetExamId = centreExamId || state.exams[0]?.id
    const cleanCode = centreCode.trim().toUpperCase()
    const cleanName = centreName.trim()
    const cap = Number(centreCapacity)

    if (!targetExamId) {
      setCentreFormError('Select an examination first.')
      return
    }
    if (cleanCode.length < 3 || cleanName.length < 4) {
      setCentreFormError('Centre code and name must be filled cleanly.')
      return
    }
    if (!Number.isFinite(cap) || cap < 4) {
      setCentreFormError('Total centre capacity must be at least 4 seats.')
      return
    }

    const shift1Cap = Math.ceil(cap / 2)
    const shift2Cap = cap - shift1Cap
    const newCentre: SyntheticExamCentre = {
      id: nextAdminId('centre-demo'),
      examId: targetExamId,
      code: cleanCode,
      name: cleanName,
      city: centreCity.trim() || centreDistrict,
      district: centreDistrict,
      accessibilitySupported: centreAccessible,
      capacity: cap,
      allocatedCount: 0,
      shifts: [
        { shiftNumber: 1, label: 'Shift 1 (09:30–11:30)', capacity: shift1Cap, allocatedCount: 0 },
        { shiftNumber: 2, label: 'Shift 2 (14:30–16:30)', capacity: shift2Cap, allocatedCount: 0 },
      ],
    }

    onUpdateState((prev) => ({
      ...prev,
      centres: [...prev.centres, newCentre],
    }))

    setCentreFormError(null)
    setCentreCode('')
    setCentreName('')
    onShowToast(`Added centre ${cleanName} (${cap} seats) to exam.`, 'success')
  }

  function handleExpandCentreCapacity(centreId: string) {
    onUpdateState((prev) => ({
      ...prev,
      centres: prev.centres.map((c) => {
        if (c.id !== centreId) return c
        return {
          ...c,
          capacity: c.capacity + 10,
          shifts: c.shifts.map((s, idx) =>
            idx === 0 ? { ...s, capacity: s.capacity + 10 } : s,
          ),
        }
      }),
    }))
    onShowToast('Added +10 emergency shift seats cleanly.', 'success')
  }

  function handleBatchAllocateUnallocated() {
    const feePaidApps = state.applications.filter(
      (app) =>
        app.status === 'FEE_PAID' &&
        !state.allocations.some((al) => al.applicationId === app.id),
    )
    if (feePaidApps.length === 0) {
      onShowToast('No unallocated FEE_PAID applications in queue.', 'info')
      return
    }

    let allocatedCount = 0
    onUpdateState((prev) => {
      let nextCentres = [...prev.centres]
      const nextAllocations = [...prev.allocations]
      const nextAdmitCards = [...prev.admitCards]
      const nextNotifs = [...prev.notifications]
      const nextApps = [...prev.applications]

      for (const app of feePaidApps) {
        const candidate = prev.candidates.find((c) => c.id === app.candidateId)
        const exam = prev.exams.find((e) => e.id === app.examId)
        if (!candidate || !exam) continue

        const eligible = nextCentres.filter((c) => {
          if (c.examId !== exam.id) return false
          if (c.allocatedCount >= c.capacity) return false
          if (candidate.requiresAccessibility && !c.accessibilitySupported) return false
          return true
        })

        const chosen =
          eligible.find((c) => c.district === candidate.districtPreferences[0]) ??
          eligible.find((c) => c.district === candidate.districtPreferences[1]) ??
          eligible[0]
        if (!chosen) continue

        const freeShift = chosen.shifts.find((s) => s.allocatedCount < s.capacity)
        if (!freeShift) continue

        const allocId = nextAdminId('alloc-batch')
        const admitId = nextAdminId('admit-batch')
        const roll = `${exam.code.split('-')[0]}-${chosen.district.slice(0, 3)}-${nextAllocations.length + 111}`
        const admitNo = `AC-${exam.code.split('-')[0]}-${nextAdmitCards.length + 211}`
        const now = nowIso()

        nextCentres = nextCentres.map((c) =>
          c.id === chosen.id
            ? {
                ...c,
                allocatedCount: c.allocatedCount + 1,
                shifts: c.shifts.map((s) =>
                  s.shiftNumber === freeShift.shiftNumber
                    ? { ...s, allocatedCount: s.allocatedCount + 1 }
                    : s,
                ),
              }
            : c,
        )

        nextAllocations.unshift({
          id: allocId,
          examId: exam.id,
          centreId: chosen.id,
          applicationId: app.id,
          candidateId: candidate.id,
          rollNumber: roll,
          shiftNumber: freeShift.shiftNumber,
          seatNumber: freeShift.allocatedCount + 1,
          status: 'ALLOCATED',
          allocatedAt: now,
        })

        nextAdmitCards.unshift({
          id: admitId,
          admitCardNumber: admitNo,
          allocationId: allocId,
          examId: exam.id,
          applicationId: app.id,
          candidateId: candidate.id,
          rollNumber: roll,
          storageKey: `s3://admit-cards/${exam.id}/${roll}.pdf`,
          checksumSha256: `${roll.toLowerCase().replace(/[^a-z0-9]/g, '')}8f9c2a1b44d9e8a7123456789abcdef0123456789abcdef0123456`.slice(0, 64),
          qrVerificationPayload: `PARIKSHAHUB-SYNTHETIC-QR|${admitNo}|${roll}|${chosen.code}|S${freeShift.shiftNumber}`,
          workerState: 'GENERATED_BY_WORKER_1',
          generatedAt: now,
        })

        const appIdx = nextApps.findIndex((a) => a.id === app.id)
        if (appIdx >= 0) {
          nextApps[appIdx] = { ...nextApps[appIdx], status: 'ADMIT_CARD_ISSUED' }
        }

        nextNotifs.unshift({
          id: nextAdminId('notif-batch'),
          candidateId: candidate.id,
          title: `Batch Seat Allocated (${roll})`,
          message: `Admin batch allocation assigned ${chosen.name} (${freeShift.label}).`,
          category: 'ADMIT_CARD',
          read: false,
          createdAt: now,
        })
        allocatedCount += 1
      }

      return {
        ...prev,
        centres: nextCentres,
        allocations: nextAllocations,
        admitCards: nextAdmitCards,
        applications: nextApps,
        notifications: nextNotifs,
      }
    })

    onShowToast(`Batch allocated ${allocatedCount} application(s) & issued admit cards.`, 'success')
  }

  function handleBroadcastAnnouncement(event: FormEvent) {
    event.preventDefault()
    if (notifTitle.trim().length < 4 || notifBody.trim().length < 6) {
      onShowToast('Provide both an announcement title and message body.', 'warn')
      return
    }
    onUpdateState((prev) => ({
      ...prev,
      notifications: [
        {
          id: nextAdminId('notif-broadcast'),
          candidateId: 'ALL',
          title: notifTitle.trim(),
          message: notifBody.trim(),
          category: 'SYSTEM',
          read: false,
          createdAt: nowIso(),
        },
        ...prev.notifications,
      ],
    }))
    setNotifTitle('')
    setNotifBody('')
    onShowToast('Published broadcast announcement to Candidate Notifications.', 'success')
  }

  function handleDuplicateCallbackTest(paymentId: string) {
    onUpdateState((prev) => ({
      ...prev,
      payments: prev.payments.map((p) =>
        p.id === paymentId
          ? {
              ...p,
              callbacksReceived: p.callbacksReceived + 1,
              outboxCompletedEvents: 1,
              updatedAt: nowIso(),
            }
          : p,
      ),
    }))
    onShowToast(
      'Duplicate webhook absorbed cleanly: callbacksReceived incremented while outboxCompletedEvents remained 1.',
      'info',
    )
  }

  function handleReconcilePaymentAdmin(paymentId: string) {
    const pay = state.payments.find((p) => p.id === paymentId)
    if (!pay) return
    const now = nowIso()

    onUpdateState((prev) => ({
      ...prev,
      payments: prev.payments.map((p) =>
        p.id === paymentId
          ? {
              ...p,
              status: 'COMPLETED',
              gatewayTransactionRef: p.gatewayTransactionRef ?? `PGW-RECON-${paymentId.toUpperCase()}`,
              failureReason: null,
              callbacksReceived: p.callbacksReceived + 1,
              outboxCompletedEvents: 1,
              updatedAt: now,
            }
          : p,
      ),
      applications: prev.applications.map((a) =>
        a.id === pay.applicationId && a.status === 'SUBMITTED'
          ? { ...a, status: 'FEE_PAID' }
          : a,
      ),
    }))
    onShowToast(`Reconciled payment ${paymentId} cleanly.`, 'success')
  }

  function handleSwitchKeyVersion(examId: string, nextVersion: 1 | 2) {
    const exam = state.exams.find((e) => e.id === examId)
    onUpdateState((prev) => ({
      ...prev,
      publishedKeyVersionByExam: {
        ...prev.publishedKeyVersionByExam,
        [examId]: nextVersion,
      },
      evaluations: prev.evaluations.map((ev) =>
        ev.examId === examId ? { ...ev, activeKeyVersion: nextVersion } : ev,
      ),
      notifications: [
        {
          id: nextAdminId('notif-key'),
          candidateId: 'ALL',
          title: `Answer Key v${nextVersion} Activated (${exam?.code ?? examId})`,
          message:
            nextVersion === 2
              ? 'Revised Key v2 active: Q3 multi-correct [A,C] and Q5 dropped (+1 unconditional).'
              : 'Provisional Key v1 active for baseline comparison.',
          category: 'EVALUATION',
          read: false,
          createdAt: nowIso(),
        },
        ...prev.notifications,
      ],
    }))
    onShowToast(`Switched ${exam?.code ?? examId} scoring key to v${nextVersion}.`, 'success')
  }

  // Overview
  if (section === 'overview') {
    const scoreRows = state.evaluations.map((ev) => {
      const cand = state.candidates.find((c) => c.id === ev.candidateId)
      return {
        rollNumber: ev.rollNumber,
        name: cand?.fullName ?? ev.candidateId,
        v1: ev.netScoreV1,
        v2: ev.netScoreV2,
        normalised: ev.normalisedV2,
      }
    })

    const centreChartItems = state.centres.slice(0, 6).map((c) => ({
      label: c.code,
      value: c.allocatedCount,
      color: c.accessibilitySupported ? '#0f766e' : '#1e3a5f',
      hint: `${c.allocatedCount}/${c.capacity} seats (${c.district}${c.accessibilitySupported ? ', PwBD' : ''})`,
    }))

    return (
      <div className="ph-stack-lg">
        <section className="ph-card">
          <div className="ph-card-head">
            <div>
              <h2>Examination Controller Overview (Synthetic Telemetry)</h2>
              <p className="ph-muted-sm">
                Live browser-state KPIs across intake, settlements, centre capacities, e-admit
                artifacts, and evaluations.
              </p>
            </div>
            <button
              type="button"
              className="ph-btn ph-btn-secondary ph-btn-sm"
              onClick={() => onNavigate('/scenarios')}
            >
              <PlayIcon size={15} />
              <span>Run Architecture Scenarios</span>
            </button>
          </div>

          <div className="ph-kpi-grid">
            <div className="ph-kpi">
              <span>Candidates</span>
              <strong>{state.candidates.length}</strong>
            </div>
            <div className="ph-kpi">
              <span>Applications</span>
              <strong>{state.applications.length}</strong>
            </div>
            <div className="ph-kpi">
              <span>Settled / Pending Pay</span>
              <strong>
                {completedPayments.length} / {pendingOrFailedPayments.length}
              </strong>
            </div>
            <div className="ph-kpi">
              <span>Seat Allocation</span>
              <strong>
                {allocatedSeats} / {totalSeats}
              </strong>
            </div>
            <div className="ph-kpi">
              <span>E-Admit Cards</span>
              <strong>{state.admitCards.length}</strong>
            </div>
            <div className="ph-kpi">
              <span>Evaluated / DLQ</span>
              <strong>
                {state.evaluations.length} / {state.dlqEvents.length}
              </strong>
            </div>
          </div>
        </section>

        <div className="ph-grid-2">
          <HorizontalBarChart
            title="Centre Seat Utilization (Active Synthetic Centres)"
            subtitle="Allocated seats vs configured shift capacities"
            items={centreChartItems}
          />
          <ScoreComparisonChart
            title="Key v1 vs Key v2 vs Shift-Normalised Scores"
            subtitle="Demonstrates deterministic re-scoring impact across evaluated sheets"
            rows={scoreRows}
          />
        </div>

        <section className="ph-card">
          <div className="ph-card-head">
            <div>
              <h3>
                <BellIcon size={17} />
                <span>Publish Broadcast Announcement to All Candidates</span>
              </h3>
              <p className="ph-muted-sm">
                Creates an immediate notification visible inside Candidate Notifications.
              </p>
            </div>
          </div>
          <form onSubmit={handleBroadcastAnnouncement} className="ph-form">
            <div className="ph-grid-2">
              <label className="ph-label">
                <span>Announcement Title</span>
                <input
                  type="text"
                  className="ph-input"
                  value={notifTitle}
                  onChange={(e) => setNotifTitle(e.target.value)}
                  placeholder="e.g. Shift 2 Reporting Window Extended by 15 Minutes"
                />
              </label>
              <label className="ph-label">
                <span>Announcement Message</span>
                <input
                  type="text"
                  className="ph-input"
                  value={notifBody}
                  onChange={(e) => setNotifBody(e.target.value)}
                  placeholder="Carry printed synthetic e-admit card and photo ID."
                />
              </label>
            </div>
            <div className="ph-row-actions">
              <button type="submit" className="ph-btn ph-btn-primary ph-btn-sm">
                Send Broadcast Notice
              </button>
            </div>
          </form>
        </section>
      </div>
    )
  }

  // Candidates & Applications
  if (section === 'candidates') {
    const q = candSearch.trim().toLowerCase()
    const filteredCandidates = state.candidates.filter((c) => {
      const catOk = candCategoryFilter === 'ALL' || c.category === candCategoryFilter
      const textOk =
        !q ||
        c.fullName.toLowerCase().includes(q) ||
        c.registrationNo.toLowerCase().includes(q) ||
        c.email.toLowerCase().includes(q)
      return catOk && textOk
    })

    return (
      <div className="ph-stack-lg">
        <section className="ph-card">
          <div className="ph-card-head">
            <div>
              <h2>Candidates & Applications Registry</h2>
              <p className="ph-muted-sm">
                Inspect synthetic candidate identities, district preferences, PwBD accessibility flags,
                and application counts.
              </p>
            </div>
          </div>

          <div className="ph-filter-bar">
            <label className="ph-search-field">
              <SearchIcon size={15} />
              <input
                type="search"
                className="ph-input"
                placeholder="Search candidate name, registration no, or email..."
                value={candSearch}
                onChange={(e) => setCandSearch(e.target.value)}
              />
            </label>
            <select
              className="ph-input ph-select-sm"
              aria-label="Filter by reservation category"
              value={candCategoryFilter}
              onChange={(e) => setCandCategoryFilter(e.target.value)}
            >
              <option value="ALL">All Categories</option>
              <option value="GENERAL">GENERAL</option>
              <option value="OBC">OBC</option>
              <option value="SC">SC</option>
              <option value="ST">ST</option>
              <option value="EWS">EWS</option>
            </select>
          </div>

          <div className="ph-table-wrap">
            <table className="ph-table">
              <thead>
                <tr>
                  <th>Reg No</th>
                  <th>Candidate</th>
                  <th>Category</th>
                  <th>PwBD</th>
                  <th>District Prefs</th>
                  <th>Applications</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {filteredCandidates.map((c) => {
                  const apps = state.applications.filter((a) => a.candidateId === c.id)
                  return (
                    <tr key={c.id}>
                      <td className="ph-mono-xs">{c.registrationNo}</td>
                      <td>
                        <strong>{c.fullName}</strong>
                        <div className="ph-muted-xs">{c.email}</div>
                      </td>
                      <td>
                        <span className="ph-badge ph-badge-neutral">{c.category}</span>
                      </td>
                      <td>
                        {c.requiresAccessibility ? (
                          <span className="ph-badge ph-badge-warn">Accessible</span>
                        ) : (
                          'No'
                        )}
                      </td>
                      <td className="ph-muted-xs">{c.districtPreferences.join(' → ')}</td>
                      <td>
                        {apps.length === 0
                          ? '0'
                          : apps.map((a) => `${a.examId.split('-')[1] ?? a.examId} (${a.status})`).join(', ')}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="ph-btn ph-btn-secondary ph-btn-sm"
                          onClick={() => {
                            onUpdateState((prev) => ({ ...prev, activeCandidateId: c.id }))
                            onShowToast(`Switched Candidate Portal view to ${c.fullName}`, 'info')
                            onNavigate('/candidate/dashboard')
                          }}
                        >
                          Impersonate Demo
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    )
  }

  // Exams & Centres Management
  if (section === 'exams-centres') {
    return (
      <div className="ph-stack-lg">
        <div className="ph-grid-2">
          <section className="ph-card">
            <div className="ph-card-head">
              <div>
                <h3>Create Synthetic Examination</h3>
                <p className="ph-muted-sm">Adds a new exam immediately to Candidate & Admin flows.</p>
              </div>
            </div>
            <form onSubmit={handleCreateExam} className="ph-form">
              <label className="ph-label">
                <span>Exam Code</span>
                <input
                  type="text"
                  className="ph-input"
                  value={examCode}
                  onChange={(e) => setExamCode(e.target.value)}
                  placeholder="e.g. FOREST-OFF-2027"
                />
              </label>
              <label className="ph-label">
                <span>Examination Title</span>
                <input
                  type="text"
                  className="ph-input"
                  value={examTitle}
                  onChange={(e) => setExamTitle(e.target.value)}
                  placeholder="e.g. Assistant Conservator Screening Test 2027"
                />
              </label>
              <div className="ph-grid-2">
                <label className="ph-label">
                  <span>Conducting Department</span>
                  <input
                    type="text"
                    className="ph-input"
                    value={examDept}
                    onChange={(e) => setExamDept(e.target.value)}
                    placeholder="Forestry Board (Synthetic)"
                  />
                </label>
                <label className="ph-label">
                  <span>Fee (INR ₹)</span>
                  <input
                    type="number"
                    min="50"
                    className="ph-input"
                    value={examFeeRupees}
                    onChange={(e) => setExamFeeRupees(e.target.value)}
                  />
                </label>
              </div>
              <div className="ph-grid-2">
                <label className="ph-label">
                  <span>Exam Date</span>
                  <input
                    type="date"
                    className="ph-input"
                    value={examDate}
                    onChange={(e) => setExamDate(e.target.value)}
                  />
                </label>
                <label className="ph-label">
                  <span>Deadline</span>
                  <input
                    type="date"
                    className="ph-input"
                    value={examDeadline}
                    onChange={(e) => setExamDeadline(e.target.value)}
                  />
                </label>
              </div>
              <label className="ph-label">
                <span>Eligibility Criteria</span>
                <input
                  type="text"
                  className="ph-input"
                  value={examEligibility}
                  onChange={(e) => setExamEligibility(e.target.value)}
                />
              </label>
              {examFormError ? <p className="ph-error-text">{examFormError}</p> : null}
              <button type="submit" className="ph-btn ph-btn-primary">
                <FileCheckIcon size={16} />
                <span>Publish Examination</span>
              </button>
            </form>
          </section>

          <section className="ph-card">
            <div className="ph-card-head">
              <div>
                <h3>Register Examination Centre & Shifts</h3>
                <p className="ph-muted-sm">Configures Shift 1 / Shift 2 capacities & PwBD accessibility.</p>
              </div>
            </div>
            <form onSubmit={handleCreateCentre} className="ph-form">
              <label className="ph-label">
                <span>Target Examination</span>
                <select
                  className="ph-input"
                  value={centreExamId}
                  onChange={(e) => setCentreExamId(e.target.value)}
                >
                  {state.exams.map((ex) => (
                    <option key={ex.id} value={ex.id}>
                      {ex.code} — {ex.title}
                    </option>
                  ))}
                </select>
              </label>
              <div className="ph-grid-2">
                <label className="ph-label">
                  <span>Centre Code</span>
                  <input
                    type="text"
                    className="ph-input"
                    value={centreCode}
                    onChange={(e) => setCentreCode(e.target.value)}
                    placeholder="e.g. PUN-NEW-04"
                  />
                </label>
                <label className="ph-label">
                  <span>District</span>
                  <select
                    className="ph-input"
                    value={centreDistrict}
                    onChange={(e) => setCentreDistrict(e.target.value as DistrictCode)}
                  >
                    {DISTRICTS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="ph-label">
                <span>Centre Venue Name</span>
                <input
                  type="text"
                  className="ph-input"
                  value={centreName}
                  onChange={(e) => setCentreName(e.target.value)}
                  placeholder="e.g. Shivajinagar Synthetic Campus"
                />
              </label>
              <div className="ph-grid-2">
                <label className="ph-label">
                  <span>City</span>
                  <input
                    type="text"
                    className="ph-input"
                    value={centreCity}
                    onChange={(e) => setCentreCity(e.target.value)}
                  />
                </label>
                <label className="ph-label">
                  <span>Total Capacity (2 Shifts)</span>
                  <input
                    type="number"
                    min="4"
                    className="ph-input"
                    value={centreCapacity}
                    onChange={(e) => setCentreCapacity(e.target.value)}
                  />
                </label>
              </div>
              <label className="ph-checkbox-row">
                <input
                  type="checkbox"
                  checked={centreAccessible}
                  onChange={(e) => setCentreAccessible(e.target.checked)}
                />
                <span>PwBD Ground-Floor Accessible Facility</span>
              </label>
              {centreFormError ? <p className="ph-error-text">{centreFormError}</p> : null}
              <button type="submit" className="ph-btn ph-btn-primary">
                <BuildingIcon size={16} />
                <span>Add Centre to Exam</span>
              </button>
            </form>
          </section>
        </div>

        <section className="ph-card">
          <div className="ph-card-head">
            <h3>Active Centres & Shift Capacity Monitor</h3>
          </div>
          <div className="ph-table-wrap">
            <table className="ph-table">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Centre & District</th>
                  <th>Exam</th>
                  <th>PwBD</th>
                  <th>Allocation</th>
                  <th>Shift Breakdown</th>
                  <th>Capacity Control</th>
                </tr>
              </thead>
              <tbody>
                {state.centres.map((centre) => {
                  const exam = state.exams.find((e) => e.id === centre.examId)
                  const full = centre.allocatedCount >= centre.capacity
                  return (
                    <tr key={centre.id}>
                      <td className="ph-mono-xs">{centre.code}</td>
                      <td>
                        <strong>{centre.name}</strong>
                        <div className="ph-muted-xs">
                          {centre.city}, {centre.district}
                        </div>
                      </td>
                      <td>{exam?.code ?? centre.examId}</td>
                      <td>
                        {centre.accessibilitySupported ? (
                          <span className="ph-badge ph-badge-success">Accessible</span>
                        ) : (
                          <span className="ph-badge ph-badge-neutral">Standard</span>
                        )}
                      </td>
                      <td>
                        <span className={`ph-badge ${full ? 'ph-badge-warn' : 'ph-badge-info'}`}>
                          {centre.allocatedCount} / {centre.capacity}
                        </span>
                      </td>
                      <td className="ph-muted-xs">
                        {centre.shifts
                          .map((s) => `S${s.shiftNumber}: ${s.allocatedCount}/${s.capacity}`)
                          .join(' | ')}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="ph-btn ph-btn-secondary ph-btn-sm"
                          onClick={() => handleExpandCentreCapacity(centre.id)}
                        >
                          +10 Seats
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    )
  }

  // Payments & Admit Card Monitoring
  if (section === 'payments-admit') {
    const filteredPayments = state.payments.filter(
      (p) => payFilter === 'ALL' || p.status === payFilter,
    )
    const unallocatedPaidCount = state.applications.filter(
      (a) =>
        a.status === 'FEE_PAID' && !state.allocations.some((al) => al.applicationId === a.id),
    ).length

    return (
      <div className="ph-stack-lg">
        <section className="ph-card">
          <div className="ph-card-head">
            <div>
              <h2>
                <CreditCardIcon size={18} />
                <span>Payment Settlement & Idempotency Monitor</span>
              </h2>
              <p className="ph-muted-sm">
                Inspect gateway callbacks vs transactional outbox emission counts, test duplicate
                callback absorption, and reconcile pending settlements.
              </p>
            </div>
            <select
              className="ph-input ph-select-sm"
              aria-label="Filter payments by status"
              value={payFilter}
              onChange={(e) => setPayFilter(e.target.value)}
            >
              <option value="ALL">All Payments</option>
              <option value="COMPLETED">COMPLETED</option>
              <option value="PENDING">PENDING</option>
              <option value="FAILED">FAILED</option>
            </select>
          </div>

          <div className="ph-table-wrap">
            <table className="ph-table">
              <thead>
                <tr>
                  <th>Payment / App</th>
                  <th>Candidate & Exam</th>
                  <th>Amount</th>
                  <th>Status</th>
                  <th>Callbacks / Outbox</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredPayments.map((pay) => {
                  const cand = state.candidates.find((c) => c.id === pay.candidateId)
                  const exam = state.exams.find((e) => e.id === pay.examId)
                  return (
                    <tr key={pay.id}>
                      <td className="ph-mono-xs">
                        {pay.id}
                        <div className="ph-muted-xs">{pay.idempotencyKey}</div>
                      </td>
                      <td>
                        <strong>{cand?.fullName ?? pay.candidateId}</strong>
                        <div className="ph-muted-xs">{exam?.code ?? pay.examId}</div>
                      </td>
                      <td>{formatInr(pay.amountInPaise)}</td>
                      <td>
                        <span
                          className={`ph-badge ${
                            pay.status === 'COMPLETED'
                              ? 'ph-badge-success'
                              : pay.status === 'PENDING'
                                ? 'ph-badge-warn'
                                : 'ph-badge-danger'
                          }`}
                        >
                          {pay.status}
                        </span>
                      </td>
                      <td className="ph-mono-xs">
                        Callbacks: {pay.callbacksReceived} · Outbox: {pay.outboxCompletedEvents}
                      </td>
                      <td>
                        <div className="ph-row-actions">
                          {pay.status !== 'COMPLETED' ? (
                            <button
                              type="button"
                              className="ph-btn ph-btn-primary ph-btn-sm"
                              onClick={() => handleReconcilePaymentAdmin(pay.id)}
                            >
                              <RefreshIcon size={14} />
                              <span>Reconcile</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="ph-btn ph-btn-secondary ph-btn-sm"
                              onClick={() => handleDuplicateCallbackTest(pay.id)}
                            >
                              Simulate Duplicate Webhook
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section className="ph-card">
          <div className="ph-card-head">
            <div>
              <h2>
                <QrCodeIcon size={18} />
                <span>Allocation & Admit Card Generation Registry</span>
              </h2>
              <p className="ph-muted-sm">
                Tracks seat allocations, PDF object key previews, and XAUTOCLAIM worker recovery
                metadata.
              </p>
            </div>
            <button
              type="button"
              className="ph-btn ph-btn-primary ph-btn-sm"
              onClick={handleBatchAllocateUnallocated}
            >
              <CheckCircleIcon size={15} />
              <span>Run Batch Allocation ({unallocatedPaidCount} ready)</span>
            </button>
          </div>

          <div className="ph-table-wrap">
            <table className="ph-table">
              <thead>
                <tr>
                  <th>Roll No</th>
                  <th>Admit Card</th>
                  <th>Candidate</th>
                  <th>Centre & Shift</th>
                  <th>Worker Attribution</th>
                </tr>
              </thead>
              <tbody>
                {state.admitCards.map((ac) => {
                  const cand = state.candidates.find((c) => c.id === ac.candidateId)
                  const alloc = state.allocations.find((a) => a.id === ac.allocationId)
                  const centre = state.centres.find((c) => c.id === alloc?.centreId)
                  return (
                    <tr key={ac.id}>
                      <td>
                        <strong>{ac.rollNumber}</strong>
                      </td>
                      <td className="ph-mono-xs">
                        {ac.admitCardNumber}
                        <div className="ph-muted-xs">{ac.storageKey}</div>
                      </td>
                      <td>{cand?.fullName ?? ac.candidateId}</td>
                      <td>
                        {centre?.name ?? '—'} (S{alloc?.shiftNumber ?? 1}, Seat #{alloc?.seatNumber ?? 1})
                      </td>
                      <td>
                        <span
                          className={`ph-badge ${
                            ac.workerState === 'RECOVERED_BY_WORKER_2_XAUTOCLAIM'
                              ? 'ph-badge-warn'
                              : 'ph-badge-success'
                          }`}
                        >
                          {ac.workerState}
                        </span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    )
  }

  // Answer Keys, Evaluation & DLQ
  if (section === 'evaluation-keys') {
    const toggleTargetExam = pendingPublishToggleExamId
      ? state.exams.find((e) => e.id === pendingPublishToggleExamId) ?? null
      : null
    const currentlyPublished = pendingPublishToggleExamId
      ? state.resultsPublishedByExam[pendingPublishToggleExamId] ?? false
      : false

    return (
      <div className="ph-stack-lg">
        <section className="ph-card">
          <div className="ph-card-head">
            <div>
              <h2>
                <AwardIcon size={18} />
                <span>Answer Key Revision & Result Publication Governance</span>
              </h2>
              <p className="ph-muted-sm">
                Switch active Answer Key version (`v1` Provisional vs `v2` Multi-Correct / Dropped Q5)
                or release/hold published scorecards per examination.
              </p>
            </div>
          </div>

          <div className="ph-table-wrap">
            <table className="ph-table">
              <thead>
                <tr>
                  <th>Exam</th>
                  <th>Active Key Version</th>
                  <th>Result Visibility</th>
                  <th>Switch Key</th>
                  <th>Publish / Hold</th>
                </tr>
              </thead>
              <tbody>
                {state.exams.map((exam) => {
                  const keyVer = state.publishedKeyVersionByExam[exam.id] ?? 1
                  const published = state.resultsPublishedByExam[exam.id] ?? false
                  return (
                    <tr key={exam.id}>
                      <td>
                        <strong>{exam.code}</strong>
                        <div className="ph-muted-xs">{exam.title}</div>
                      </td>
                      <td>
                        <span className="ph-badge ph-badge-info">Key v{keyVer}</span>
                      </td>
                      <td>
                        <span
                          className={`ph-badge ${
                            published ? 'ph-badge-success' : 'ph-badge-warn'
                          }`}
                        >
                          {published ? 'PUBLISHED TO CANDIDATES' : 'INTERNAL HOLD'}
                        </span>
                      </td>
                      <td>
                        <div className="ph-row-actions">
                          <button
                            type="button"
                            className={`ph-btn ph-btn-sm ${
                              keyVer === 1 ? 'ph-btn-primary' : 'ph-btn-secondary'
                            }`}
                            onClick={() => handleSwitchKeyVersion(exam.id, 1)}
                          >
                            Use v1
                          </button>
                          <button
                            type="button"
                            className={`ph-btn ph-btn-sm ${
                              keyVer === 2 ? 'ph-btn-primary' : 'ph-btn-secondary'
                            }`}
                            onClick={() => handleSwitchKeyVersion(exam.id, 2)}
                          >
                            Publish v2
                          </button>
                        </div>
                      </td>
                      <td>
                        <button
                          type="button"
                          className="ph-btn ph-btn-secondary ph-btn-sm"
                          onClick={() => setPendingPublishToggleExamId(exam.id)}
                        >
                          {published ? 'Place on Hold' : 'Publish Results'}
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section className="ph-card">
          <div className="ph-card-head">
            <h3>Evaluated Answer Sheets & Revision Ledger</h3>
          </div>
          <div className="ph-table-wrap">
            <table className="ph-table">
              <thead>
                <tr>
                  <th>Roll No</th>
                  <th>Candidate</th>
                  <th>Shift</th>
                  <th>v1 Net</th>
                  <th>v2 Net</th>
                  <th>Delta</th>
                  <th>v2 Normalised</th>
                </tr>
              </thead>
              <tbody>
                {state.evaluations.map((ev) => {
                  const cand = state.candidates.find((c) => c.id === ev.candidateId)
                  const delta = Number((ev.netScoreV2 - ev.netScoreV1).toFixed(2))
                  return (
                    <tr key={ev.id}>
                      <td>
                        <strong>{ev.rollNumber}</strong>
                      </td>
                      <td>{cand?.fullName ?? ev.candidateId}</td>
                      <td>Shift {ev.shiftNumber}</td>
                      <td>{ev.netScoreV1.toFixed(2)}</td>
                      <td>
                        <strong>{ev.netScoreV2.toFixed(2)}</strong>
                      </td>
                      <td>
                        <span
                          className={`ph-badge ${
                            delta >= 0 ? 'ph-badge-success' : 'ph-badge-danger'
                          }`}
                        >
                          {delta >= 0 ? `+${delta.toFixed(2)}` : delta.toFixed(2)}
                        </span>
                      </td>
                      <td>{ev.normalisedV2.toFixed(2)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section className="ph-card">
          <div className="ph-card-head">
            <div>
              <h3>
                <AlertTriangleIcon size={17} />
                <span>Dead-Letter Queue (DLQ) Quarantined Scans (Synthetic Simulation)</span>
              </h3>
              <p className="ph-muted-sm">
                Corrupt scan payloads are isolated to DLQ without blocking healthy OMR sheets.
              </p>
            </div>
          </div>
          <div className="ph-table-wrap">
            <table className="ph-table">
              <thead>
                <tr>
                  <th>DLQ Event ID</th>
                  <th>Stream Name</th>
                  <th>Roll / Object</th>
                  <th>Permanent Error Reason</th>
                </tr>
              </thead>
              <tbody>
                {state.dlqEvents.map((dlq) => (
                  <tr key={dlq.id}>
                    <td className="ph-mono-xs">{dlq.id}</td>
                    <td className="ph-mono-xs">{dlq.stream}</td>
                    <td>{dlq.rollNumber}</td>
                    <td>{dlq.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <ConfirmModal
          open={Boolean(toggleTargetExam)}
          title={currentlyPublished ? 'Place Results on Hold?' : 'Publish Examination Results?'}
          description={
            toggleTargetExam
              ? `Update candidate result visibility for ${toggleTargetExam.code} (${toggleTargetExam.title})?`
              : ''
          }
          confirmLabel={currentlyPublished ? 'Place on Hold' : 'Publish Results'}
          onConfirm={() => {
            if (pendingPublishToggleExamId) {
              const examId = pendingPublishToggleExamId
              onUpdateState((prev) => ({
                ...prev,
                resultsPublishedByExam: {
                  ...prev.resultsPublishedByExam,
                  [examId]: !currentlyPublished,
                },
              }))
              onShowToast(
                `${toggleTargetExam?.code} results ${currentlyPublished ? 'placed on hold' : 'published'}.`,
                'success',
              )
            }
            setPendingPublishToggleExamId(null)
          }}
          onCancel={() => setPendingPublishToggleExamId(null)}
        />
      </div>
    )
  }

  // System Health & Deployment Boundary (Explicitly Synthetic)
  const syntheticWorkers = [
    {
      name: 'payment-reconciliation-daemon',
      stream: 'payments.outbox',
      state: 'SYNTHETIC READY',
      note: 'Simulates 504 timeout sweep & once-only ledger publication.',
    },
    {
      name: 'allocation-worker',
      stream: 'allocation.requests',
      state: 'SYNTHETIC READY',
      note: 'Enforces SELECT FOR UPDATE seat capacity & PwBD accessibility in fixtures.',
    },
    {
      name: 'admit-card-worker',
      stream: 'admit-card.jobs',
      state: 'SYNTHETIC READY',
      note: 'Models Worker-1 crash mid-job & Worker-2 XAUTOCLAIM recovery.',
    },
    {
      name: 'evaluation-worker',
      stream: 'evaluation.jobs (+ DLQ)',
      state: 'SYNTHETIC READY',
      note: 'Scores OMR sheets against v1/v2 keys & isolates permanent corrupt scans.',
    },
  ]

  return (
    <div className="ph-stack-lg">
      <section className="ph-card">
        <div className="ph-card-head">
          <div>
            <h2>
              <SlidersIcon size={18} />
              <span>Simulated Worker Topology & Health (Not Live Redis/PostgreSQL)</span>
            </h2>
            <p className="ph-muted-sm">
              Important disclosure: on this ₹0 Render Static site (`VITE_APP_MODE=demo`), worker
              statuses below represent browser-side deterministic simulation models, not live
              connections to Redis Streams or PostgreSQL.
            </p>
          </div>
          <span className="ph-badge ph-badge-warn">Synthetic Telemetry</span>
        </div>

        <div className="ph-grid-2">
          {syntheticWorkers.map((w) => (
            <article key={w.name} className="ph-worker-tile">
              <div className="ph-row-inline">
                <ShieldIcon size={16} />
                <strong className="ph-mono-xs">{w.name}</strong>
                <span className="ph-badge ph-badge-info">{w.state}</span>
              </div>
              <p className="ph-muted-xs">
                Channel: <code>{w.stream}</code>
              </p>
              <p className="ph-muted-sm">{w.note}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="ph-card">
        <div className="ph-card-head">
          <h3>Public Render Static Site vs Full Local Docker Verification Stack</h3>
        </div>
        <div className="ph-table-wrap">
          <table className="ph-table">
            <thead>
              <tr>
                <th>Component</th>
                <th>Public Render ₹0</th>
                <th>Local Docker Stack</th>
                <th>Architecture Rationale</th>
              </tr>
            </thead>
            <tbody>
              {DEPLOYMENT_BOUNDARY_ROWS.map((row) => (
                <tr key={row.component}>
                  <td>
                    <strong>{row.component}</strong>
                  </td>
                  <td>{row.renderHosted}</td>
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

import { useState, type FormEvent } from 'react'
import {
  AlertTriangleIcon,
  AwardIcon,
  BellIcon,
  BuildingIcon,
  CheckCircleIcon,
  CreditCardIcon,
  FileCheckIcon,
  LockIcon,
  PrinterIcon,
  QrCodeIcon,
  RefreshIcon,
  SearchIcon,
  UserIcon,
} from './Icons'
import { ConfirmModal } from './ConfirmModal'
import { HorizontalBarChart } from './Charts'
import { QrPreview } from './QrPreview'
import { BASE_KEY_QUESTIONS, scoreBreakdown } from './fixtures'
import type {
  CategoryCode,
  DistrictCode,
  SyntheticApplication,
  SyntheticCandidate,
  SyntheticDemoState,
  SyntheticPayment,
} from './types'

export type CandidateSection =
  | 'dashboard'
  | 'exams'
  | 'applications'
  | 'admit-card'
  | 'results'
  | 'notifications'

export interface CandidatePortalProps {
  section: CandidateSection
  state: SyntheticDemoState
  selectedExamId: string
  onSelectExamId: (examId: string) => void
  onNavigate: (path: string) => void
  onUpdateState: (updater: (prev: SyntheticDemoState) => SyntheticDemoState) => void
  onShowToast: (message: string, tone?: 'info' | 'success' | 'warn') => void
}

const DISTRICTS: DistrictCode[] = ['PUNE', 'MUMBAI', 'NAGPUR', 'NASHIK']
const CATEGORIES: CategoryCode[] = ['GENERAL', 'OBC', 'SC', 'ST', 'EWS']

let idCounter = 100
function nextDemoId(prefix: string): string {
  idCounter += 1
  return `${prefix}-${idCounter}`
}

function nowIso(): string {
  return new Date().toISOString()
}

function formatInr(paise: number): string {
  return `₹${(paise / 100).toFixed(0)}`
}

function makeFakeSha256(seed: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < seed.length; i += 1) {
    const ch = seed.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 16777619)
    h2 = Math.imul(h2 ^ (ch + i), 2246822519)
  }
  const chunk = `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`
  return `${chunk}${chunk}${chunk}${chunk}`.slice(0, 64)
}

export function CandidatePortal({
  section,
  state,
  selectedExamId,
  onSelectExamId,
  onNavigate,
  onUpdateState,
  onShowToast,
}: CandidatePortalProps) {
  const activeCandidate =
    state.candidates.find((c) => c.id === state.activeCandidateId) ?? null

  // Registration form state
  const [regName, setRegName] = useState('')
  const [regEmail, setRegEmail] = useState('')
  const [regPhone, setRegPhone] = useState('')
  const [regCategory, setRegCategory] = useState<CategoryCode>('GENERAL')
  const [regPwbd, setRegPwbd] = useState(false)
  const [regPref1, setRegPref1] = useState<DistrictCode>('PUNE')
  const [regPref2, setRegPref2] = useState<DistrictCode>('MUMBAI')
  const [regPref3, setRegPref3] = useState<DistrictCode>('NAGPUR')
  const [regError, setRegError] = useState<string | null>(null)
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login')
  const [loginLookup, setLoginLookup] = useState('')
  const [loginError, setLoginError] = useState<string | null>(null)

  // Filter states
  const [examSearch, setExamSearch] = useState('')
  const [examStatusFilter, setExamStatusFilter] = useState<'ALL' | 'OPEN' | 'SCHEDULED' | 'RESULTS_PUBLISHED'>('ALL')
  const [appSearch, setAppSearch] = useState('')
  const [appStatusFilter, setAppStatusFilter] = useState<string>('ALL')
  const [notifFilter, setNotifFilter] = useState<'ALL' | 'UNREAD'>('ALL')

  // OMR submission form state
  const [omrAnswers, setOmrAnswers] = useState<Array<string | null>>(['A', 'C', 'C', 'B', 'D'])
  const [pendingRetryPaymentId, setPendingRetryPaymentId] = useState<string | null>(null)

  // Profile edit feedback
  const [profileAccessibility, setProfileAccessibility] = useState<boolean>(
    activeCandidate?.requiresAccessibility ?? false,
  )

  const candidateApps = activeCandidate
    ? state.applications.filter((a) => a.candidateId === activeCandidate.id)
    : []
  const candidatePayments = activeCandidate
    ? state.payments.filter((p) => p.candidateId === activeCandidate.id)
    : []
  const candidateAllocations = activeCandidate
    ? state.allocations.filter((a) => a.candidateId === activeCandidate.id)
    : []
  const candidateAdmitCards = activeCandidate
    ? state.admitCards.filter((ac) => ac.candidateId === activeCandidate.id)
    : []
  const candidateEvaluations = activeCandidate
    ? state.evaluations.filter((ev) => ev.candidateId === activeCandidate.id)
    : []
  const candidateNotifications = activeCandidate
    ? state.notifications.filter(
        (n) => n.candidateId === 'ALL' || n.candidateId === activeCandidate.id,
      )
    : state.notifications.filter((n) => n.candidateId === 'ALL')

  const unreadCount = candidateNotifications.filter((n) => !n.read).length

  function handleLoginSubmit(event: FormEvent) {
    event.preventDefault()
    const query = loginLookup.trim().toLowerCase()
    if (!query) {
      setLoginError('Enter a synthetic Registration No or Email (e.g. REG-SYNTH-1001).')
      return
    }
    const found = state.candidates.find(
      (c) =>
        c.registrationNo.toLowerCase() === query ||
        c.email.toLowerCase() === query ||
        c.id.toLowerCase() === query,
    )
    if (!found) {
      setLoginError('No matching synthetic candidate profile found. Try one of the quick profiles below or register.')
      return
    }
    setLoginError(null)
    onUpdateState((prev) => ({
      ...prev,
      activeCandidateId: found.id,
    }))
    setProfileAccessibility(found.requiresAccessibility)
    onShowToast(`Signed into synthetic profile: ${found.fullName}`, 'success')
    onNavigate('/candidate/dashboard')
  }

  function handleQuickSwitch(candidate: SyntheticCandidate) {
    setLoginError(null)
    setProfileAccessibility(candidate.requiresAccessibility)
    onUpdateState((prev) => ({
      ...prev,
      activeCandidateId: candidate.id,
    }))
    onShowToast(`Active candidate switched to ${candidate.fullName} (${candidate.registrationNo})`, 'success')
  }

  function handleLogout() {
    onUpdateState((prev) => ({
      ...prev,
      activeCandidateId: null,
    }))
    onShowToast('Signed out of synthetic candidate session.', 'info')
  }

  function handleRegisterSubmit(event: FormEvent) {
    event.preventDefault()
    const cleanName = regName.trim()
    const cleanEmail = regEmail.trim().toLowerCase()
    const cleanPhone = regPhone.replace(/\D/g, '')

    if (cleanName.length < 3) {
      setRegError('Full name must be at least 3 characters.')
      return
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setRegError('Enter a valid email address (synthetic placeholder recommended).')
      return
    }
    if (cleanPhone.length !== 10) {
      setRegError('Phone number must be exactly 10 synthetic digits (e.g. 9000000199).')
      return
    }
    if (new Set([regPref1, regPref2, regPref3]).size < 3) {
      setRegError('Select three distinct district preferences (1st, 2nd, 3rd choice).')
      return
    }
    if (state.candidates.some((c) => c.email.toLowerCase() === cleanEmail)) {
      setRegError('A synthetic candidate with this email is already registered.')
      return
    }

    const newId = nextDemoId('cand-demo')
    const regNo = `REG-SYNTH-${1000 + state.candidates.length + 1}`
    const createdAt = nowIso()

    const newCandidate: SyntheticCandidate = {
      id: newId,
      registrationNo: regNo,
      fullName: cleanName,
      email: cleanEmail,
      phone: `+91-${cleanPhone}`,
      category: regCategory,
      requiresAccessibility: regPwbd,
      districtPreferences: [regPref1, regPref2, regPref3],
      createdAt,
    }

    onUpdateState((prev) => ({
      ...prev,
      activeCandidateId: newId,
      candidates: [newCandidate, ...prev.candidates],
      notifications: [
        {
          id: nextDemoId('notif-demo'),
          candidateId: newId,
          title: 'Synthetic Candidate Profile Created',
          message: `Registration ${regNo} is ready for exam applications in this browser session.`,
          category: 'SYSTEM',
          read: false,
          createdAt,
        },
        ...prev.notifications,
      ],
    }))

    setRegError(null)
    setRegName('')
    setRegEmail('')
    setRegPhone('')
    setProfileAccessibility(regPwbd)
    onShowToast(`Registered synthetic candidate ${regNo}`, 'success')
    onNavigate('/candidate/exams')
  }

  function handleSaveAccessibilityToggle() {
    if (!activeCandidate) return
    onUpdateState((prev) => ({
      ...prev,
      candidates: prev.candidates.map((c) =>
        c.id === activeCandidate.id
          ? { ...c, requiresAccessibility: profileAccessibility }
          : c,
      ),
    }))
    onShowToast('Updated candidate PwBD accessibility preference.', 'success')
  }

  function handleApplyExam(examId: string) {
    if (!activeCandidate) {
      onShowToast('Sign in or register a synthetic candidate first.', 'warn')
      onNavigate('/candidate/dashboard')
      return
    }
    const existing = state.applications.find(
      (a) => a.candidateId === activeCandidate.id && a.examId === examId,
    )
    if (existing) {
      onShowToast('Duplicate application blocked: you already applied for this exam.', 'warn')
      return
    }

    const exam = state.exams.find((e) => e.id === examId)
    if (!exam) return
    const appId = nextDemoId('app-demo')
    const traceId = `trace-${appId}`
    const createdAt = nowIso()

    const newApp: SyntheticApplication = {
      id: appId,
      candidateId: activeCandidate.id,
      examId,
      category: activeCandidate.category,
      status: 'SUBMITTED',
      submittedAt: createdAt,
      traceId,
    }

    onUpdateState((prev) => ({
      ...prev,
      applications: [newApp, ...prev.applications],
      notifications: [
        {
          id: nextDemoId('notif-demo'),
          candidateId: activeCandidate.id,
          title: `Application Submitted (${exam.code})`,
          message: `Application ${appId} submitted. Proceed to Fee Payment to unlock centre allocation.`,
          category: 'SYSTEM',
          read: false,
          createdAt,
        },
        ...prev.notifications,
      ],
    }))

    onShowToast(`Application ${appId} submitted for ${exam.code}. Proceed to Payment.`, 'success')
    onNavigate('/candidate/applications')
  }

  function handlePaymentSimulation(
    application: SyntheticApplication,
    outcome: 'COMPLETED' | 'PENDING_TIMEOUT' | 'FAILED',
  ) {
    const exam = state.exams.find((e) => e.id === application.examId)
    if (!exam) return

    const existingPay = state.payments.find((p) => p.applicationId === application.id)
    if (existingPay?.status === 'COMPLETED') {
      onShowToast('Idempotent guard: fee payment is already settled (1 outbox event).', 'info')
      return
    }

    const now = nowIso()
    const payId = existingPay?.id ?? nextDemoId('pay-demo')
    const idempotencyKey = existingPay?.idempotencyKey ?? `idem-${application.id}`

    const nextPayment: SyntheticPayment = {
      id: payId,
      applicationId: application.id,
      candidateId: application.candidateId,
      examId: application.examId,
      amountInPaise: exam.feeInPaise,
      status: outcome === 'COMPLETED' ? 'COMPLETED' : outcome === 'FAILED' ? 'FAILED' : 'PENDING',
      idempotencyKey,
      gatewayTransactionRef:
        outcome === 'COMPLETED' ? `PGW-SYNTH-${payId.toUpperCase()}` : existingPay?.gatewayTransactionRef ?? null,
      failureReason:
        outcome === 'PENDING_TIMEOUT'
          ? 'Simulated HTTP 504 Gateway Timeout (reconcilable via idempotency key)'
          : outcome === 'FAILED'
            ? 'Simulated bank decline (insufficient demo funds — safe to retry)'
            : null,
      callbacksReceived: (existingPay?.callbacksReceived ?? 0) + (outcome === 'PENDING_TIMEOUT' ? 0 : 1),
      outboxCompletedEvents: outcome === 'COMPLETED' ? 1 : existingPay?.outboxCompletedEvents ?? 0,
      updatedAt: now,
      traceId: application.traceId,
    }

    onUpdateState((prev) => ({
      ...prev,
      payments: existingPay
        ? prev.payments.map((p) => (p.id === existingPay.id ? nextPayment : p))
        : [nextPayment, ...prev.payments],
      applications:
        outcome === 'COMPLETED'
          ? prev.applications.map((a) =>
              a.id === application.id && a.status === 'SUBMITTED'
                ? { ...a, status: 'FEE_PAID' }
                : a,
            )
          : prev.applications,
      notifications: [
        {
          id: nextDemoId('notif-demo'),
          candidateId: application.candidateId,
          title:
            outcome === 'COMPLETED'
              ? `Fee Settled (${exam.code})`
              : outcome === 'PENDING_TIMEOUT'
                ? `Payment Pending Verification (${exam.code})`
                : `Payment Declined (${exam.code})`,
          message:
            outcome === 'COMPLETED'
              ? `Payment ${payId} settled once via idempotency key ${idempotencyKey}. You can now allocate your centre & admit card.`
              : nextPayment.failureReason ?? 'Retry settlement cleanly.',
          category: 'PAYMENT',
          read: false,
          createdAt: now,
        },
        ...prev.notifications,
      ],
    }))

    if (outcome === 'COMPLETED') {
      onShowToast(`Fee payment settled for ${exam.code} (1 transactional outbox event).`, 'success')
    } else if (outcome === 'PENDING_TIMEOUT') {
      onShowToast('Simulated 504 timeout: payment stays PENDING for safe reconciliation.', 'warn')
    } else {
      onShowToast('Simulated payment decline: retry settlement without creating duplicate ledger rows.', 'warn')
    }
  }

  function handleSelfAllocateAndIssueAdmitCard(application: SyntheticApplication) {
    const candidate = state.candidates.find((c) => c.id === application.candidateId)
    const exam = state.exams.find((e) => e.id === application.examId)
    if (!candidate || !exam) return

    const existingAlloc = state.allocations.find((a) => a.applicationId === application.id)
    if (existingAlloc) {
      onShowToast('Seat allocation and e-admit card already issued for this application.', 'info')
      return
    }

    // Respect capacity & PwBD accessibility preference first, then district preference
    const examCentres = state.centres.filter((c) => c.examId === exam.id)
    const eligibleCentres = examCentres.filter((c) => {
      if (c.allocatedCount >= c.capacity) return false
      if (candidate.requiresAccessibility && !c.accessibilitySupported) return false
      return true
    })

    const preferredCentre =
      eligibleCentres.find((c) => c.district === candidate.districtPreferences[0]) ??
      eligibleCentres.find((c) => c.district === candidate.districtPreferences[1]) ??
      eligibleCentres[0]

    if (!preferredCentre) {
      onShowToast(
        candidate.requiresAccessibility
          ? 'No accessible centre with free seats left for this exam — adjust centre capacity in Admin.'
          : 'All centres for this exam are currently at full seat capacity.',
        'warn',
      )
      return
    }

    const freeShift =
      preferredCentre.shifts.find((s) => s.allocatedCount < s.capacity) ?? preferredCentre.shifts[0]
    if (!freeShift || freeShift.allocatedCount >= freeShift.capacity) {
      onShowToast('No shift capacity left in eligible centres.', 'warn')
      return
    }

    const allocId = nextDemoId('alloc-demo')
    const admitId = nextDemoId('admit-demo')
    const seq = state.allocations.length + 101
    const rollNumber = `${exam.code.split('-')[0]}-${preferredCentre.district.slice(0, 3)}-${seq}`
    const admitNumber = `AC-${exam.code.split('-')[0]}-${seq}`
    const now = nowIso()
    const storageKey = `s3://admit-cards/${exam.id}/${rollNumber}.pdf`
    const payload = `PARIKSHAHUB-SYNTHETIC-QR|${admitNumber}|${rollNumber}|${preferredCentre.code}|S${freeShift.shiftNumber}`

    onUpdateState((prev) => ({
      ...prev,
      centres: prev.centres.map((c) =>
        c.id === preferredCentre.id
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
      ),
      allocations: [
        {
          id: allocId,
          examId: exam.id,
          centreId: preferredCentre.id,
          applicationId: application.id,
          candidateId: candidate.id,
          rollNumber,
          shiftNumber: freeShift.shiftNumber,
          seatNumber: freeShift.allocatedCount + 1,
          status: 'ALLOCATED',
          allocatedAt: now,
        },
        ...prev.allocations,
      ],
      admitCards: [
        {
          id: admitId,
          admitCardNumber: admitNumber,
          allocationId: allocId,
          examId: exam.id,
          applicationId: application.id,
          candidateId: candidate.id,
          rollNumber,
          storageKey,
          checksumSha256: makeFakeSha256(`${admitId}:${rollNumber}:${now}`),
          qrVerificationPayload: payload,
          workerState: 'GENERATED_BY_WORKER_1',
          generatedAt: now,
        },
        ...prev.admitCards,
      ],
      applications: prev.applications.map((a) =>
        a.id === application.id ? { ...a, status: 'ADMIT_CARD_ISSUED' } : a,
      ),
      notifications: [
        {
          id: nextDemoId('notif-demo'),
          candidateId: candidate.id,
          title: `E-Admit Card Issued (${rollNumber})`,
          message: `Allocated ${preferredCentre.name} (${freeShift.label}). Synthetic QR & checksum preview ready.`,
          category: 'ADMIT_CARD',
          read: false,
          createdAt: now,
        },
        ...prev.notifications,
      ],
    }))

    onShowToast(`Allocated ${preferredCentre.name} & generated admit card ${admitNumber}.`, 'success')
    onNavigate('/candidate/admit-card')
  }

  function handleSubmitSimulatedOmr(application: SyntheticApplication) {
    const alloc = state.allocations.find((a) => a.applicationId === application.id)
    const exam = state.exams.find((e) => e.id === application.examId)
    if (!alloc || !exam) {
      onShowToast('Admit card / seat allocation is required before OMR submission.', 'warn')
      return
    }
    if (state.evaluations.some((ev) => ev.applicationId === application.id)) {
      onShowToast('An evaluation sheet is already recorded for this application.', 'info')
      return
    }

    const activeVersion = state.publishedKeyVersionByExam[exam.id] ?? 2
    const questions = state.answerKeyQuestions.length > 0 ? state.answerKeyQuestions : BASE_KEY_QUESTIONS
    const scored = scoreBreakdown(omrAnswers, questions)
    const shiftBoost = alloc.shiftNumber === 2 ? 0.3 : 0.12
    const now = nowIso()

    onUpdateState((prev) => ({
      ...prev,
      evaluations: [
        {
          id: nextDemoId('eval-demo'),
          answerSheetId: nextDemoId('sheet-demo'),
          examId: exam.id,
          applicationId: application.id,
          candidateId: application.candidateId,
          rollNumber: alloc.rollNumber,
          shiftNumber: alloc.shiftNumber,
          scanStatus: 'SCORED',
          activeKeyVersion: activeVersion,
          correctCountV1: scored.correctV1,
          incorrectCountV1: scored.incorrectV1,
          unattemptedCountV1: scored.unattemptedV1,
          rawScoreV1: scored.netV1,
          netScoreV1: scored.netV1,
          normalisedV1: Number((scored.netV1 + shiftBoost).toFixed(2)),
          correctCountV2: scored.correctV2,
          incorrectCountV2: scored.incorrectV2,
          unattemptedCountV2: scored.unattemptedV2,
          rawScoreV2: scored.netV2,
          netScoreV2: scored.netV2,
          normalisedV2: Number((scored.netV2 + shiftBoost).toFixed(2)),
          questionBreakdown: scored.breakdown,
          scoredAt: now,
        },
        ...prev.evaluations,
      ],
      applications: prev.applications.map((a) =>
        a.id === application.id ? { ...a, status: 'EVALUATED' } : a,
      ),
      resultsPublishedByExam: {
        ...prev.resultsPublishedByExam,
        [exam.id]: prev.resultsPublishedByExam[exam.id] ?? true,
      },
      notifications: [
        {
          id: nextDemoId('notif-demo'),
          candidateId: application.candidateId,
          title: `OMR Answer Sheet Evaluated (${alloc.rollNumber})`,
          message: `Scored under Key v${activeVersion}: v1 Net ${scored.netV1.toFixed(2)}, v2 Net ${scored.netV2.toFixed(2)}.`,
          category: 'EVALUATION',
          read: false,
          createdAt: now,
        },
        ...prev.notifications,
      ],
    }))

    onShowToast(`Simulated OMR evaluated for ${alloc.rollNumber} (Key v${activeVersion}).`, 'success')
  }

  function renderAuthGatePanel() {
    return (
      <section className="ph-card" aria-labelledby="ph-auth-heading">
        <div className="ph-card-head">
          <div>
            <h2 id="ph-auth-heading">
              <UserIcon size={18} />
              <span>Candidate Sign In & Registration (Synthetic Local Session)</span>
            </h2>
            <p className="ph-muted-sm">
              Sign in as a synthetic fixture candidate or register a new profile. All entries stay in
              browser memory/<code>localStorage</code> with zero backend requests.
            </p>
          </div>
          <div className="ph-seg-tabs" role="tablist" aria-label="Candidate authentication mode">
            <button
              type="button"
              role="tab"
              aria-selected={authMode === 'login'}
              className={`ph-seg-btn ${authMode === 'login' ? 'is-active' : ''}`}
              onClick={() => setAuthMode('login')}
            >
              Demo Sign In
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={authMode === 'register'}
              className={`ph-seg-btn ${authMode === 'register' ? 'is-active' : ''}`}
              onClick={() => setAuthMode('register')}
            >
              New Registration
            </button>
          </div>
        </div>

        {authMode === 'login' ? (
          <div className="ph-grid-2">
            <form onSubmit={handleLoginSubmit} className="ph-form">
              <label className="ph-label">
                <span>Registration Number or Synthetic Email</span>
                <input
                  type="text"
                  className="ph-input"
                  value={loginLookup}
                  onChange={(e) => setLoginLookup(e.target.value)}
                  placeholder="e.g. REG-SYNTH-1001 or ananya.synth@demo.parikshahub.invalid"
                />
              </label>
              {loginError ? <p className="ph-error-text">{loginError}</p> : null}
              <div className="ph-row-actions">
                <button type="submit" className="ph-btn ph-btn-primary">
                  <LockIcon size={15} />
                  <span>Sign In (Synthetic Demo)</span>
                </button>
              </div>
            </form>

            <div>
              <p className="ph-muted-sm" style={{ marginBottom: '0.6rem' }}>
                One-Click Synthetic Candidate Personas:
              </p>
              <div className="ph-persona-list">
                {state.candidates.map((cand) => {
                  const appsCount = state.applications.filter((a) => a.candidateId === cand.id).length
                  const isCurrent = cand.id === state.activeCandidateId
                  return (
                    <button
                      key={cand.id}
                      type="button"
                      className={`ph-persona-btn ${isCurrent ? 'is-selected' : ''}`}
                      onClick={() => handleQuickSwitch(cand)}
                    >
                      <div>
                        <strong>{cand.fullName}</strong>
                        <div className="ph-muted-xs">
                          {cand.registrationNo} · {cand.category}
                          {cand.requiresAccessibility ? ' · PwBD Accessible' : ''} · {appsCount} app(s)
                        </div>
                      </div>
                      <span className="ph-badge ph-badge-info">
                        {isCurrent ? 'Active' : 'Switch'}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
          </div>
        ) : (
          <form onSubmit={handleRegisterSubmit} className="ph-form">
            <div className="ph-grid-2">
              <label className="ph-label">
                <span>Full Name (Synthetic Demo)</span>
                <input
                  type="text"
                  className="ph-input"
                  value={regName}
                  onChange={(e) => setRegName(e.target.value)}
                  placeholder="e.g. Meera Joshi (Synthetic)"
                  required
                />
              </label>
              <label className="ph-label">
                <span>Email Address</span>
                <input
                  type="email"
                  className="ph-input"
                  value={regEmail}
                  onChange={(e) => setRegEmail(e.target.value)}
                  placeholder="meera.synth@demo.parikshahub.invalid"
                  required
                />
              </label>
              <label className="ph-label">
                <span>10-Digit Synthetic Mobile Number</span>
                <input
                  type="tel"
                  className="ph-input"
                  value={regPhone}
                  onChange={(e) => setRegPhone(e.target.value)}
                  placeholder="9000000199"
                  required
                />
              </label>
              <label className="ph-label">
                <span>Reservation Category</span>
                <select
                  className="ph-input"
                  value={regCategory}
                  onChange={(e) => setRegCategory(e.target.value as CategoryCode)}
                >
                  {CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {cat}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="ph-grid-3">
              <label className="ph-label">
                <span>District Preference 1</span>
                <select
                  className="ph-input"
                  value={regPref1}
                  onChange={(e) => setRegPref1(e.target.value as DistrictCode)}
                >
                  {DISTRICTS.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </label>
              <label className="ph-label">
                <span>District Preference 2</span>
                <select
                  className="ph-input"
                  value={regPref2}
                  onChange={(e) => setRegPref2(e.target.value as DistrictCode)}
                >
                  {DISTRICTS.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </label>
              <label className="ph-label">
                <span>District Preference 3</span>
                <select
                  className="ph-input"
                  value={regPref3}
                  onChange={(e) => setRegPref3(e.target.value as DistrictCode)}
                >
                  {DISTRICTS.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="ph-checkbox-row">
              <input
                type="checkbox"
                checked={regPwbd}
                onChange={(e) => setRegPwbd(e.target.checked)}
              />
              <span>Requires PwBD Ground-Floor Accessible Examination Centre</span>
            </label>

            {regError ? <p className="ph-error-text">{regError}</p> : null}

            <div className="ph-row-actions">
              <button type="submit" className="ph-btn ph-btn-primary">
                <CheckCircleIcon size={16} />
                <span>Create Synthetic Candidate Profile</span>
              </button>
            </div>
          </form>
        )}
      </section>
    )
  }

  // Dashboard View
  if (section === 'dashboard') {
    return (
      <div className="ph-stack-lg">
        {activeCandidate ? (
          <>
            <section className="ph-card ph-profile-banner">
              <div className="ph-profile-head">
                <div>
                  <div className="ph-row-inline">
                    <span className="ph-code-pill">{activeCandidate.registrationNo}</span>
                    <span className="ph-badge ph-badge-info">{activeCandidate.category}</span>
                    {activeCandidate.requiresAccessibility ? (
                      <span className="ph-badge ph-badge-warn">PwBD Accessibility Required</span>
                    ) : null}
                  </div>
                  <h2>{activeCandidate.fullName}</h2>
                  <p className="ph-muted-sm">
                    {activeCandidate.email} · {activeCandidate.phone} · District Preferences:{' '}
                    <strong>{activeCandidate.districtPreferences.join(' → ')}</strong>
                  </p>
                </div>
                <div className="ph-row-actions">
                  <button
                    type="button"
                    className="ph-btn ph-btn-secondary ph-btn-sm"
                    onClick={() => onNavigate('/candidate/exams')}
                  >
                    <FileCheckIcon size={15} />
                    <span>Apply for Exam</span>
                  </button>
                  <button
                    type="button"
                    className="ph-btn ph-btn-ghost ph-btn-sm"
                    onClick={handleLogout}
                  >
                    <span>Sign Out / Switch</span>
                  </button>
                </div>
              </div>

              <div className="ph-kpi-grid">
                <div className="ph-kpi">
                  <span>Applications</span>
                  <strong>{candidateApps.length}</strong>
                </div>
                <div className="ph-kpi">
                  <span>Settled Fees</span>
                  <strong>{candidatePayments.filter((p) => p.status === 'COMPLETED').length}</strong>
                </div>
                <div className="ph-kpi">
                  <span>Admit Cards</span>
                  <strong>{candidateAdmitCards.length}</strong>
                </div>
                <div className="ph-kpi">
                  <span>Evaluated Sheets</span>
                  <strong>{candidateEvaluations.length}</strong>
                </div>
                <div className="ph-kpi">
                  <span>Unread Alerts</span>
                  <strong>{unreadCount}</strong>
                </div>
              </div>

              <div className="ph-inline-pref-bar">
                <label className="ph-checkbox-row">
                  <input
                    type="checkbox"
                    checked={profileAccessibility}
                    onChange={(e) => setProfileAccessibility(e.target.checked)}
                  />
                  <span>Require PwBD Accessible Exam Centre (Scenario 4 routing constraint)</span>
                </label>
                <button
                  type="button"
                  className="ph-btn ph-btn-secondary ph-btn-sm"
                  onClick={handleSaveAccessibilityToggle}
                >
                  Save Preference
                </button>
              </div>
            </section>

            <div className="ph-grid-2">
              <HorizontalBarChart
                title="Candidate Application Pipeline Summary"
                subtitle="Counts across your active synthetic applications"
                items={[
                  {
                    label: 'Submitted',
                    value: candidateApps.filter((a) => a.status === 'SUBMITTED').length,
                    color: '#64748b',
                  },
                  {
                    label: 'Fee Paid',
                    value: candidateApps.filter((a) => a.status === 'FEE_PAID').length,
                    color: '#0284c7',
                  },
                  {
                    label: 'Admit Issued',
                    value: candidateApps.filter((a) => a.status === 'ADMIT_CARD_ISSUED').length,
                    color: '#1e3a5f',
                  },
                  {
                    label: 'Evaluated',
                    value: candidateApps.filter((a) => a.status === 'EVALUATED').length,
                    color: '#0f766e',
                  },
                ]}
              />

              <section className="ph-card">
                <div className="ph-card-head">
                  <h3>Quick Persona Switcher</h3>
                  <span className="ph-badge ph-badge-neutral">{state.candidates.length} Profiles</span>
                </div>
                <div className="ph-persona-list">
                  {state.candidates.map((cand) => (
                    <button
                      key={cand.id}
                      type="button"
                      className={`ph-persona-btn ${cand.id === activeCandidate.id ? 'is-selected' : ''}`}
                      onClick={() => handleQuickSwitch(cand)}
                    >
                      <div>
                        <strong>{cand.fullName}</strong>
                        <div className="ph-muted-xs">
                          {cand.registrationNo} · Prefs: {cand.districtPreferences.join(', ')}
                        </div>
                      </div>
                      <span className="ph-badge ph-badge-info">
                        {cand.id === activeCandidate.id ? 'Active' : 'Use'}
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            </div>
          </>
        ) : null}

        {renderAuthGatePanel()}
      </div>
    )
  }

  // Exams Catalogue
  if (section === 'exams') {
    const filteredExams = state.exams.filter((exam) => {
      const matchesStatus = examStatusFilter === 'ALL' || exam.status === examStatusFilter
      const q = examSearch.trim().toLowerCase()
      const matchesText =
        !q ||
        exam.title.toLowerCase().includes(q) ||
        exam.code.toLowerCase().includes(q) ||
        exam.department.toLowerCase().includes(q)
      return matchesStatus && matchesText
    })

    return (
      <div className="ph-stack-lg">
        <section className="ph-card">
          <div className="ph-card-head">
            <div>
              <h2>Available Examinations & Eligibility Directory</h2>
              <p className="ph-muted-sm">
                Duplicate application guards enforce at most one active application per candidate per
                examination.
              </p>
            </div>
          </div>

          <div className="ph-filter-bar">
            <label className="ph-search-field">
              <SearchIcon size={15} />
              <input
                type="search"
                className="ph-input"
                placeholder="Search exam title, code, or department..."
                value={examSearch}
                onChange={(e) => setExamSearch(e.target.value)}
              />
            </label>
            <select
              className="ph-input ph-select-sm"
              aria-label="Filter examinations by status"
              value={examStatusFilter}
              onChange={(e) =>
                setExamStatusFilter(
                  e.target.value as 'ALL' | 'OPEN' | 'SCHEDULED' | 'RESULTS_PUBLISHED',
                )
              }
            >
              <option value="ALL">All Statuses</option>
              <option value="OPEN">OPEN</option>
              <option value="SCHEDULED">SCHEDULED</option>
              <option value="RESULTS_PUBLISHED">RESULTS PUBLISHED</option>
            </select>
          </div>

          {filteredExams.length === 0 ? (
            <p className="ph-empty-note">No examinations match your search criteria.</p>
          ) : (
            <div className="ph-stack-md">
              {filteredExams.map((exam) => {
                const applied = activeCandidate
                  ? state.applications.find(
                      (a) => a.candidateId === activeCandidate.id && a.examId === exam.id,
                    )
                  : undefined
                const centres = state.centres.filter((c) => c.examId === exam.id)
                const isSelected = selectedExamId === exam.id

                return (
                  <article
                    key={exam.id}
                    className={`ph-exam-row ${isSelected ? 'is-highlighted' : ''}`}
                  >
                    <div className="ph-exam-row-main">
                      <div className="ph-row-inline">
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
                        {applied ? (
                          <span className="ph-badge ph-badge-success">
                            Applied · {applied.status}
                          </span>
                        ) : null}
                      </div>
                      <h3>{exam.title}</h3>
                      <p className="ph-muted-sm">
                        {exam.department} · Scheduled: <strong>{exam.scheduledDate}</strong> ·
                        Deadline: {exam.applicationDeadline} · Fee: {formatInr(exam.feeInPaise)}
                      </p>
                      <p className="ph-eligibility-text">
                        <strong>Eligibility:</strong> {exam.eligibility}
                      </p>
                      <p className="ph-muted-xs">
                        Centres ({centres.length}):{' '}
                        {centres.map((c) => `${c.name} (${c.allocatedCount}/${c.capacity})`).join(' · ')}
                      </p>
                    </div>
                    <div className="ph-exam-row-actions">
                      <button
                        type="button"
                        className="ph-btn ph-btn-secondary ph-btn-sm"
                        onClick={() => onSelectExamId(exam.id)}
                      >
                        {isSelected ? 'Focused' : 'Focus Details'}
                      </button>
                      {applied ? (
                        <button
                          type="button"
                          className="ph-btn ph-btn-primary ph-btn-sm"
                          onClick={() => onNavigate('/candidate/applications')}
                        >
                          View Application
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="ph-btn ph-btn-primary ph-btn-sm"
                          onClick={() => handleApplyExam(exam.id)}
                        >
                          Submit Application
                        </button>
                      )}
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </section>
      </div>
    )
  }

  // Applications & Payment Simulation
  if (section === 'applications') {
    if (!activeCandidate) {
      return renderAuthGatePanel()
    }

    const filteredApps = candidateApps.filter((app) => {
      const exam = state.exams.find((e) => e.id === app.examId)
      const q = appSearch.trim().toLowerCase()
      const matchesStatus = appStatusFilter === 'ALL' || app.status === appStatusFilter
      const matchesQuery =
        !q ||
        app.id.toLowerCase().includes(q) ||
        (exam?.title.toLowerCase().includes(q) ?? false) ||
        (exam?.code.toLowerCase().includes(q) ?? false)
      return matchesStatus && matchesQuery
    })

    const retryTarget = pendingRetryPaymentId
      ? state.payments.find((p) => p.id === pendingRetryPaymentId) ?? null
      : null
    const retryApp = retryTarget
      ? state.applications.find((a) => a.id === retryTarget.applicationId) ?? null
      : null

    return (
      <div className="ph-stack-lg">
        <section className="ph-card">
          <div className="ph-card-head">
            <div>
              <h2>Applications & Idempotent Payment Simulation</h2>
              <p className="ph-muted-sm">
                Simulate payment settlement (`200 OK`), gateway `504` timeouts (`PENDING`), declines
                (`FAILED`), and idempotent reconciliation without duplicate fee debits.
              </p>
            </div>
            <button
              type="button"
              className="ph-btn ph-btn-secondary ph-btn-sm"
              onClick={() => onNavigate('/candidate/exams')}
            >
              + New Application
            </button>
          </div>

          <div className="ph-filter-bar">
            <label className="ph-search-field">
              <SearchIcon size={15} />
              <input
                type="search"
                className="ph-input"
                placeholder="Filter by exam code, title, or application ID..."
                value={appSearch}
                onChange={(e) => setAppSearch(e.target.value)}
              />
            </label>
            <select
              className="ph-input ph-select-sm"
              aria-label="Filter applications by status"
              value={appStatusFilter}
              onChange={(e) => setAppStatusFilter(e.target.value)}
            >
              <option value="ALL">All Application Statuses</option>
              <option value="SUBMITTED">SUBMITTED</option>
              <option value="FEE_PAID">FEE_PAID</option>
              <option value="ADMIT_CARD_ISSUED">ADMIT_CARD_ISSUED</option>
              <option value="EVALUATED">EVALUATED</option>
            </select>
          </div>

          {filteredApps.length === 0 ? (
            <p className="ph-empty-note">
              No applications found for {activeCandidate.fullName}. Browse Available Exams to submit one.
            </p>
          ) : (
            <div className="ph-stack-md">
              {filteredApps.map((app) => {
                const exam = state.exams.find((e) => e.id === app.examId)
                const payment = state.payments.find((p) => p.applicationId === app.id)
                const alloc = state.allocations.find((a) => a.applicationId === app.id)

                return (
                  <article key={app.id} className="ph-app-card">
                    <div className="ph-app-card-top">
                      <div>
                        <div className="ph-row-inline">
                          <span className="ph-code-pill">{exam?.code ?? app.examId}</span>
                          <span className="ph-badge ph-badge-info">{app.status}</span>
                          <span className="ph-mono-xs">{app.id}</span>
                        </div>
                        <h3>{exam?.title ?? 'Examination'}</h3>
                        <p className="ph-muted-xs">
                          Submitted: {app.submittedAt.slice(0, 10)} · Fee:{' '}
                          {exam ? formatInr(exam.feeInPaise) : '—'} · Trace: {app.traceId}
                        </p>
                      </div>

                      <div className="ph-row-actions">
                        {payment?.status === 'COMPLETED' && !alloc ? (
                          <button
                            type="button"
                            className="ph-btn ph-btn-primary ph-btn-sm"
                            onClick={() => handleSelfAllocateAndIssueAdmitCard(app)}
                          >
                            <BuildingIcon size={15} />
                            <span>Allocate Centre & Generate Admit Card</span>
                          </button>
                        ) : null}
                        {alloc ? (
                          <button
                            type="button"
                            className="ph-btn ph-btn-secondary ph-btn-sm"
                            onClick={() => onNavigate('/candidate/admit-card')}
                          >
                            <QrCodeIcon size={15} />
                            <span>Open E-Admit Card ({alloc.rollNumber})</span>
                          </button>
                        ) : null}
                      </div>
                    </div>

                    <div className="ph-payment-panel">
                      <div className="ph-payment-status-row">
                        <div className="ph-row-inline">
                          <CreditCardIcon size={16} />
                          <strong>Fee Settlement:</strong>
                          {payment ? (
                            <span
                              className={`ph-badge ${
                                payment.status === 'COMPLETED'
                                  ? 'ph-badge-success'
                                  : payment.status === 'PENDING'
                                    ? 'ph-badge-warn'
                                    : 'ph-badge-danger'
                              }`}
                            >
                              {payment.status}
                            </span>
                          ) : (
                            <span className="ph-badge ph-badge-neutral">UNPAID</span>
                          )}
                        </div>
                        {payment ? (
                          <span className="ph-mono-xs">
                            Key: {payment.idempotencyKey} · Callbacks: {payment.callbacksReceived} ·
                            Outbox Events: {payment.outboxCompletedEvents}
                          </span>
                        ) : null}
                      </div>

                      {payment?.failureReason ? (
                        <p className="ph-warn-note">
                          <AlertTriangleIcon size={14} />
                          <span>{payment.failureReason}</span>
                        </p>
                      ) : null}

                      <div className="ph-row-actions">
                        {!payment ? (
                          <>
                            <button
                              type="button"
                              className="ph-btn ph-btn-primary ph-btn-sm"
                              onClick={() => handlePaymentSimulation(app, 'COMPLETED')}
                            >
                              Simulate Fee Payment (Success)
                            </button>
                            <button
                              type="button"
                              className="ph-btn ph-btn-secondary ph-btn-sm"
                              onClick={() => handlePaymentSimulation(app, 'PENDING_TIMEOUT')}
                            >
                              Simulate 504 Timeout (Pending)
                            </button>
                            <button
                              type="button"
                              className="ph-btn ph-btn-danger-outline ph-btn-sm"
                              onClick={() => handlePaymentSimulation(app, 'FAILED')}
                            >
                              Simulate Bank Decline (Failed)
                            </button>
                          </>
                        ) : payment.status !== 'COMPLETED' ? (
                          <button
                            type="button"
                            className="ph-btn ph-btn-primary ph-btn-sm"
                            onClick={() => setPendingRetryPaymentId(payment.id)}
                          >
                            <RefreshIcon size={15} />
                            <span>Reconcile & Complete Settlement</span>
                          </button>
                        ) : (
                          <span className="ph-muted-xs">
                            Settled once (Ref: {payment.gatewayTransactionRef}). Additional duplicate
                            callbacks are safely ignored by idempotency.
                          </span>
                        )}
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </section>

        <ConfirmModal
          open={Boolean(retryTarget && retryApp)}
          title="Reconcile & Settle Fee Payment"
          description={
            retryTarget
              ? `Reconcile payment ${retryTarget.id} using idempotency key ${retryTarget.idempotencyKey}? This guarantees exact once-only outbox settlement.`
              : ''
          }
          confirmLabel="Complete Settlement"
          onConfirm={() => {
            if (retryApp) {
              handlePaymentSimulation(retryApp, 'COMPLETED')
            }
            setPendingRetryPaymentId(null)
          }}
          onCancel={() => setPendingRetryPaymentId(null)}
        />
      </div>
    )
  }

  // Admit Card & Allocation Preview
  if (section === 'admit-card') {
    if (!activeCandidate) {
      return renderAuthGatePanel()
    }

    const paidUnallocated = candidateApps.filter(
      (app) =>
        app.status === 'FEE_PAID' &&
        !state.allocations.some((al) => al.applicationId === app.id),
    )

    return (
      <div className="ph-stack-lg">
        {paidUnallocated.length > 0 ? (
          <section className="ph-card ph-notice-card">
            <div className="ph-card-head">
              <div>
                <h3>Ready for Seat Allocation & Admit Card Generation</h3>
                <p className="ph-muted-sm">
                  The following fee-settled applications do not have a hall ticket issued yet.
                </p>
              </div>
            </div>
            <div className="ph-row-actions">
              {paidUnallocated.map((app) => {
                const exam = state.exams.find((e) => e.id === app.examId)
                return (
                  <button
                    key={app.id}
                    type="button"
                    className="ph-btn ph-btn-primary"
                    onClick={() => handleSelfAllocateAndIssueAdmitCard(app)}
                  >
                    <QrCodeIcon size={16} />
                    <span>Allocate Centre & Issue Admit Card ({exam?.code ?? app.examId})</span>
                  </button>
                )
              })}
            </div>
          </section>
        ) : null}

        {candidateAllocations.length === 0 ? (
          <section className="ph-card">
            <h2>E-Admit Card & Exam Centre Allocation</h2>
            <p className="ph-empty-note">
              No seat allocations or admit cards exist yet for {activeCandidate.fullName}. Complete fee
              settlement under Applications first.
            </p>
          </section>
        ) : (
          candidateAllocations.map((alloc) => {
            const exam = state.exams.find((e) => e.id === alloc.examId)
            const centre = state.centres.find((c) => c.id === alloc.centreId)
            const shift = centre?.shifts.find((s) => s.shiftNumber === alloc.shiftNumber)
            const admitCard = candidateAdmitCards.find((ac) => ac.allocationId === alloc.id)

            return (
              <section key={alloc.id} className="ph-card ph-admit-sheet">
                <div className="ph-admit-banner">
                  <div>
                    <span className="ph-code-pill">{exam?.code ?? alloc.examId}</span>
                    <h2>Official E-Admit Card Preview (Synthetic Demo)</h2>
                    <p className="ph-muted-sm">{exam?.title}</p>
                  </div>
                  <div className="ph-row-actions ph-no-print">
                    <button
                      type="button"
                      className="ph-btn ph-btn-secondary ph-btn-sm"
                      onClick={() => window.print()}
                    >
                      <PrinterIcon size={15} />
                      <span>Print E-Admit Card</span>
                    </button>
                  </div>
                </div>

                <div className="ph-admit-body">
                  <dl className="ph-admit-grid">
                    <div>
                      <dt>Candidate Name</dt>
                      <dd>{activeCandidate.fullName}</dd>
                    </div>
                    <div>
                      <dt>Registration No</dt>
                      <dd className="ph-mono-xs">{activeCandidate.registrationNo}</dd>
                    </div>
                    <div>
                      <dt>Roll Number</dt>
                      <dd>
                        <strong>{alloc.rollNumber}</strong>
                      </dd>
                    </div>
                    <div>
                      <dt>Admit Card No</dt>
                      <dd className="ph-mono-xs">{admitCard?.admitCardNumber ?? 'Pending'}</dd>
                    </div>
                    <div>
                      <dt>Examination Centre</dt>
                      <dd>
                        {centre?.name ?? alloc.centreId} ({centre?.city}, {centre?.district})
                      </dd>
                    </div>
                    <div>
                      <dt>Shift & Seat Number</dt>
                      <dd>
                        {shift?.label ?? `Shift ${alloc.shiftNumber}`} · Seat #{alloc.seatNumber}
                      </dd>
                    </div>
                    <div>
                      <dt>Exam Date & Accessibility</dt>
                      <dd>
                        {exam?.scheduledDate} ·{' '}
                        {centre?.accessibilitySupported
                          ? 'PwBD Wheelchair Accessible'
                          : 'Standard Block'}
                      </dd>
                    </div>
                    <div>
                      <dt>Category</dt>
                      <dd>{activeCandidate.category}</dd>
                    </div>
                  </dl>

                  {admitCard ? (
                    <QrPreview
                      payload={admitCard.qrVerificationPayload}
                      admitCardNumber={admitCard.admitCardNumber}
                      rollNumber={alloc.rollNumber}
                    />
                  ) : null}
                </div>

                {admitCard ? (
                  <div className="ph-admit-artifact-meta">
                    <div>
                      <strong>Simulated Object Key:</strong>{' '}
                      <code>{admitCard.storageKey}</code>
                    </div>
                    <div>
                      <strong>SHA-256 Preview:</strong>{' '}
                      <code className="ph-mono-break">{admitCard.checksumSha256}</code>
                    </div>
                    <div>
                      <strong>Worker Trace:</strong>{' '}
                      <span className="ph-badge ph-badge-info">{admitCard.workerState}</span>
                    </div>
                  </div>
                ) : null}
              </section>
            )
          })
        )}
      </div>
    )
  }

  // Results, Simulated OMR & Answer Key v1 -> v2 Diff
  if (section === 'results') {
    if (!activeCandidate) {
      return renderAuthGatePanel()
    }

    const readyForOmr = candidateApps.filter(
      (app) =>
        (app.status === 'ADMIT_CARD_ISSUED' || app.status === 'ALLOCATED') &&
        !state.evaluations.some((ev) => ev.applicationId === app.id),
    )

    return (
      <div className="ph-stack-lg">
        {readyForOmr.length > 0 ? (
          <section className="ph-card">
            <div className="ph-card-head">
              <div>
                <h2>Submit Simulated Answer Sheet (Demo OMR Capture)</h2>
                <p className="ph-muted-sm">
                  Select responses for Questions Q1–Q5 to test deterministic scoring (+1.00 correct,
                  -0.25 negative) and see how Answer Key v2 revisions impact scores.
                </p>
              </div>
            </div>
            <div className="ph-omr-grid">
              {(state.answerKeyQuestions.length > 0
                ? state.answerKeyQuestions
                : BASE_KEY_QUESTIONS
              ).map((q, idx) => (
                <label key={q.questionCode} className="ph-omr-cell">
                  <span>
                    <strong>{q.questionCode}</strong> (v1: {q.v1Answer} → v2:{' '}
                    {q.isDroppedInV2 ? 'DROPPED' : q.v2AcceptedAnswers.join('/')})
                  </span>
                  <select
                    className="ph-input"
                    value={omrAnswers[idx] ?? ''}
                    onChange={(e) => {
                      const val = e.target.value || null
                      setOmrAnswers((prev) => prev.map((cur, i) => (i === idx ? val : cur)))
                    }}
                  >
                    <option value="">Unattempted (0.00)</option>
                    <option value="A">Option A</option>
                    <option value="B">Option B</option>
                    <option value="C">Option C</option>
                    <option value="D">Option D</option>
                  </select>
                </label>
              ))}
            </div>
            <div className="ph-row-actions" style={{ marginTop: '1rem' }}>
              {readyForOmr.map((app) => {
                const exam = state.exams.find((e) => e.id === app.examId)
                return (
                  <button
                    key={app.id}
                    type="button"
                    className="ph-btn ph-btn-primary"
                    onClick={() => handleSubmitSimulatedOmr(app)}
                  >
                    <AwardIcon size={16} />
                    <span>Evaluate Simulated Sheet ({exam?.code ?? app.examId})</span>
                  </button>
                )
              })}
            </div>
          </section>
        ) : null}

        {candidateEvaluations.length === 0 ? (
          <section className="ph-card">
            <h2>Published Results & Revised Answer Key History</h2>
            <p className="ph-empty-note">
              No evaluated answer sheets exist yet for {activeCandidate.fullName}. Obtain an E-Admit
              Card and submit a simulated OMR sheet above, or switch to Ananya Deshmukh / Vikram
              Kulkarni to inspect pre-scored Key v2 revisions.
            </p>
          </section>
        ) : (
          candidateEvaluations.map((ev) => {
            const exam = state.exams.find((e) => e.id === ev.examId)
            const activeKeyVersion = state.publishedKeyVersionByExam[ev.examId] ?? ev.activeKeyVersion
            const isPublished = state.resultsPublishedByExam[ev.examId] ?? true
            const netV2 = ev.netScoreV2
            const netV1 = ev.netScoreV1
            const delta = Number((netV2 - netV1).toFixed(2))
            const activeNet = activeKeyVersion === 2 ? ev.netScoreV2 : ev.netScoreV1
            const activeNorm = activeKeyVersion === 2 ? ev.normalisedV2 : ev.normalisedV1

            return (
              <section key={ev.id} className="ph-card">
                <div className="ph-card-head">
                  <div>
                    <div className="ph-row-inline">
                      <span className="ph-code-pill">{exam?.code ?? ev.examId}</span>
                      <span className="ph-badge ph-badge-info">
                        Active Key v{activeKeyVersion}
                      </span>
                      <span
                        className={`ph-badge ${
                          isPublished ? 'ph-badge-success' : 'ph-badge-warn'
                        }`}
                      >
                        {isPublished ? 'RESULT PUBLISHED' : 'ADMIN HOLD'}
                      </span>
                    </div>
                    <h2>
                      Scorecard — Roll {ev.rollNumber} (Shift {ev.shiftNumber})
                    </h2>
                  </div>
                  <div className="ph-score-pill-box">
                    <span>Final Normalised Score</span>
                    <strong>{isPublished ? activeNorm.toFixed(2) : 'Pending'}</strong>
                  </div>
                </div>

                <div className="ph-kpi-grid">
                  <div className="ph-kpi">
                    <span>Correct (v{activeKeyVersion})</span>
                    <strong>
                      {activeKeyVersion === 2 ? ev.correctCountV2 : ev.correctCountV1}
                    </strong>
                  </div>
                  <div className="ph-kpi">
                    <span>Incorrect (-0.25)</span>
                    <strong>
                      {activeKeyVersion === 2 ? ev.incorrectCountV2 : ev.incorrectCountV1}
                    </strong>
                  </div>
                  <div className="ph-kpi">
                    <span>Unattempted</span>
                    <strong>
                      {activeKeyVersion === 2 ? ev.unattemptedCountV2 : ev.unattemptedCountV1}
                    </strong>
                  </div>
                  <div className="ph-kpi">
                    <span>Net Raw (v{activeKeyVersion})</span>
                    <strong>{activeNet.toFixed(2)}</strong>
                  </div>
                  <div className="ph-kpi">
                    <span>Revision Delta (v1 → v2)</span>
                    <strong>{delta >= 0 ? `+${delta.toFixed(2)}` : delta.toFixed(2)}</strong>
                  </div>
                </div>

                <h3 style={{ marginTop: '1.25rem', marginBottom: '0.5rem' }}>
                  Question-Level Answer Key Revision & Mark-Change Audit
                </h3>
                <div className="ph-table-wrap">
                  <table className="ph-table">
                    <thead>
                      <tr>
                        <th>Question</th>
                        <th>Your Answer</th>
                        <th>Key v1</th>
                        <th>Key v2</th>
                        <th>v1 Marks</th>
                        <th>v2 Marks</th>
                        <th>Explanation</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ev.questionBreakdown.map((qb) => {
                        const qDelta = Number((qb.v2Marks - qb.v1Marks).toFixed(2))
                        return (
                          <tr key={qb.questionCode}>
                            <td>
                              <strong>{qb.questionCode}</strong>
                            </td>
                            <td>{qb.candidateAnswer ?? '—'}</td>
                            <td>
                              {qb.v1Correct} ({qb.v1Outcome})
                            </td>
                            <td>
                              {qb.isDroppedInV2 ? 'DROPPED (+1)' : qb.v2Accepted.join(' / ')} (
                              {qb.v2Outcome})
                            </td>
                            <td>{qb.v1Marks.toFixed(2)}</td>
                            <td>
                              <strong>{qb.v2Marks.toFixed(2)}</strong>{' '}
                              {qDelta !== 0 ? (
                                <span
                                  className={`ph-badge ${
                                    qDelta > 0 ? 'ph-badge-success' : 'ph-badge-danger'
                                  }`}
                                >
                                  {qDelta > 0 ? `+${qDelta.toFixed(2)}` : qDelta.toFixed(2)}
                                </span>
                              ) : null}
                            </td>
                            <td className="ph-muted-xs">
                              {qb.revisionReason ?? 'Unchanged between v1 and v2'}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            )
          })
        )}
      </div>
    )
  }

  // Notifications
  const visibleNotifs =
    notifFilter === 'UNREAD'
      ? candidateNotifications.filter((n) => !n.read)
      : candidateNotifications

  return (
    <section className="ph-card">
      <div className="ph-card-head">
        <div>
          <h2>
            <BellIcon size={18} />
            <span>Notifications & Announcements ({unreadCount} unread)</span>
          </h2>
          <p className="ph-muted-sm">
            Alerts generated from your synthetic application, payment, allocation, and evaluation
            events.
          </p>
        </div>
        <div className="ph-row-actions">
          <button
            type="button"
            className={`ph-btn ph-btn-sm ${
              notifFilter === 'ALL' ? 'ph-btn-primary' : 'ph-btn-secondary'
            }`}
            onClick={() => setNotifFilter('ALL')}
          >
            All ({candidateNotifications.length})
          </button>
          <button
            type="button"
            className={`ph-btn ph-btn-sm ${
              notifFilter === 'UNREAD' ? 'ph-btn-primary' : 'ph-btn-secondary'
            }`}
            onClick={() => setNotifFilter('UNREAD')}
          >
            Unread ({unreadCount})
          </button>
          {unreadCount > 0 ? (
            <button
              type="button"
              className="ph-btn ph-btn-secondary ph-btn-sm"
              onClick={() => {
                onUpdateState((prev) => ({
                  ...prev,
                  notifications: prev.notifications.map((n) =>
                    n.candidateId === 'ALL' || n.candidateId === activeCandidate?.id
                      ? { ...n, read: true }
                      : n,
                  ),
                }))
                onShowToast('Marked candidate notifications as read.', 'info')
              }}
            >
              Mark All Read
            </button>
          ) : null}
        </div>
      </div>

      {visibleNotifs.length === 0 ? (
        <p className="ph-empty-note">No notifications in this view.</p>
      ) : (
        <div className="ph-stack-sm">
          {visibleNotifs.map((n) => (
            <article
              key={n.id}
              className={`ph-notif-item ${n.read ? 'is-read' : 'is-unread'}`}
            >
              <div>
                <div className="ph-row-inline">
                  <span className="ph-badge ph-badge-info">{n.category}</span>
                  <strong>{n.title}</strong>
                  {!n.read ? <span className="ph-badge ph-badge-warn">Unread</span> : null}
                </div>
                <p className="ph-muted-sm">{n.message}</p>
                <span className="ph-muted-xs">{n.createdAt}</span>
              </div>
              {!n.read ? (
                <button
                  type="button"
                  className="ph-btn ph-btn-secondary ph-btn-sm"
                  onClick={() =>
                    onUpdateState((prev) => ({
                      ...prev,
                      notifications: prev.notifications.map((item) =>
                        item.id === n.id ? { ...item, read: true } : item,
                      ),
                    }))
                  }
                >
                  Mark Read
                </button>
              ) : null}
            </article>
          ))}
        </div>
      )}
    </section>
  )
}

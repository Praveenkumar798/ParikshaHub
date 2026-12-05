import { useCallback, useEffect, useState } from 'react'
import {
  API_URLS,
  checkAllServicesHealth,
  requestJson,
  type AppMode,
  type ServiceHealth,
} from './api'
import { DemoView } from './DemoView'
import './App.css'

type TabId = 'candidate' | 'exams' | 'evaluation' | 'scenarios'

interface PaymentRecord {
  id: string
  applicationId: string
  amount: number
  currency: string
  status: string
  idempotencyKey: string
  gatewayTransactionRef: string | null
  failureReason: string | null
  updatedAt: string
}

interface ApplicationDetail {
  id: string
  candidateId: string
  examId: string
  category: string
  status: string
  submittedAt: string
  candidate: {
    id: string
    fullName: string
    email: string
    phone: string | null
  }
  payments: PaymentRecord[]
}

interface CentreRecord {
  id: string
  code: string
  name: string
  city: string
  district: string
  accessibilitySupported: boolean
  capacity: number
  allocatedCount: number
  availableSeats: number
}

interface ExamRecord {
  id: string
  code: string
  title: string
  scheduledDate: string
  shiftCount: number
  status: string
  totalCapacity: number
  totalAllocated: number
  availableSeats: number
  centres: CentreRecord[]
}

interface AllocationRecord {
  id: string
  applicationId: string
  candidateId: string
  paymentId: string
  shiftNumber: number
  seatNumber: number
  rollNumber: string
  status: string
  allocatedAt: string
  centre: {
    code: string
    name: string
    district: string
    accessibilitySupported: boolean
  }
}

interface EvaluationStatus {
  examId: string
  activeAnswerKeyVersion: number | null
  activeKeyIsFinal: boolean
  expectedAnswerSheetCount: number | null
  publishAt: string | null
  scoredForActiveKey: number
  totalScoredRecords: number
  resultPublished: boolean
}

interface ScoreRecord {
  id: string
  answerSheetId: string
  rollNumber: string
  shiftNumber: number
  answerKeyVersionNumber: number
  correctCount: number
  incorrectCount: number
  unattemptedCount: number
  rawScore: number
  negativeScore: number
  netScore: number
  normalisedScore: number | null
}

interface SheetDiff {
  answerSheetId: string
  previousVersion: number | null
  latestVersion: number
  previousNetScore: number | null
  latestNetScore: number
  netScoreDelta: number
  previousNormalisedScore: number | null
  latestNormalisedScore: number | null
  normalisedDelta: number | null
  changedQuestions: Array<{
    questionNumber: number
    questionCode: string
    previousOutcome: string
    newOutcome: string
    previousMarks: number
    newMarks: number
    reason: string
  }>
}

function statusBadgeClass(status: string): string {
  const upper = status.toUpperCase()
  if (['COMPLETED', 'ALLOCATED', 'PUBLISHED', 'SCHEDULED'].includes(upper)) return 'badge badge-ok'
  if (['PENDING', 'SUBMITTED', 'DRAFT', 'SUPERSEDED', 'UNSETTLED'].includes(upper)) return 'badge badge-warn'
  if (['FAILED', 'CANCELLED'].includes(upper)) return 'badge badge-err'
  return 'badge badge-neutral'
}

function makeIdempotencyKey(appId: string): string {
  return `ui-${appId}-${crypto.randomUUID().slice(0, 8)}`
}

function defaultScheduledDateIso(): string {
  return new Date(Date.now() + 7 * 86400_000).toISOString()
}

function makeProbeSuffix(): string {
  return crypto.randomUUID().slice(0, 5).toUpperCase()
}

function nowTimeLabel(): string {
  return new Date().toLocaleTimeString()
}

function LocalWorkspaceConsole() {
  const [appMode, setAppMode] = useState<AppMode>('live')
  const [activeTab, setActiveTab] = useState<TabId>('candidate')
  const [healthList, setHealthList] = useState<ServiceHealth[]>([])
  const [healthLoading, setHealthLoading] = useState(false)

  // Live API state
  const [exams, setExams] = useState<ExamRecord[]>([])
  const [selectedExamId, setSelectedExamId] = useState('')
  const [allocations, setAllocations] = useState<AllocationRecord[]>([])
  const [examError, setExamError] = useState<string | null>(null)

  const [fullName, setFullName] = useState('')
  const [email, setEmail] = useState('')
  const [phone, setPhone] = useState('')
  const [candidateIdInput, setCandidateIdInput] = useState('')
  const [appExamIdInput, setAppExamIdInput] = useState('')
  const [categoryInput, setCategoryInput] = useState<'GENERAL' | 'OBC' | 'SC' | 'ST' | 'EWS'>('GENERAL')
  const [lookupAppId, setLookupAppId] = useState('')
  const [lookupPayId, setLookupPayId] = useState('')
  const [appDetail, setAppDetail] = useState<ApplicationDetail | null>(null)
  const [paymentDetail, setPaymentDetail] = useState<PaymentRecord | null>(null)
  const [gatewayStatusJson, setGatewayStatusJson] = useState<unknown>(null)
  const [candidateMsg, setCandidateMsg] = useState<string | null>(null)
  const [candidateErr, setCandidateErr] = useState<string | null>(null)

  const [newExamCode, setNewExamCode] = useState('')
  const [newExamTitle, setNewExamTitle] = useState('')
  const [newExamShifts, setNewExamShifts] = useState('2')
  const [centreCode, setCentreCode] = useState('')
  const [centreName, setCentreName] = useState('')
  const [centreDistrict, setCentreDistrict] = useState('PUNE')
  const [centreCapacity, setCentreCapacity] = useState('100')
  const [centreAccessible, setCentreAccessible] = useState(true)
  const [examMsg, setExamMsg] = useState<string | null>(null)

  const [evalExamId, setEvalExamId] = useState('')
  const [evalStatus, setEvalStatus] = useState<EvaluationStatus | null>(null)
  const [evalScores, setEvalScores] = useState<ScoreRecord[]>([])
  const [evalMsg, setEvalMsg] = useState<string | null>(null)
  const [evalErr, setEvalErr] = useState<string | null>(null)
  const [scanAllocId, setScanAllocId] = useState('')
  const [scanOutcome, setScanOutcome] = useState<'SUCCESS' | 'FAIL'>('SUCCESS')
  const [scanQ1, setScanQ1] = useState('A')
  const [scanQ2, setScanQ2] = useState('B')
  const [sheetLookupId, setSheetLookupId] = useState('')
  const [sheetDiff, setSheetDiff] = useState<SheetDiff | null>(null)

  const [probeRunning, setProbeRunning] = useState(false)
  const [probeLogs, setProbeLogs] = useState<string[]>([])

  const refreshHealth = useCallback(async () => {
    if (appMode === 'demo') return
    setHealthLoading(true)
    try {
      const list = await checkAllServicesHealth()
      setHealthList(list)
    } finally {
      setHealthLoading(false)
    }
  }, [appMode])

  const loadExams = useCallback(async () => {
    if (appMode === 'demo') return
    setExamError(null)
    const res = await requestJson<{ data: ExamRecord[] }>(`${API_URLS.examination}/api/exams`)
    if (!res.ok || !res.data) {
      setExamError(`Examination Service unavailable: ${res.error ?? 'Unknown error'}`)
      return
    }
    setExams(res.data.data)
    if (res.data.data.length > 0 && !selectedExamId) {
      const firstId = res.data.data[0].id
      setSelectedExamId(firstId)
      setAppExamIdInput(firstId)
      setEvalExamId(firstId)
    }
  }, [appMode, selectedExamId])

  useEffect(() => {
    if (appMode !== 'live') return
    let active = true
    void Promise.all([
      checkAllServicesHealth(),
      requestJson<{ data: ExamRecord[] }>(`${API_URLS.examination}/api/exams`),
    ]).then(([health, examsRes]) => {
      if (!active) return
      setHealthList(health)
      if (!examsRes.ok || !examsRes.data) {
        setExamError(`Examination Service unavailable: ${examsRes.error ?? 'Unknown error'}`)
        return
      }
      setExamError(null)
      setExams(examsRes.data.data)
      if (examsRes.data.data.length > 0) {
        const firstId = examsRes.data.data[0].id
        setSelectedExamId((prev) => prev || firstId)
        setAppExamIdInput((prev) => prev || firstId)
        setEvalExamId((prev) => prev || firstId)
      }
    })
    return () => {
      active = false
    }
  }, [appMode])

  useEffect(() => {
    if (appMode !== 'live' || !selectedExamId) return
    let active = true
    void requestJson<{ data: AllocationRecord[] }>(
      `${API_URLS.examination}/api/exams/${selectedExamId}/allocations`,
    ).then((res) => {
      if (!active) return
      setAllocations(res.ok && res.data ? res.data.data : [])
    })
    return () => {
      active = false
    }
  }, [appMode, selectedExamId])

  const handleLookupApplication = async (idOverride?: string) => {
    const id = (idOverride ?? lookupAppId).trim()
    if (!id) return
    setCandidateErr(null)
    const res = await requestJson<{ data: ApplicationDetail }>(`${API_URLS.application}/api/applications/${id}`)
    if (!res.ok || !res.data) {
      setCandidateErr(`Lookup application failed: ${res.error}`)
      return
    }
    setAppDetail(res.data.data)
    if (res.data.data.payments[0]) {
      setLookupPayId(res.data.data.payments[0].id)
      setPaymentDetail(res.data.data.payments[0])
    }
  }

  const handleLookupPayment = async (idOverride?: string) => {
    const id = (idOverride ?? lookupPayId).trim()
    if (!id) return
    setCandidateErr(null)
    const res = await requestJson<{ data: PaymentRecord }>(`${API_URLS.application}/api/payments/${id}`)
    if (!res.ok || !res.data) {
      setCandidateErr(`Lookup payment failed: ${res.error}`)
      return
    }
    setPaymentDetail(res.data.data)
    const gwRes = await requestJson<unknown>(`${API_URLS.paymentGateway}/api/payments/${id}/status`)
    setGatewayStatusJson(gwRes.ok ? gwRes.data : { gatewayStatusCheck: gwRes.error })
  }

  const handleCreateCandidate = async () => {
    setCandidateErr(null)
    setCandidateMsg(null)
    const res = await requestJson<{ data: { id: string } }>(`${API_URLS.application}/api/candidates`, {
      method: 'POST',
      body: JSON.stringify({ fullName, email, ...(phone.trim() ? { phone: phone.trim() } : {}) }),
    })
    if (!res.ok || !res.data) {
      setCandidateErr(`Candidate registration failed: ${res.error}`)
      return
    }
    setCandidateIdInput(res.data.data.id)
    setCandidateMsg(`Registered candidate ${res.data.data.id}`)
  }

  const handleSubmitApplication = async () => {
    setCandidateErr(null)
    setCandidateMsg(null)
    const res = await requestJson<{ applicationId: string; traceId: string }>(
      `${API_URLS.application}/api/applications`,
      {
        method: 'POST',
        body: JSON.stringify({
          candidateId: candidateIdInput.trim(),
          examId: appExamIdInput.trim(),
          category: categoryInput,
        }),
      },
    )
    if (!res.ok || !res.data) {
      setCandidateErr(`Application submission failed: ${res.error}`)
      return
    }
    setLookupAppId(res.data.applicationId)
    setCandidateMsg(`Application ${res.data.applicationId} submitted (traceId: ${res.data.traceId})`)
    await handleLookupApplication(res.data.applicationId)
  }

  const handleRequestPayment = async () => {
    setCandidateErr(null)
    setCandidateMsg(null)
    if (!lookupAppId.trim()) {
      setCandidateErr('Enter or create an Application ID first')
      return
    }
    const idempotencyKey = makeIdempotencyKey(lookupAppId.trim())
    const res = await requestJson<{ paymentId: string; status: string; traceId?: string }>(
      `${API_URLS.application}/api/payments/request`,
      {
        method: 'POST',
        body: JSON.stringify({
          applicationId: lookupAppId.trim(),
          idempotencyKey,
        }),
      },
    )
    if (!res.ok || !res.data) {
      setCandidateErr(`Payment request failed: ${res.error}`)
      return
    }
    setLookupPayId(res.data.paymentId)
    setCandidateMsg(`Payment ${res.data.paymentId} created (${res.data.status})`)
    await handleLookupPayment(res.data.paymentId)
    await handleLookupApplication(lookupAppId.trim())
  }

  const handleReconcilePayment = async () => {
    const id = lookupPayId.trim()
    if (!id) return
    setCandidateErr(null)
    setCandidateMsg(null)
    const res = await requestJson<{ reconciled: boolean; status: string; idempotent?: boolean }>(
      `${API_URLS.application}/api/payments/${id}/reconcile`,
      { method: 'POST', body: JSON.stringify({}) },
    )
    if (!res.ok || !res.data) {
      setCandidateErr(`Reconcile failed: ${res.error}`)
      return
    }
    setCandidateMsg(
      `Reconcile response: status=${res.data.status}, reconciled=${String(res.data.reconciled)}, idempotent=${String(res.data.idempotent ?? false)}`,
    )
    await handleLookupPayment(id)
    if (lookupAppId.trim()) await handleLookupApplication(lookupAppId.trim())
  }

  const handleCreateExam = async () => {
    setExamError(null)
    setExamMsg(null)
    const res = await requestJson<{ examId: string }>(`${API_URLS.examination}/api/exams`, {
      method: 'POST',
      body: JSON.stringify({
        code: newExamCode.trim(),
        title: newExamTitle.trim(),
        scheduledDate: defaultScheduledDateIso(),
        shiftCount: Number.parseInt(newExamShifts, 10) || 1,
        status: 'SCHEDULED',
      }),
    })
    if (!res.ok || !res.data) {
      setExamError(`Create exam failed: ${res.error}`)
      return
    }
    setSelectedExamId(res.data.examId)
    setAppExamIdInput(res.data.examId)
    setEvalExamId(res.data.examId)
    setExamMsg(`Created exam ${res.data.examId}`)
    await loadExams()
  }

  const handleCreateCentre = async () => {
    if (!selectedExamId) {
      setExamError('Select an exam first')
      return
    }
    setExamError(null)
    setExamMsg(null)
    const cap = Number.parseInt(centreCapacity, 10) || 50
    const exam = exams.find((e) => e.id === selectedExamId)
    const shiftsCount = exam?.shiftCount ?? 1
    const perShift = Math.max(1, Math.floor(cap / shiftsCount))
    const shifts = Array.from({ length: shiftsCount }, (_, idx) => ({
      shiftNumber: idx + 1,
      capacity: perShift,
    }))

    const res = await requestJson<{ data: CentreRecord }>(
      `${API_URLS.examination}/api/exams/${selectedExamId}/centres`,
      {
        method: 'POST',
        body: JSON.stringify({
          code: centreCode.trim(),
          name: centreName.trim(),
          city: centreDistrict.trim(),
          district: centreDistrict.trim().toUpperCase(),
          accessibilitySupported: centreAccessible,
          capacity: perShift * shiftsCount,
          shifts,
        }),
      },
    )
    if (!res.ok || !res.data) {
      setExamError(`Create centre failed: ${res.error}`)
      return
    }
    setExamMsg(`Added centre ${res.data.data.code} (${res.data.data.district})`)
    await loadExams()
  }

  const loadEvaluationOverview = async () => {
    const id = evalExamId.trim()
    if (!id) return
    setEvalErr(null)
    const [stRes, resRes] = await Promise.all([
      requestJson<{ data: EvaluationStatus }>(`${API_URLS.evaluation}/api/evaluations/exams/${id}/status`),
      requestJson<{ data: { scores: ScoreRecord[] } }>(`${API_URLS.evaluation}/api/evaluations/exams/${id}/results`),
    ])
    if (!stRes.ok || !stRes.data) {
      setEvalErr(`Evaluation status error: ${stRes.error}`)
      return
    }
    setEvalStatus(stRes.data.data)
    setEvalScores(resRes.ok && resRes.data ? resRes.data.data.scores : [])
  }

  const handlePublishDemoAnswerKey = async () => {
    const id = evalExamId.trim()
    if (!id) {
      setEvalErr('Enter Exam ID first')
      return
    }
    setEvalErr(null)
    setEvalMsg(null)
    const res = await requestJson<{ data: { version: number } }>(
      `${API_URLS.evaluation}/api/evaluations/exams/${id}/answer-keys`,
      {
        method: 'POST',
        body: JSON.stringify({
          isFinal: true,
          normalizationVersion: 'v1',
          questions: [
            { shiftNumber: 1, questionNumber: 1, correctAnswer: 'A', marksCorrect: 1, marksIncorrect: 0.25 },
            { shiftNumber: 1, questionNumber: 2, correctAnswer: 'B', marksCorrect: 1, marksIncorrect: 0.25 },
          ],
        }),
      },
    )
    if (!res.ok || !res.data) {
      setEvalErr(`Answer key publish failed: ${res.error}`)
      return
    }
    setEvalMsg(`Published answer key v${res.data.data.version}`)
    await loadEvaluationOverview()
  }

  const handleSubmitScan = async () => {
    setEvalErr(null)
    setEvalMsg(null)
    const targetAlloc = allocations.find((a) => a.id === scanAllocId)
    if (!targetAlloc || !evalExamId.trim()) {
      setEvalErr('Select an allocated candidate from the Allocation dropdown first')
      return
    }
    const res = await requestJson<{ answerSheetId: string; idempotent: boolean; traceId: string }>(
      `${API_URLS.scanningHub}/api/scans`,
      {
        method: 'POST',
        body: JSON.stringify({
          examId: evalExamId.trim(),
          applicationId: targetAlloc.applicationId,
          candidateId: targetAlloc.candidateId,
          allocationId: targetAlloc.id,
          rollNumber: targetAlloc.rollNumber,
          idempotencyKey: `ui-scan-${evalExamId.trim()}-${targetAlloc.id}`,
          simulatedOutcome: scanOutcome,
          answers: [
            { questionNumber: 1, rawAnswer: scanQ1 || null },
            { questionNumber: 2, rawAnswer: scanQ2 || null },
          ],
        }),
      },
    )
    if (!res.ok || !res.data) {
      setEvalErr(`Scan upload error (${res.status}): ${res.error}`)
      return
    }
    setSheetLookupId(res.data.answerSheetId)
    setEvalMsg(
      `Scan submitted -> answerSheetId=${res.data.answerSheetId}, idempotent=${String(res.data.idempotent)}`,
    )
    await loadEvaluationOverview()
  }

  const handleLookupSheetDiff = async () => {
    const id = sheetLookupId.trim()
    if (!id) return
    setEvalErr(null)
    const res = await requestJson<{ data: SheetDiff }>(`${API_URLS.evaluation}/api/evaluations/sheets/${id}/diff`)
    if (!res.ok || !res.data) {
      setEvalErr(`Sheet diff lookup failed: ${res.error}`)
      return
    }
    setSheetDiff(res.data.data)
  }

  const runLiveHappyPathProbe = async () => {
    if (appMode !== 'live') return
    setProbeRunning(true)
    const logs: string[] = []
    const push = (line: string) => {
      logs.push(`[${nowTimeLabel()}] ${line}`)
      setProbeLogs([...logs])
    }
    try {
      const suffix = makeProbeSuffix()
      const traceId = `ui-probe-${suffix}`
      push(`Starting live API probe (traceId=${traceId})`)

      const exRes = await requestJson<{ examId: string }>(`${API_URLS.examination}/api/exams`, {
        method: 'POST',
        headers: { 'x-trace-id': traceId },
        body: JSON.stringify({
          code: `LIVE-${suffix}`,
          title: `Live Probe Exam ${suffix}`,
          scheduledDate: defaultScheduledDateIso(),
          shiftCount: 1,
          status: 'SCHEDULED',
        }),
      })
      if (!exRes.ok || !exRes.data) {
        push(`ABORT: POST /api/exams failed -> ${exRes.error}`)
        return
      }
      const examId = exRes.data.examId
      push(`1. Created Exam ${examId}`)

      const cRes = await requestJson<{ data: CentreRecord }>(
        `${API_URLS.examination}/api/exams/${examId}/centres`,
        {
          method: 'POST',
          body: JSON.stringify({
            code: `C-${suffix}`,
            name: `Live Centre ${suffix}`,
            city: 'Pune',
            district: 'PUNE',
            accessibilitySupported: true,
            capacity: 25,
            shifts: [{ shiftNumber: 1, capacity: 25 }],
          }),
        },
      )
      if (!cRes.ok) {
        push(`ABORT: POST /api/exams/${examId}/centres failed -> ${cRes.error}`)
        return
      }
      push(`2. Created Centre ${cRes.data?.data.code} (cap=25)`)

      const candRes = await requestJson<{ data: { id: string } }>(`${API_URLS.application}/api/candidates`, {
        method: 'POST',
        body: JSON.stringify({
          fullName: `Live Probe Candidate ${suffix}`,
          email: `probe-${suffix.toLowerCase()}@parikshahub.local`,
          phone: '9800000000',
        }),
      })
      if (!candRes.ok || !candRes.data) {
        push(`ABORT: POST /api/candidates failed -> ${candRes.error}`)
        return
      }
      const candidateId = candRes.data.data.id
      push(`3. Registered Candidate ${candidateId}`)

      const appRes = await requestJson<{ applicationId: string }>(`${API_URLS.application}/api/applications`, {
        method: 'POST',
        headers: { 'x-trace-id': traceId },
        body: JSON.stringify({ candidateId, examId, category: 'GENERAL' }),
      })
      if (!appRes.ok || !appRes.data) {
        push(`ABORT: POST /api/applications failed -> ${appRes.error}`)
        return
      }
      const applicationId = appRes.data.applicationId
      setLookupAppId(applicationId)
      push(`4. Submitted Application ${applicationId}`)

      const payRes = await requestJson<{ paymentId: string; status: string }>(
        `${API_URLS.application}/api/payments/request`,
        {
          method: 'POST',
          headers: { 'x-trace-id': traceId },
          body: JSON.stringify({ applicationId, idempotencyKey: `probe-${applicationId}` }),
        },
      )
      if (!payRes.ok || !payRes.data) {
        push(`ABORT: POST /api/payments/request failed -> ${payRes.error}`)
        return
      }
      const paymentId = payRes.data.paymentId
      setLookupPayId(paymentId)
      push(`5. Requested Payment ${paymentId} (initial=${payRes.data.status}) -> polling workers...`)

      let settledStatus = payRes.data.status
      let allocatedSeat: AllocationRecord | undefined
      for (let i = 0; i < 12; i += 1) {
        await new Promise((r) => setTimeout(r, 1000))
        const pCheck = await requestJson<{ data: PaymentRecord }>(`${API_URLS.application}/api/payments/${paymentId}`)
        if (pCheck.ok && pCheck.data) {
          settledStatus = pCheck.data.data.status
        }
        const alCheck = await requestJson<{ data: AllocationRecord[] }>(
          `${API_URLS.examination}/api/exams/${examId}/allocations`,
        )
        allocatedSeat = alCheck.data?.data.find((a) => a.applicationId === applicationId)
        if (settledStatus === 'COMPLETED' && allocatedSeat) {
          break
        }
      }

      push(`6. Payment status=${settledStatus}`)
      if (allocatedSeat) {
        push(
          `7. Seat allocated: roll=${allocatedSeat.rollNumber}, centre=${allocatedSeat.centre.code}, seat=${allocatedSeat.seatNumber}`,
        )
      } else {
        push('7. No seat allocated within 12s (ensure outbox & payment/allocation workers are running).')
      }

      await loadExams()
      setSelectedExamId(examId)
      setEvalExamId(examId)
    } finally {
      setProbeRunning(false)
    }
  }

  if (appMode === 'demo') {
    return <DemoView onSwitchToLive={() => setAppMode('live')} />
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <h1>ParikshaHub</h1>
            <p>Event-Driven State Recruitment Examination Console (Live Local Service APIs)</p>
          </div>
          <div className="health-strip">
            <div className="mode-switch">
              <button type="button" className="btn" onClick={() => setAppMode('demo')}>
                Synthetic Demo
              </button>
              <button type="button" className="btn btn-primary" disabled>
                Live Local APIs
              </button>
            </div>
            {healthList.map((s) => (
              <span key={s.key} className="health-pill" title={`${s.baseUrl}: ${s.detail}`}>
                <span className={`dot ${s.ok && (s.dbOk === null || s.dbOk) ? 'dot-ok' : 'dot-down'}`} />
                {s.name}
                {s.hasDbCheck ? (s.dbOk ? ' (DB)' : ' (DB Err)') : ''}
              </span>
            ))}
            <button
              type="button"
              className="btn"
              onClick={() => void refreshHealth()}
              disabled={healthLoading}
            >
              {healthLoading ? 'Checking...' : 'Refresh Health'}
            </button>
          </div>
        </div>
      </header>

      <nav className="nav-tabs" aria-label="Primary Views">
        <div className="nav-tabs-inner">
          <button
            type="button"
            className={`tab-btn ${activeTab === 'candidate' ? 'active' : ''}`}
            onClick={() => setActiveTab('candidate')}
          >
            Candidate & Payment
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === 'exams' ? 'active' : ''}`}
            onClick={() => setActiveTab('exams')}
          >
            Allocation & Admit Cards
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === 'evaluation' ? 'active' : ''}`}
            onClick={() => setActiveTab('evaluation')}
          >
            Scanning & Evaluation
          </button>
          <button
            type="button"
            className={`tab-btn ${activeTab === 'scenarios' ? 'active' : ''}`}
            onClick={() => setActiveTab('scenarios')}
          >
            Admin Scenarios & Health
          </button>
        </div>
      </nav>

      <main className="main-content">
        <>
          {examError && <div className="error-box">{examError}</div>}

            {activeTab === 'candidate' && (
              <>
                {candidateErr && <div className="error-box">{candidateErr}</div>}
                {candidateMsg && <div className="notice">{candidateMsg}</div>}
                <div className="grid-2">
                  <section className="card">
                    <h2>1. Candidate & Application Submission</h2>
                    <div className="form-grid">
                      <div className="field">
                        <label htmlFor="cand-name">Full Name</label>
                        <input
                          id="cand-name"
                          value={fullName}
                          onChange={(e) => setFullName(e.target.value)}
                          placeholder="Applicant Name"
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="cand-email">Email</label>
                        <input
                          id="cand-email"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          placeholder="applicant@example.com"
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="cand-phone">Phone (optional)</label>
                        <input
                          id="cand-phone"
                          value={phone}
                          onChange={(e) => setPhone(e.target.value)}
                          placeholder="9800000001"
                        />
                      </div>
                    </div>
                    <div className="row-actions">
                      <button type="button" className="btn btn-primary" onClick={() => void handleCreateCandidate()}>
                        Register Candidate
                      </button>
                    </div>

                    <h3>Submit Exam Application</h3>
                    <div className="form-grid">
                      <div className="field">
                        <label htmlFor="app-cand-id">Candidate ID</label>
                        <input
                          id="app-cand-id"
                          value={candidateIdInput}
                          onChange={(e) => setCandidateIdInput(e.target.value)}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="app-exam-id">Exam</label>
                        <select
                          id="app-exam-id"
                          value={appExamIdInput}
                          onChange={(e) => setAppExamIdInput(e.target.value)}
                        >
                          <option value="">-- Select exam --</option>
                          {exams.map((ex) => (
                            <option key={ex.id} value={ex.id}>
                              {ex.code} — {ex.title}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="field">
                        <label htmlFor="app-cat">Category</label>
                        <select
                          id="app-cat"
                          value={categoryInput}
                          onChange={(e) => setCategoryInput(e.target.value as typeof categoryInput)}
                        >
                          <option value="GENERAL">GENERAL</option>
                          <option value="OBC">OBC</option>
                          <option value="SC">SC</option>
                          <option value="ST">ST</option>
                          <option value="EWS">EWS</option>
                        </select>
                      </div>
                    </div>
                    <div className="row-actions">
                      <button type="button" className="btn btn-primary" onClick={() => void handleSubmitApplication()}>
                        Submit Application
                      </button>
                      <button type="button" className="btn btn-secondary" onClick={() => void handleRequestPayment()}>
                        Request Payment (₹500)
                      </button>
                    </div>
                  </section>

                  <section className="card">
                    <h2>2. Lookup Application & Reconcile Payment</h2>
                    <div className="form-grid">
                      <div className="field">
                        <label htmlFor="lookup-app">Application UUID</label>
                        <input id="lookup-app" value={lookupAppId} onChange={(e) => setLookupAppId(e.target.value)} />
                      </div>
                      <div className="field">
                        <label htmlFor="lookup-pay">Payment UUID</label>
                        <input id="lookup-pay" value={lookupPayId} onChange={(e) => setLookupPayId(e.target.value)} />
                      </div>
                    </div>
                    <div className="row-actions">
                      <button type="button" className="btn btn-primary" onClick={() => void handleLookupApplication()}>
                        Fetch Application
                      </button>
                      <button type="button" className="btn" onClick={() => void handleLookupPayment()}>
                        Fetch Payment + Gateway Status
                      </button>
                      <button type="button" className="btn btn-secondary" onClick={() => void handleReconcilePayment()}>
                        Reconcile via Gateway
                      </button>
                    </div>

                    {appDetail && (
                      <div className="kv-grid">
                        <div className="kv-item">
                          <div className="k">Candidate</div>
                          <div className="v">{appDetail.candidate.fullName}</div>
                        </div>
                        <div className="kv-item">
                          <div className="k">Application Status</div>
                          <div className="v">
                            <span className={statusBadgeClass(appDetail.status)}>{appDetail.status}</span>
                          </div>
                        </div>
                        <div className="kv-item">
                          <div className="k">Category</div>
                          <div className="v">{appDetail.category}</div>
                        </div>
                        <div className="kv-item">
                          <div className="k">Payments</div>
                          <div className="v">{appDetail.payments.length}</div>
                        </div>
                      </div>
                    )}

                    {paymentDetail && (
                      <pre className="json-pre">
                        {JSON.stringify({ payment: paymentDetail, gatewayStatus: gatewayStatusJson }, null, 2)}
                      </pre>
                    )}
                  </section>
                </div>
              </>
            )}

            {activeTab === 'exams' && (
              <>
                {examMsg && <div className="notice">{examMsg}</div>}
                <div className="notice notice-warn">
                  <strong>Admit Card Status Note:</strong> `admit-card-worker` generates deterministic PDFs into MinIO
                  (`admit-cards/&lt;examId&gt;/&lt;applicationId&gt;.pdf`) and records metadata in PostgreSQL
                  `examination.AdmitCard`. `examination-service` does not currently expose an HTTP admit-card
                  lookup/download route; verify PDFs via MinIO Console (`http://127.0.0.1:9001`) or{' '}
                  <code>npm run scenario:4</code>.
                </div>
                <div className="grid-2">
                  <section className="card">
                    <h2>Create Exam & Add District Centre</h2>
                    <div className="form-grid">
                      <div className="field">
                        <label htmlFor="ex-code">Exam Code</label>
                        <input
                          id="ex-code"
                          value={newExamCode}
                          onChange={(e) => setNewExamCode(e.target.value)}
                          placeholder="STATE-2026-A"
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="ex-title">Exam Title</label>
                        <input
                          id="ex-title"
                          value={newExamTitle}
                          onChange={(e) => setNewExamTitle(e.target.value)}
                          placeholder="State Recruitment Exam"
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="ex-shifts">Shifts</label>
                        <input
                          id="ex-shifts"
                          type="number"
                          min="1"
                          max="6"
                          value={newExamShifts}
                          onChange={(e) => setNewExamShifts(e.target.value)}
                        />
                      </div>
                    </div>
                    <div className="row-actions">
                      <button type="button" className="btn btn-primary" onClick={() => void handleCreateExam()}>
                        Create Exam
                      </button>
                      <button type="button" className="btn" onClick={() => void loadExams()}>
                        Reload Exams
                      </button>
                    </div>

                    <h3>Add Centre to Selected Exam</h3>
                    <div className="form-grid">
                      <div className="field">
                        <label htmlFor="cen-code">Centre Code</label>
                        <input
                          id="cen-code"
                          value={centreCode}
                          onChange={(e) => setCentreCode(e.target.value)}
                          placeholder="PUN-01"
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="cen-name">Centre Name</label>
                        <input
                          id="cen-name"
                          value={centreName}
                          onChange={(e) => setCentreName(e.target.value)}
                          placeholder="Fergusson College"
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="cen-dist">District</label>
                        <input
                          id="cen-dist"
                          value={centreDistrict}
                          onChange={(e) => setCentreDistrict(e.target.value)}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="cen-cap">Total Capacity</label>
                        <input
                          id="cen-cap"
                          type="number"
                          min="1"
                          value={centreCapacity}
                          onChange={(e) => setCentreCapacity(e.target.value)}
                        />
                      </div>
                    </div>
                    <div className="row-actions">
                      <label className="muted">
                        <input
                          type="checkbox"
                          checked={centreAccessible}
                          onChange={(e) => setCentreAccessible(e.target.checked)}
                        />{' '}
                        Accessibility Supported
                      </label>
                      <button type="button" className="btn btn-secondary" onClick={() => void handleCreateCentre()}>
                        Add Centre
                      </button>
                    </div>
                  </section>

                  <section className="card">
                    <h2>Exams ({exams.length})</h2>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Code</th>
                            <th>Title</th>
                            <th>Shifts</th>
                            <th>Allocated / Cap</th>
                            <th>Inspect</th>
                          </tr>
                        </thead>
                        <tbody>
                          {exams.map((ex) => (
                            <tr key={ex.id}>
                              <td className="mono">{ex.code}</td>
                              <td>{ex.title}</td>
                              <td>{ex.shiftCount}</td>
                              <td>
                                {ex.totalAllocated} / {ex.totalCapacity}
                              </td>
                              <td>
                                <button
                                  type="button"
                                  className="btn"
                                  onClick={() => {
                                    setSelectedExamId(ex.id)
                                    setEvalExamId(ex.id)
                                  }}
                                >
                                  Select
                                </button>
                              </td>
                            </tr>
                          ))}
                          {exams.length === 0 && (
                            <tr>
                              <td colSpan={5} className="muted">
                                No exams in PostgreSQL `examination` schema yet. Create one or run the Live Probe.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  </section>
                </div>

                <section className="card">
                  <h2>Seat Allocations & Expected Admit Card Keys ({allocations.length})</h2>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Roll Number</th>
                          <th>Centre / District</th>
                          <th>Shift / Seat</th>
                          <th>Status</th>
                          <th>Deterministic MinIO Key</th>
                        </tr>
                      </thead>
                      <tbody>
                        {allocations.map((a) => (
                          <tr key={a.id}>
                            <td className="mono">{a.rollNumber}</td>
                            <td>
                              {a.centre.code} ({a.centre.district}){' '}
                              {a.centre.accessibilitySupported ? <span className="badge badge-ok">Accessible</span> : null}
                            </td>
                            <td>
                              Shift {a.shiftNumber}, Seat {a.seatNumber}
                            </td>
                            <td>
                              <span className={statusBadgeClass(a.status)}>{a.status}</span>
                            </td>
                            <td className="mono">{`admit-cards/${selectedExamId}/${a.applicationId}.pdf`}</td>
                          </tr>
                        ))}
                        {allocations.length === 0 && (
                          <tr>
                            <td colSpan={5} className="muted">
                              No seat allocations yet for the selected exam.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>
              </>
            )}

            {activeTab === 'evaluation' && (
              <>
                {evalErr && <div className="error-box">{evalErr}</div>}
                {evalMsg && <div className="notice">{evalMsg}</div>}
                <div className="grid-2">
                  <section className="card">
                    <h2>Evaluation Overview & Answer Keys</h2>
                    <div className="form-grid">
                      <div className="field">
                        <label htmlFor="eval-ex">Exam ID</label>
                        <input id="eval-ex" value={evalExamId} onChange={(e) => setEvalExamId(e.target.value)} />
                      </div>
                    </div>
                    <div className="row-actions">
                      <button type="button" className="btn btn-primary" onClick={() => void loadEvaluationOverview()}>
                        Load Status & Scores
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => void handlePublishDemoAnswerKey()}
                      >
                        Publish 2-Q Answer Key
                      </button>
                    </div>

                    {evalStatus && (
                      <div className="kv-grid">
                        <div className="kv-item">
                          <div className="k">Active Key</div>
                          <div className="v">v{evalStatus.activeAnswerKeyVersion ?? 'None'}</div>
                        </div>
                        <div className="kv-item">
                          <div className="k">Scored (Active Key)</div>
                          <div className="v">{evalStatus.scoredForActiveKey}</div>
                        </div>
                        <div className="kv-item">
                          <div className="k">Expected Sheets</div>
                          <div className="v">{evalStatus.expectedAnswerSheetCount ?? 'Not set'}</div>
                        </div>
                        <div className="kv-item">
                          <div className="k">Result Published</div>
                          <div className="v">{evalStatus.resultPublished ? 'YES' : 'NO'}</div>
                        </div>
                      </div>
                    )}
                  </section>

                  <section className="card">
                    <h2>Scanning Hub Upload & Sheet Revision Diff</h2>
                    <div className="form-grid">
                      <div className="field">
                        <label htmlFor="scan-alloc">Allocated Seat</label>
                        <select id="scan-alloc" value={scanAllocId} onChange={(e) => setScanAllocId(e.target.value)}>
                          <option value="">-- Select seat --</option>
                          {allocations.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.rollNumber} ({a.centre.code})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="field">
                        <label htmlFor="scan-out">Outcome</label>
                        <select
                          id="scan-out"
                          value={scanOutcome}
                          onChange={(e) => setScanOutcome(e.target.value as 'SUCCESS' | 'FAIL')}
                        >
                          <option value="SUCCESS">SUCCESS</option>
                          <option value="FAIL">FAIL (503)</option>
                        </select>
                      </div>
                      <div className="field">
                        <label htmlFor="q1-ans">Q1 Answer</label>
                        <input id="q1-ans" value={scanQ1} onChange={(e) => setScanQ1(e.target.value)} />
                      </div>
                      <div className="field">
                        <label htmlFor="q2-ans">Q2 Answer</label>
                        <input id="q2-ans" value={scanQ2} onChange={(e) => setScanQ2(e.target.value)} />
                      </div>
                    </div>
                    <div className="row-actions">
                      <button type="button" className="btn btn-primary" onClick={() => void handleSubmitScan()}>
                        Submit Scan to Hub
                      </button>
                    </div>

                    <h3>Inspect Score Version Diff</h3>
                    <div className="form-grid">
                      <div className="field">
                        <label htmlFor="diff-sheet">Answer Sheet ID</label>
                        <input
                          id="diff-sheet"
                          value={sheetLookupId}
                          onChange={(e) => setSheetLookupId(e.target.value)}
                        />
                      </div>
                    </div>
                    <div className="row-actions">
                      <button type="button" className="btn" onClick={() => void handleLookupSheetDiff()}>
                        Get Version Diff
                      </button>
                    </div>
                    {sheetDiff && <pre className="json-pre">{JSON.stringify(sheetDiff, null, 2)}</pre>}
                  </section>
                </div>

                <section className="card">
                  <h2>Scored Answer Sheets ({evalScores.length})</h2>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Roll Number</th>
                          <th>Key Version</th>
                          <th>Shift</th>
                          <th>C / I / U</th>
                          <th>Net Score</th>
                          <th>Normalised Score</th>
                        </tr>
                      </thead>
                      <tbody>
                        {evalScores.map((s) => (
                          <tr key={s.id}>
                            <td className="mono">{s.rollNumber}</td>
                            <td>v{s.answerKeyVersionNumber}</td>
                            <td>{s.shiftNumber}</td>
                            <td>
                              {s.correctCount} / {s.incorrectCount} / {s.unattemptedCount}
                            </td>
                            <td>{s.netScore}</td>
                            <td>{s.normalisedScore ?? 'Not computed'}</td>
                          </tr>
                        ))}
                        {evalScores.length === 0 && (
                          <tr>
                            <td colSpan={6} className="muted">
                              No scored sheets loaded.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>
              </>
            )}

            {activeTab === 'scenarios' && (
              <>
                <div className="grid-2">
                  <section className="card">
                    <h2>Live Happy-Path Stack Probe (Real APIs)</h2>
                    <p className="muted">
                      Executes real HTTP requests across Examination Service, Application Service, Payment Gateway, and
                      polls Payment + Allocation workers. Fails honestly if workers or outbox publishers are stopped.
                    </p>
                    <div className="row-actions">
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => void runLiveHappyPathProbe()}
                        disabled={probeRunning}
                      >
                        {probeRunning ? 'Running Live Probe...' : 'Run Live E2E Probe'}
                      </button>
                    </div>
                    {probeLogs.length > 0 && <pre className="json-pre">{probeLogs.join('\n')}</pre>}
                  </section>

                  <section className="card">
                    <h2>Service Health Diagnostics</h2>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Component</th>
                            <th>Endpoint</th>
                            <th>Status</th>
                            <th>Checked</th>
                          </tr>
                        </thead>
                        <tbody>
                          {healthList.map((s) => (
                            <tr key={s.key}>
                              <td>{s.name}</td>
                              <td className="mono">{s.baseUrl}</td>
                              <td>
                                <span
                                  className={s.ok && (s.dbOk === null || s.dbOk) ? 'badge badge-ok' : 'badge badge-err'}
                                >
                                  {s.ok ? (s.dbOk === false ? 'DB DOWN' : 'HEALTHY') : 'UNREACHABLE'}
                                </span>
                              </td>
                              <td>{s.checkedAt}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                </div>

                <section className="card">
                  <h2>Mandatory Assessment Fault-Injection Scenarios (CLI Runner)</h2>
                  <p className="muted">
                    Worker crash recovery, PostgreSQL `parikshahub_test` isolation resets, gateway timeout injection, and
                    corrupt scan DLQ tests execute via the CLI scenario runner rather than public HTTP endpoints.
                  </p>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Scenario</th>
                          <th>Focus</th>
                          <th>CLI Command</th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          <td>Scenario 1</td>
                          <td>Payment gateway timeout + duplicate &amp; 1h-late idempotent callbacks + reconciliation</td>
                          <td className="mono">npm run scenario:1</td>
                        </tr>
                        <tr>
                          <td>Scenario 2</td>
                          <td>Deterministic allocation (scaled-down local 24 applicants, district prefs, accessibility, replay)</td>
                          <td className="mono">npm run scenario:2</td>
                        </tr>
                        <tr>
                          <td>Scenario 4</td>
                          <td>Admit-card worker crash &amp; XAUTOCLAIM recovery (scaled-down 12 candidates, MinIO PDFs)</td>
                          <td className="mono">npm run scenario:4</td>
                        </tr>
                        <tr>
                          <td>Scenario 7</td>
                          <td>Interrupted scan upload cleanup, duplicate batch idempotency, corrupt scan routed to DLQ</td>
                          <td className="mono">npm run scenario:7</td>
                        </tr>
                        <tr>
                          <td>Scenario 10</td>
                          <td>Answer key v2 revision, dropped question (+1), multi-answer, 2dp shift normalisation &amp; diff</td>
                          <td className="mono">npm run scenario:10</td>
                        </tr>
                        <tr>
                          <td>All Scenarios + Invariants</td>
                          <td>Run all 5 scenarios + DLQ &amp; seeded randomized invariant suites</td>
                          <td className="mono">npm run scenarios &amp;&amp; npm run test:invariants</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </section>
              </>
            )}
          </>
      </main>
    </div>
  )
}

function App() {
  if (import.meta.env.VITE_APP_MODE === 'demo') {
    return <DemoView />
  }
  return <LocalWorkspaceConsole />
}

export default App

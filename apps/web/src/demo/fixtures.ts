import type {
  QuestionScoreBreakdown,
  SyntheticAnswerKeyQuestion,
  SyntheticCandidate,
  SyntheticDemoState,
  SyntheticExamCentre,
  SyntheticExamCentreShift,
} from './types'

export const DEMO_STORAGE_KEY = 'parikshahub_synthetic_demo_v3'

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]

export function sha256Hex(content: string): string {
  const bytes = Array.from(new TextEncoder().encode(content))
  const bitLen = bytes.length * 8
  bytes.push(0x80)
  while ((bytes.length % 64) !== 56) {
    bytes.push(0)
  }
  const highBits = Math.floor(bitLen / 0x100000000)
  const lowBits = bitLen >>> 0
  for (let i = 3; i >= 0; i -= 1) bytes.push((highBits >>> (i * 8)) & 0xff)
  for (let i = 3; i >= 0; i -= 1) bytes.push((lowBits >>> (i * 8)) & 0xff)

  const h = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]
  const w = new Array<number>(64).fill(0)

  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] =
        (bytes[offset + i * 4] << 24) |
        (bytes[offset + i * 4 + 1] << 16) |
        (bytes[offset + i * 4 + 2] << 8) |
        bytes[offset + i * 4 + 3]
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3)
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10)
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0
    }

    let [a, b, c, d, e, f, g, hh] = h
    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const ch = (e & f) ^ (~e & g)
      const temp1 = (hh + S1 + ch + SHA256_K[i] + w[i]) | 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) | 0
      hh = g
      g = f
      f = e
      e = (d + temp1) | 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) | 0
    }

    h[0] = (h[0] + a) | 0
    h[1] = (h[1] + b) | 0
    h[2] = (h[2] + c) | 0
    h[3] = (h[3] + d) | 0
    h[4] = (h[4] + e) | 0
    h[5] = (h[5] + f) | 0
    h[6] = (h[6] + g) | 0
    h[7] = (h[7] + hh) | 0
  }

  return h.map((val) => (val >>> 0).toString(16).padStart(8, '0')).join('')
}

export function buildSyntheticAdmitCardChecksum(params: {
  admitCardNumber: string
  rollNumber: string
  examId: string
  centreCode: string
  shiftNumber: number
  storageKey: string
}): string {
  const syntheticPdfPayload = [
    '%PDF-1.4',
    '% ParikshaHub Synthetic Admit Card Preview Payload (Deterministic Demo)',
    `% AdmitCard: ${params.admitCardNumber}`,
    `% RollNumber: ${params.rollNumber}`,
    `% Exam: ${params.examId}`,
    `% Centre: ${params.centreCode} Shift ${params.shiftNumber}`,
    `% StorageKey: ${params.storageKey}`,
    '%%EOF',
  ].join('\n')
  return sha256Hex(syntheticPdfPayload)
}

export function allocateEligibleCentre(
  candidate: SyntheticCandidate,
  examCentres: SyntheticExamCentre[],
  excludeCentreIds: string[] = [],
): { centre: SyntheticExamCentre; shift: SyntheticExamCentreShift } | null {
  const excluded = new Set(excludeCentreIds)
  const eligible = examCentres.filter((centre) => {
    if (excluded.has(centre.id)) return false
    if (centre.allocatedCount >= centre.capacity) return false
    if (candidate.requiresAccessibility && !centre.accessibilitySupported) return false
    return centre.shifts.some((s) => s.allocatedCount < s.capacity)
  })
  if (eligible.length === 0) return null

  let chosenCentre: SyntheticExamCentre | undefined
  for (const pref of candidate.districtPreferences) {
    chosenCentre = eligible.find((c) => c.district === pref)
    if (chosenCentre) break
  }
  if (!chosenCentre) {
    chosenCentre = eligible[0]
  }
  const freeShift = chosenCentre.shifts.find((s) => s.allocatedCount < s.capacity)
  if (!freeShift) return null

  return { centre: chosenCentre, shift: freeShift }
}

const IST_DATE_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
})

const IST_TIME_FORMATTER = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

export function formatExamDateIst(isoOrDate: string | undefined | null): string {
  if (!isoOrDate) return '—'
  const parsed = new Date(isoOrDate)
  if (Number.isNaN(parsed.getTime())) return isoOrDate
  const parts = IST_DATE_FORMATTER.formatToParts(parsed)
  const day = parts.find((p) => p.type === 'day')?.value ?? ''
  const month = parts.find((p) => p.type === 'month')?.value ?? ''
  const year = parts.find((p) => p.type === 'year')?.value ?? ''
  return `${day} ${month} ${year}`.trim()
}

export function formatDateTimeIst(isoOrDate: string | undefined | null): string {
  if (!isoOrDate) return '—'
  const parsed = new Date(isoOrDate)
  if (Number.isNaN(parsed.getTime())) return isoOrDate
  return `${formatExamDateIst(isoOrDate)}, ${IST_TIME_FORMATTER.format(parsed)} IST`
}

export const BASE_KEY_QUESTIONS: SyntheticAnswerKeyQuestion[] = [
  {
    shiftNumber: 1,
    questionNumber: 1,
    questionCode: 'Q1',
    v1Answer: 'A',
    v2Answer: 'A',
    v2AcceptedAnswers: ['A'],
    isDroppedInV2: false,
    marksCorrect: 1,
    marksIncorrect: 0.25,
  },
  {
    shiftNumber: 1,
    questionNumber: 2,
    questionCode: 'Q2',
    v1Answer: 'B',
    v2Answer: 'C',
    v2AcceptedAnswers: ['C'],
    isDroppedInV2: false,
    marksCorrect: 1,
    marksIncorrect: 0.25,
  },
  {
    shiftNumber: 1,
    questionNumber: 3,
    questionCode: 'Q3',
    v1Answer: 'C',
    v2Answer: 'A',
    v2AcceptedAnswers: ['A', 'C'],
    isDroppedInV2: false,
    marksCorrect: 1,
    marksIncorrect: 0.25,
  },
  {
    shiftNumber: 1,
    questionNumber: 4,
    questionCode: 'Q4',
    v1Answer: 'D',
    v2Answer: 'B',
    v2AcceptedAnswers: ['B'],
    isDroppedInV2: false,
    marksCorrect: 1,
    marksIncorrect: 0.25,
  },
  {
    shiftNumber: 1,
    questionNumber: 5,
    questionCode: 'Q5',
    v1Answer: 'A',
    v2Answer: 'A',
    v2AcceptedAnswers: ['A'],
    isDroppedInV2: true,
    marksCorrect: 1,
    marksIncorrect: 0.25,
  },
]

export function scoreBreakdown(
  answers: Array<string | null>,
  questions: SyntheticAnswerKeyQuestion[] = BASE_KEY_QUESTIONS,
): {
  breakdown: QuestionScoreBreakdown[]
  correctV1: number
  incorrectV1: number
  unattemptedV1: number
  netV1: number
  correctV2: number
  incorrectV2: number
  unattemptedV2: number
  netV2: number
} {
  let correctV1 = 0
  let incorrectV1 = 0
  let unattemptedV1 = 0
  let netV1 = 0
  let correctV2 = 0
  let incorrectV2 = 0
  let unattemptedV2 = 0
  let netV2 = 0

  const breakdown: QuestionScoreBreakdown[] = questions.map((q, idx) => {
    const raw = answers[idx] ?? null
    const ans = raw ? raw.trim().toUpperCase() : null

    let v1Outcome: 'CORRECT' | 'INCORRECT' | 'UNATTEMPTED' = 'UNATTEMPTED'
    let v1Marks = 0
    if (!ans) {
      unattemptedV1 += 1
    } else if (ans === q.v1Answer) {
      v1Outcome = 'CORRECT'
      v1Marks = q.marksCorrect
      correctV1 += 1
    } else {
      v1Outcome = 'INCORRECT'
      v1Marks = -q.marksIncorrect
      incorrectV1 += 1
    }
    netV1 += v1Marks

    let v2Outcome: 'CORRECT' | 'INCORRECT' | 'UNATTEMPTED' | 'DROPPED' = 'UNATTEMPTED'
    let v2Marks = 0
    if (q.isDroppedInV2) {
      v2Outcome = 'DROPPED'
      v2Marks = q.marksCorrect
      correctV2 += 1
    } else if (!ans) {
      unattemptedV2 += 1
    } else if (q.v2AcceptedAnswers.includes(ans)) {
      v2Outcome = 'CORRECT'
      v2Marks = q.marksCorrect
      correctV2 += 1
    } else {
      v2Outcome = 'INCORRECT'
      v2Marks = -q.marksIncorrect
      incorrectV2 += 1
    }
    netV2 += v2Marks

    let revisionReason: string | null = null
    if (q.isDroppedInV2) {
      revisionReason = 'DROPPED_QUESTION_AWARDED'
    } else if (v1Marks !== v2Marks || v1Outcome !== v2Outcome || q.v1Answer !== q.v2Answer) {
      revisionReason =
        q.v2AcceptedAnswers.length > 1 ? 'ANSWER_KEY_REVISED (MULTI_CORRECT)' : 'ANSWER_KEY_REVISED'
    }

    return {
      questionNumber: q.questionNumber,
      questionCode: q.questionCode,
      candidateAnswer: ans,
      v1Correct: q.v1Answer,
      v2Correct: q.v2Answer,
      v2Accepted: q.v2AcceptedAnswers,
      isDroppedInV2: q.isDroppedInV2,
      v1Outcome,
      v2Outcome,
      v1Marks,
      v2Marks,
      revisionReason,
    }
  })

  return {
    breakdown,
    correctV1,
    incorrectV1,
    unattemptedV1,
    netV1: Math.round(netV1 * 100) / 100,
    correctV2,
    incorrectV2,
    unattemptedV2,
    netV2: Math.round(netV2 * 100) / 100,
  }
}

export function createInitialDemoState(): SyntheticDemoState {
  const s1 = scoreBreakdown(['A', 'B', 'C', 'D', null])
  const s2 = scoreBreakdown(['A', 'C', 'A', 'B', 'B'])
  const s3 = scoreBreakdown(['B', 'B', 'C', 'D', 'A'])

  return {
    activeCandidateId: 'cand-synth-01',
    exams: [
      {
        id: 'exam-synth-2026-a',
        code: 'MPSC-SYNTH-2026',
        title: 'State Combined Civil Services Examination (Synthetic)',
        department: 'State Recruitment Commission (Demo)',
        scheduledDate: '2026-12-28T09:00:00.000Z',
        applicationDeadline: '2026-12-18T18:00:00.000Z',
        eligibility: 'Recognized Bachelor Degree; Age 21-38 (synthetic criteria)',
        feeInPaise: 50000,
        shiftCount: 2,
        status: 'RESULTS_PUBLISHED',
      },
      {
        id: 'exam-synth-2026-b',
        code: 'TECH-ASST-2026',
        title: 'Assistant Systems Engineer Recruitment Test (Synthetic)',
        department: 'Directorate of Digital Services (Demo)',
        scheduledDate: '2027-01-14T10:00:00.000Z',
        applicationDeadline: '2027-01-02T23:59:00.000Z',
        eligibility: 'B.E./B.Tech or MCA; Age 21-35 (synthetic criteria)',
        feeInPaise: 75000,
        shiftCount: 2,
        status: 'OPEN',
      },
      {
        id: 'exam-synth-2026-c',
        code: 'AUDIT-OFF-2026',
        title: 'Junior Accounts & Audit Officer Examination (Synthetic)',
        department: 'Finance & Treasury Directorate (Demo)',
        scheduledDate: '2027-02-05T09:30:00.000Z',
        applicationDeadline: '2027-01-20T18:00:00.000Z',
        eligibility: 'B.Com / CA Inter / ICWA; Age 21-38 (synthetic criteria)',
        feeInPaise: 50000,
        shiftCount: 1,
        status: 'SCHEDULED',
      },
    ],
    centres: [
      {
        id: 'cen-pun-a',
        examId: 'exam-synth-2026-a',
        code: 'PUN-A1',
        name: 'Fergusson College Academic Block (Accessible)',
        city: 'Pune',
        district: 'PUNE',
        accessibilitySupported: true,
        capacity: 40,
        allocatedCount: 24,
        shifts: [
          { shiftNumber: 1, label: 'Morning (09:00-11:00)', capacity: 20, allocatedCount: 14 },
          { shiftNumber: 2, label: 'Afternoon (14:00-16:00)', capacity: 20, allocatedCount: 10 },
        ],
      },
      {
        id: 'cen-pun-b',
        examId: 'exam-synth-2026-a',
        code: 'PUN-B2',
        name: 'SPPU Main Examination Hall',
        city: 'Pune',
        district: 'PUNE',
        accessibilitySupported: false,
        capacity: 60,
        allocatedCount: 46,
        shifts: [
          { shiftNumber: 1, label: 'Morning (09:00-11:00)', capacity: 30, allocatedCount: 25 },
          { shiftNumber: 2, label: 'Afternoon (14:00-16:00)', capacity: 30, allocatedCount: 21 },
        ],
      },
      {
        id: 'cen-mum-a',
        examId: 'exam-synth-2026-a',
        code: 'MUM-A1',
        name: 'Elphinstone Examination Complex (Accessible)',
        city: 'Mumbai',
        district: 'MUMBAI',
        accessibilitySupported: true,
        capacity: 40,
        allocatedCount: 28,
        shifts: [
          { shiftNumber: 1, label: 'Morning (09:00-11:00)', capacity: 20, allocatedCount: 15 },
          { shiftNumber: 2, label: 'Afternoon (14:00-16:00)', capacity: 20, allocatedCount: 13 },
        ],
      },
      {
        id: 'cen-nag-a',
        examId: 'exam-synth-2026-a',
        code: 'NAG-A1',
        name: 'VNIT Examination Wing (Accessible)',
        city: 'Nagpur',
        district: 'NAGPUR',
        accessibilitySupported: true,
        capacity: 40,
        allocatedCount: 18,
        shifts: [
          { shiftNumber: 1, label: 'Morning (09:00-11:00)', capacity: 20, allocatedCount: 10 },
          { shiftNumber: 2, label: 'Afternoon (14:00-16:00)', capacity: 20, allocatedCount: 8 },
        ],
      },
      {
        id: 'cen-nas-std',
        examId: 'exam-synth-2026-a',
        code: 'NAS-STD1',
        name: 'Nashik City High School (Non-Accessible)',
        city: 'Nashik',
        district: 'NASHIK',
        accessibilitySupported: false,
        capacity: 40,
        allocatedCount: 5,
        shifts: [
          { shiftNumber: 1, label: 'Morning (09:00-11:00)', capacity: 20, allocatedCount: 3 },
          { shiftNumber: 2, label: 'Afternoon (14:00-16:00)', capacity: 20, allocatedCount: 2 },
        ],
      },
      {
        id: 'cen-pun-tech',
        examId: 'exam-synth-2026-b',
        code: 'PUN-T1',
        name: 'COEP Digital Assessment Hub (Accessible)',
        city: 'Pune',
        district: 'PUNE',
        accessibilitySupported: true,
        capacity: 50,
        allocatedCount: 12,
        shifts: [
          { shiftNumber: 1, label: 'Morning (10:00-12:00)', capacity: 25, allocatedCount: 8 },
          { shiftNumber: 2, label: 'Afternoon (15:00-17:00)', capacity: 25, allocatedCount: 4 },
        ],
      },
      {
        id: 'cen-mum-tech',
        examId: 'exam-synth-2026-b',
        code: 'MUM-T1',
        name: 'VJTI Computer Centre',
        city: 'Mumbai',
        district: 'MUMBAI',
        accessibilitySupported: false,
        capacity: 50,
        allocatedCount: 10,
        shifts: [
          { shiftNumber: 1, label: 'Morning (10:00-12:00)', capacity: 25, allocatedCount: 6 },
          { shiftNumber: 2, label: 'Afternoon (15:00-17:00)', capacity: 25, allocatedCount: 4 },
        ],
      },
      {
        id: 'cen-audit-1',
        examId: 'exam-synth-2026-c',
        code: 'PUN-AUD1',
        name: 'BMCC Examination Block (Accessible)',
        city: 'Pune',
        district: 'PUNE',
        accessibilitySupported: true,
        capacity: 40,
        allocatedCount: 0,
        shifts: [{ shiftNumber: 1, label: 'Morning (09:30-11:30)', capacity: 40, allocatedCount: 0 }],
      },
    ],
    candidates: [
      {
        id: 'cand-synth-01',
        registrationNo: 'PH-REG-2026-0001',
        fullName: 'Synthetic Applicant #01',
        email: 'applicant-01@example.invalid',
        phone: '9000000001',
        category: 'GENERAL',
        requiresAccessibility: true,
        districtPreferences: ['PUNE', 'MUMBAI', 'NAGPUR'],
        createdAt: '2026-12-01T09:15:00.000Z',
      },
      {
        id: 'cand-synth-02',
        registrationNo: 'PH-REG-2026-0002',
        fullName: 'Synthetic Applicant #02',
        email: 'applicant-02@example.invalid',
        phone: '9000000002',
        category: 'OBC',
        requiresAccessibility: false,
        districtPreferences: ['PUNE', 'MUMBAI', 'NAGPUR'],
        createdAt: '2026-12-01T09:18:00.000Z',
      },
      {
        id: 'cand-synth-03',
        registrationNo: 'PH-REG-2026-0003',
        fullName: 'Synthetic Applicant #03',
        email: 'applicant-03@example.invalid',
        phone: '9000000003',
        category: 'EWS',
        requiresAccessibility: true,
        districtPreferences: ['NASHIK', 'MUMBAI', 'PUNE'],
        createdAt: '2026-12-01T09:22:00.000Z',
      },
      {
        id: 'cand-synth-04',
        registrationNo: 'PH-REG-2026-0004',
        fullName: 'Synthetic Applicant #04',
        email: 'applicant-04@example.invalid',
        phone: '9000000004',
        category: 'SC',
        requiresAccessibility: false,
        districtPreferences: ['NAGPUR', 'PUNE', 'MUMBAI'],
        createdAt: '2026-12-02T10:05:00.000Z',
      },
    ],
    applications: [
      {
        id: 'app-synth-01',
        candidateId: 'cand-synth-01',
        examId: 'exam-synth-2026-a',
        category: 'GENERAL',
        status: 'EVALUATED',
        submittedAt: '2026-12-01T09:20:00.000Z',
        traceId: 'trace-synth-app-01',
      },
      {
        id: 'app-synth-02',
        candidateId: 'cand-synth-02',
        examId: 'exam-synth-2026-a',
        category: 'OBC',
        status: 'EVALUATED',
        submittedAt: '2026-12-01T09:24:00.000Z',
        traceId: 'trace-synth-app-02',
      },
      {
        id: 'app-synth-03',
        candidateId: 'cand-synth-03',
        examId: 'exam-synth-2026-a',
        category: 'EWS',
        status: 'EVALUATED',
        submittedAt: '2026-12-01T09:28:00.000Z',
        traceId: 'trace-synth-app-03',
      },
      {
        id: 'app-synth-04',
        candidateId: 'cand-synth-01',
        examId: 'exam-synth-2026-b',
        category: 'GENERAL',
        status: 'ADMIT_CARD_ISSUED',
        submittedAt: '2026-12-03T11:10:00.000Z',
        traceId: 'trace-synth-app-04',
      },
      {
        id: 'app-synth-05',
        candidateId: 'cand-synth-04',
        examId: 'exam-synth-2026-b',
        category: 'SC',
        status: 'SUBMITTED',
        submittedAt: '2026-12-04T14:30:00.000Z',
        traceId: 'trace-synth-app-05',
      },
    ],
    payments: [
      {
        id: 'pay-synth-01',
        applicationId: 'app-synth-01',
        candidateId: 'cand-synth-01',
        examId: 'exam-synth-2026-a',
        amountInPaise: 50000,
        status: 'COMPLETED',
        idempotencyKey: 'idem-synth-01',
        gatewayTransactionRef: 'SYNTH-PGW-8B4E7347',
        failureReason: null,
        callbacksReceived: 2,
        outboxCompletedEvents: 1,
        updatedAt: '2026-12-01T09:21:00.000Z',
        traceId: 'trace-synth-app-01',
      },
      {
        id: 'pay-synth-02',
        applicationId: 'app-synth-02',
        candidateId: 'cand-synth-02',
        examId: 'exam-synth-2026-a',
        amountInPaise: 50000,
        status: 'COMPLETED',
        idempotencyKey: 'idem-synth-02',
        gatewayTransactionRef: 'SYNTH-PGW-19F3C802',
        failureReason: null,
        callbacksReceived: 1,
        outboxCompletedEvents: 1,
        updatedAt: '2026-12-01T09:25:00.000Z',
        traceId: 'trace-synth-app-02',
      },
      {
        id: 'pay-synth-03',
        applicationId: 'app-synth-03',
        candidateId: 'cand-synth-03',
        examId: 'exam-synth-2026-a',
        amountInPaise: 50000,
        status: 'COMPLETED',
        idempotencyKey: 'idem-synth-03',
        gatewayTransactionRef: 'SYNTH-PGW-55A2D119',
        failureReason: null,
        callbacksReceived: 1,
        outboxCompletedEvents: 1,
        updatedAt: '2026-12-01T09:29:00.000Z',
        traceId: 'trace-synth-app-03',
      },
      {
        id: 'pay-synth-04',
        applicationId: 'app-synth-04',
        candidateId: 'cand-synth-01',
        examId: 'exam-synth-2026-b',
        amountInPaise: 75000,
        status: 'COMPLETED',
        idempotencyKey: 'idem-synth-04',
        gatewayTransactionRef: 'SYNTH-PGW-77D90112',
        failureReason: null,
        callbacksReceived: 1,
        outboxCompletedEvents: 1,
        updatedAt: '2026-12-03T11:11:00.000Z',
        traceId: 'trace-synth-app-04',
      },
      {
        id: 'pay-synth-05',
        applicationId: 'app-synth-05',
        candidateId: 'cand-synth-04',
        examId: 'exam-synth-2026-b',
        amountInPaise: 75000,
        status: 'PENDING',
        idempotencyKey: 'idem-synth-05',
        gatewayTransactionRef: null,
        failureReason: 'Simulated gateway 504 timeout awaiting reconciliation',
        callbacksReceived: 0,
        outboxCompletedEvents: 0,
        updatedAt: '2026-12-04T14:31:00.000Z',
        traceId: 'trace-synth-app-05',
      },
    ],
    allocations: [
      {
        id: 'alloc-synth-01',
        examId: 'exam-synth-2026-a',
        centreId: 'cen-pun-a',
        applicationId: 'app-synth-01',
        candidateId: 'cand-synth-01',
        rollNumber: 'MPSC-PUN-A1-0001',
        shiftNumber: 1,
        seatNumber: 1,
        status: 'ALLOCATED',
        allocatedAt: '2026-12-01T09:21:15.000Z',
      },
      {
        id: 'alloc-synth-02',
        examId: 'exam-synth-2026-a',
        centreId: 'cen-pun-b',
        applicationId: 'app-synth-02',
        candidateId: 'cand-synth-02',
        rollNumber: 'MPSC-PUN-B2-0002',
        shiftNumber: 1,
        seatNumber: 2,
        status: 'ALLOCATED',
        allocatedAt: '2026-12-01T09:25:15.000Z',
      },
      {
        id: 'alloc-synth-03',
        examId: 'exam-synth-2026-a',
        centreId: 'cen-mum-a',
        applicationId: 'app-synth-03',
        candidateId: 'cand-synth-03',
        rollNumber: 'MPSC-MUM-A1-0003',
        shiftNumber: 2,
        seatNumber: 3,
        status: 'ALLOCATED',
        allocatedAt: '2026-12-01T09:29:15.000Z',
      },
      {
        id: 'alloc-synth-04',
        examId: 'exam-synth-2026-b',
        centreId: 'cen-pun-tech',
        applicationId: 'app-synth-04',
        candidateId: 'cand-synth-01',
        rollNumber: 'TECH-PUN-T1-0001',
        shiftNumber: 1,
        seatNumber: 1,
        status: 'ALLOCATED',
        allocatedAt: '2026-12-03T11:12:00.000Z',
      },
    ],
    admitCards: [
      {
        id: 'ac-synth-01',
        admitCardNumber: 'AC-2026-MPSC-0001',
        allocationId: 'alloc-synth-01',
        examId: 'exam-synth-2026-a',
        applicationId: 'app-synth-01',
        candidateId: 'cand-synth-01',
        rollNumber: 'MPSC-PUN-A1-0001',
        storageKey: 'admit-cards/exam-synth-2026-a/app-synth-01.pdf',
        checksumSha256: buildSyntheticAdmitCardChecksum({
          admitCardNumber: 'AC-2026-MPSC-0001',
          rollNumber: 'MPSC-PUN-A1-0001',
          examId: 'exam-synth-2026-a',
          centreCode: 'PUN-A1',
          shiftNumber: 1,
          storageKey: 'admit-cards/exam-synth-2026-a/app-synth-01.pdf',
        }),
        qrVerificationPayload: 'SYNTHETIC-QR|AC-2026-MPSC-0001|MPSC-PUN-A1-0001|PUN-A1|S1',
        workerState: 'GENERATED_BY_WORKER_1',
        generatedAt: '2026-12-01T09:22:00.000Z',
      },
      {
        id: 'ac-synth-02',
        admitCardNumber: 'AC-2026-MPSC-0002',
        allocationId: 'alloc-synth-02',
        examId: 'exam-synth-2026-a',
        applicationId: 'app-synth-02',
        candidateId: 'cand-synth-02',
        rollNumber: 'MPSC-PUN-B2-0002',
        storageKey: 'admit-cards/exam-synth-2026-a/app-synth-02.pdf',
        checksumSha256: buildSyntheticAdmitCardChecksum({
          admitCardNumber: 'AC-2026-MPSC-0002',
          rollNumber: 'MPSC-PUN-B2-0002',
          examId: 'exam-synth-2026-a',
          centreCode: 'PUN-B2',
          shiftNumber: 1,
          storageKey: 'admit-cards/exam-synth-2026-a/app-synth-02.pdf',
        }),
        qrVerificationPayload: 'SYNTHETIC-QR|AC-2026-MPSC-0002|MPSC-PUN-B2-0002|PUN-B2|S1',
        workerState: 'RECOVERED_BY_WORKER_2_XAUTOCLAIM',
        generatedAt: '2026-12-01T09:26:00.000Z',
      },
      {
        id: 'ac-synth-03',
        admitCardNumber: 'AC-2026-MPSC-0003',
        allocationId: 'alloc-synth-03',
        examId: 'exam-synth-2026-a',
        applicationId: 'app-synth-03',
        candidateId: 'cand-synth-03',
        rollNumber: 'MPSC-MUM-A1-0003',
        storageKey: 'admit-cards/exam-synth-2026-a/app-synth-03.pdf',
        checksumSha256: buildSyntheticAdmitCardChecksum({
          admitCardNumber: 'AC-2026-MPSC-0003',
          rollNumber: 'MPSC-MUM-A1-0003',
          examId: 'exam-synth-2026-a',
          centreCode: 'MUM-A1',
          shiftNumber: 2,
          storageKey: 'admit-cards/exam-synth-2026-a/app-synth-03.pdf',
        }),
        qrVerificationPayload: 'SYNTHETIC-QR|AC-2026-MPSC-0003|MPSC-MUM-A1-0003|MUM-A1|S2',
        workerState: 'RECOVERED_BY_WORKER_2_XAUTOCLAIM',
        generatedAt: '2026-12-01T09:30:00.000Z',
      },
      {
        id: 'ac-synth-04',
        admitCardNumber: 'AC-2026-TECH-0001',
        allocationId: 'alloc-synth-04',
        examId: 'exam-synth-2026-b',
        applicationId: 'app-synth-04',
        candidateId: 'cand-synth-01',
        rollNumber: 'TECH-PUN-T1-0001',
        storageKey: 'admit-cards/exam-synth-2026-b/app-synth-04.pdf',
        checksumSha256: buildSyntheticAdmitCardChecksum({
          admitCardNumber: 'AC-2026-TECH-0001',
          rollNumber: 'TECH-PUN-T1-0001',
          examId: 'exam-synth-2026-b',
          centreCode: 'PUN-T1',
          shiftNumber: 1,
          storageKey: 'admit-cards/exam-synth-2026-b/app-synth-04.pdf',
        }),
        qrVerificationPayload: 'SYNTHETIC-QR|AC-2026-TECH-0001|TECH-PUN-T1-0001|PUN-T1|S1',
        workerState: 'GENERATED_BY_WORKER_1',
        generatedAt: '2026-12-03T11:13:00.000Z',
      },
    ],
    answerKeyQuestions: BASE_KEY_QUESTIONS,
    publishedKeyVersionByExam: {
      'exam-synth-2026-a': 2,
      'exam-synth-2026-b': 1,
    },
    resultsPublishedByExam: {
      'exam-synth-2026-a': true,
      'exam-synth-2026-b': false,
    },
    evaluations: [
      {
        id: 'eval-synth-01',
        answerSheetId: 'sheet-synth-01',
        examId: 'exam-synth-2026-a',
        applicationId: 'app-synth-01',
        candidateId: 'cand-synth-01',
        rollNumber: 'MPSC-PUN-A1-0001',
        shiftNumber: 1,
        scanStatus: 'SCORED',
        activeKeyVersion: 2,
        correctCountV1: s1.correctV1,
        incorrectCountV1: s1.incorrectV1,
        unattemptedCountV1: s1.unattemptedV1,
        rawScoreV1: s1.netV1,
        netScoreV1: s1.netV1,
        normalisedV1: 2.5,
        correctCountV2: s1.correctV2,
        incorrectCountV2: s1.incorrectV2,
        unattemptedCountV2: s1.unattemptedV2,
        rawScoreV2: s1.netV2,
        netScoreV2: s1.netV2,
        normalisedV2: 3.12,
        questionBreakdown: s1.breakdown,
        scoredAt: '2026-12-05T10:15:00.000Z',
      },
      {
        id: 'eval-synth-02',
        answerSheetId: 'sheet-synth-02',
        examId: 'exam-synth-2026-a',
        applicationId: 'app-synth-02',
        candidateId: 'cand-synth-02',
        rollNumber: 'MPSC-PUN-B2-0002',
        shiftNumber: 1,
        scanStatus: 'SCORED',
        activeKeyVersion: 2,
        correctCountV1: s2.correctV1,
        incorrectCountV1: s2.incorrectV1,
        unattemptedCountV1: s2.unattemptedV1,
        rawScoreV1: s2.netV1,
        netScoreV1: s2.netV1,
        normalisedV1: 1.65,
        correctCountV2: s2.correctV2,
        incorrectCountV2: s2.incorrectV2,
        unattemptedCountV2: s2.unattemptedV2,
        rawScoreV2: s2.netV2,
        netScoreV2: s2.netV2,
        normalisedV2: 4.45,
        questionBreakdown: s2.breakdown,
        scoredAt: '2026-12-05T10:16:00.000Z',
      },
      {
        id: 'eval-synth-03',
        answerSheetId: 'sheet-synth-03',
        examId: 'exam-synth-2026-a',
        applicationId: 'app-synth-03',
        candidateId: 'cand-synth-03',
        rollNumber: 'MPSC-MUM-A1-0003',
        shiftNumber: 2,
        scanStatus: 'SCORED',
        activeKeyVersion: 2,
        correctCountV1: s3.correctV1,
        incorrectCountV1: s3.incorrectV1,
        unattemptedCountV1: s3.unattemptedV1,
        rawScoreV1: s3.netV1,
        netScoreV1: s3.netV1,
        normalisedV1: 3.85,
        correctCountV2: s3.correctV2,
        incorrectCountV2: s3.incorrectV2,
        unattemptedCountV2: s3.unattemptedV2,
        rawScoreV2: s3.netV2,
        netScoreV2: s3.netV2,
        normalisedV2: 2.38,
        questionBreakdown: s3.breakdown,
        scoredAt: '2026-12-05T10:18:00.000Z',
      },
    ],
    notifications: [
      {
        id: 'notif-synth-01',
        candidateId: 'ALL',
        title: 'Revised Answer Key v2 Published (MPSC-SYNTH-2026)',
        message:
          'Final answer key v2 revised Q2-Q4, accepted [A, C] for Q3, dropped Q5 (+1.00 awarded unconditionally), and recomputed 2dp shift normalisation.',
        category: 'EVALUATION',
        read: false,
        createdAt: '2026-12-05T11:00:00.000Z',
      },
      {
        id: 'notif-synth-02',
        candidateId: 'cand-synth-01',
        title: 'E-Admit Card Generated (TECH-ASST-2026)',
        message:
          'Seat allocated at PUN-T1 (COEP Digital Assessment Hub, Accessible, Shift 1, Seat 1). Synthetic QR preview available.',
        category: 'ADMIT_CARD',
        read: false,
        createdAt: '2026-12-03T11:13:00.000Z',
      },
      {
        id: 'notif-synth-03',
        candidateId: 'cand-synth-04',
        title: 'Payment Reconciliation Pending (TECH-ASST-2026)',
        message:
          'Gateway 504 timeout left payment PENDING; use Reconcile or Retry Settlement in Candidate Portal.',
        category: 'PAYMENT',
        read: false,
        createdAt: '2026-12-04T14:32:00.000Z',
      },
    ],
    dlqEvents: [
      {
        id: 'dlq-synth-01',
        stream: 'parikshahub:events:evaluations:dlq',
        reason: 'PermanentScoringError: Corrupt scan object header (simulated DLQ isolation)',
        rollNumber: 'MPSC-CORRUPT-9999',
        capturedAt: '2026-12-05T10:19:00.000Z',
      },
    ],
  }
}

export function loadDemoState(): SyntheticDemoState {
  try {
    const raw = window.localStorage.getItem(DEMO_STORAGE_KEY)
    if (!raw) return createInitialDemoState()
    const parsed = JSON.parse(raw) as SyntheticDemoState
    if (!parsed || !Array.isArray(parsed.exams) || !Array.isArray(parsed.candidates)) {
      return createInitialDemoState()
    }
    return parsed
  } catch {
    return createInitialDemoState()
  }
}

export function saveDemoState(state: SyntheticDemoState): void {
  try {
    window.localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Ignore storage quota errors cleanly
  }
}

export function clearDemoStateStorage(): SyntheticDemoState {
  try {
    window.localStorage.removeItem(DEMO_STORAGE_KEY)
  } catch {
    // Ignore storage errors cleanly
  }
  return createInitialDemoState()
}

export const DEPLOYMENT_BOUNDARY_ROWS = [
  {
    component: 'apps/web (React + Vite Static Site)',
    renderHosted: 'YES (₹0 Render Static Site)',
    localDocker: 'Port 5173 (local Docker)',
    notes: 'Runs in VITE_APP_MODE=demo with synthetic fixtures only and zero backend requests.',
  },
  {
    component: 'Application / Examination / Evaluation Services',
    renderHosted: 'NO (Not Deployed)',
    localDocker: 'Ports 4000, 4002, 4003',
    notes: 'Omitted from free tier: unauthenticated APIs + 30-day DB expiry.',
  },
  {
    component: 'Payment Gateway & Scanning Hub Simulators',
    renderHosted: 'NO (Not Deployed)',
    localDocker: 'Ports 4101, 4102',
    notes: 'Local fault-injection simulators for timeouts, duplicate batches, and DLQ tests.',
  },
  {
    component: '4 Redis Streams Workers + 5 Outbox/Result Daemons',
    renderHosted: 'NO (Not Deployed)',
    localDocker: 'Docker Compose',
    notes: 'Render free tier does not provide persistent background workers.',
  },
  {
    component: 'PostgreSQL 16 + Redis 7 + MinIO S3',
    renderHosted: 'NO (Not Deployed)',
    localDocker: 'Ports 5433, 6379, 9000–9001',
    notes: 'Never exposed publicly; local volumes store real DBs, Streams, and PDF objects.',
  },
] as const

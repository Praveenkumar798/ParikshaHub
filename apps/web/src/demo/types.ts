export type CategoryCode = 'GENERAL' | 'OBC' | 'SC' | 'ST' | 'EWS'
export type DistrictCode = 'PUNE' | 'MUMBAI' | 'NAGPUR' | 'NASHIK'

export interface SyntheticCandidate {
  id: string
  registrationNo: string
  fullName: string
  email: string
  phone: string
  category: CategoryCode
  requiresAccessibility: boolean
  districtPreferences: [DistrictCode, DistrictCode, DistrictCode]
  createdAt: string
}

export interface SyntheticExamCentreShift {
  shiftNumber: number
  label: string
  capacity: number
  allocatedCount: number
}

export interface SyntheticExamCentre {
  id: string
  examId: string
  code: string
  name: string
  city: string
  district: DistrictCode
  accessibilitySupported: boolean
  capacity: number
  allocatedCount: number
  shifts: SyntheticExamCentreShift[]
}

export interface SyntheticExam {
  id: string
  code: string
  title: string
  department: string
  scheduledDate: string
  applicationDeadline: string
  eligibility: string
  feeInPaise: number
  shiftCount: number
  status: 'OPEN' | 'SCHEDULED' | 'RESULTS_PUBLISHED'
}

export interface SyntheticApplication {
  id: string
  candidateId: string
  examId: string
  category: CategoryCode
  status: 'SUBMITTED' | 'FEE_PAID' | 'ALLOCATED' | 'ADMIT_CARD_ISSUED' | 'EVALUATED'
  submittedAt: string
  traceId: string
}

export interface SyntheticPayment {
  id: string
  applicationId: string
  candidateId: string
  examId: string
  amountInPaise: number
  status: 'PENDING' | 'COMPLETED' | 'FAILED'
  idempotencyKey: string
  gatewayTransactionRef: string | null
  failureReason: string | null
  callbacksReceived: number
  outboxCompletedEvents: number
  updatedAt: string
  traceId: string
}

export interface SyntheticAllocation {
  id: string
  examId: string
  centreId: string
  applicationId: string
  candidateId: string
  rollNumber: string
  shiftNumber: number
  seatNumber: number
  status: 'ALLOCATED'
  allocatedAt: string
}

export interface SyntheticAdmitCard {
  id: string
  admitCardNumber: string
  allocationId: string
  examId: string
  applicationId: string
  candidateId: string
  rollNumber: string
  storageKey: string
  checksumSha256: string
  qrVerificationPayload: string
  workerState: 'GENERATED_BY_WORKER_1' | 'RECOVERED_BY_WORKER_2_XAUTOCLAIM'
  generatedAt: string
}

export interface QuestionScoreBreakdown {
  questionNumber: number
  questionCode: string
  candidateAnswer: string | null
  v1Correct: string
  v2Correct: string
  v2Accepted: string[]
  isDroppedInV2: boolean
  v1Outcome: 'CORRECT' | 'INCORRECT' | 'UNATTEMPTED'
  v2Outcome: 'CORRECT' | 'INCORRECT' | 'UNATTEMPTED' | 'DROPPED'
  v1Marks: number
  v2Marks: number
  revisionReason: string | null
}

export interface SyntheticEvaluationRecord {
  id: string
  answerSheetId: string
  examId: string
  applicationId: string
  candidateId: string
  rollNumber: string
  shiftNumber: number
  scanStatus: 'UPLOADED' | 'SCORED' | 'DLQ_CORRUPT'
  activeKeyVersion: 1 | 2
  correctCountV1: number
  incorrectCountV1: number
  unattemptedCountV1: number
  rawScoreV1: number
  netScoreV1: number
  normalisedV1: number
  correctCountV2: number
  incorrectCountV2: number
  unattemptedCountV2: number
  rawScoreV2: number
  netScoreV2: number
  normalisedV2: number
  questionBreakdown: QuestionScoreBreakdown[]
  scoredAt: string
}

export interface SyntheticAnswerKeyQuestion {
  shiftNumber: number
  questionNumber: number
  questionCode: string
  v1Answer: string
  v2Answer: string
  v2AcceptedAnswers: string[]
  isDroppedInV2: boolean
  marksCorrect: number
  marksIncorrect: number
}

export interface SyntheticNotification {
  id: string
  candidateId: string | 'ALL'
  title: string
  message: string
  category: 'PAYMENT' | 'ALLOCATION' | 'ADMIT_CARD' | 'EVALUATION' | 'SYSTEM'
  read: boolean
  createdAt: string
}

export interface SyntheticDemoState {
  activeCandidateId: string | null
  exams: SyntheticExam[]
  centres: SyntheticExamCentre[]
  candidates: SyntheticCandidate[]
  applications: SyntheticApplication[]
  payments: SyntheticPayment[]
  allocations: SyntheticAllocation[]
  admitCards: SyntheticAdmitCard[]
  answerKeyQuestions: SyntheticAnswerKeyQuestion[]
  publishedKeyVersionByExam: Record<string, 1 | 2>
  resultsPublishedByExam: Record<string, boolean>
  evaluations: SyntheticEvaluationRecord[]
  notifications: SyntheticNotification[]
  dlqEvents: Array<{
    id: string
    stream: string
    reason: string
    rollNumber: string
    capturedAt: string
  }>
}

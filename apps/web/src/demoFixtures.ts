export interface SyntheticPaymentState {
  syntheticApplicationId: string
  syntheticPaymentId: string
  applicantLabel: string
  syntheticEmail: string
  examCode: string
  status: 'PENDING' | 'COMPLETED'
  gatewayLedgerStatus: 'UNSETTLED' | 'COMPLETED'
  transactionRef: string | null
  callbacksProcessed: number
  outboxCompletedEvents: number
  traceId: string
  eventLog: string[]
}

export interface SyntheticAllocationRow {
  rollNumber: string
  applicantLabel: string
  districtPreference: string
  requiresAccessibility: boolean
  centreCode: string
  centreDistrict: string
  centreAccessible: boolean
  shiftNumber: number
  seatNumber: number
  simulatedAdmitCardKey: string
  recoveryState: 'INITIAL_WORKER' | 'RECOVERED_VIA_XAUTOCLAIM'
}

export interface SyntheticScoreRow {
  rollNumber: string
  shiftNumber: number
  keyVersion: number
  rawV1: number
  rawV2: number
  normV1: number
  normV2: number
  diffSummary: string
}

export interface ArchitectureComponentRow {
  component: string
  renderHosted: string
  localDockerOnly: string
  notes: string
}

export function createInitialSyntheticPayment(): SyntheticPaymentState {
  return {
    syntheticApplicationId: 'synth-app-0001',
    syntheticPaymentId: 'synth-pay-0001',
    applicantLabel: 'Synthetic Applicant #01',
    syntheticEmail: 'applicant-01@example.invalid',
    examCode: 'SYNTH-STATE-2026',
    status: 'PENDING',
    gatewayLedgerStatus: 'UNSETTLED',
    transactionRef: null,
    callbacksProcessed: 0,
    outboxCompletedEvents: 0,
    traceId: 'trace-synth-s1-0001',
    eventLog: [
      '[SYNTHETIC] Payment synth-pay-0001 initialized in PENDING (in-memory only, no database write).',
    ],
  }
}

export const SYNTHETIC_ALLOCATIONS: SyntheticAllocationRow[] = [
  {
    rollNumber: 'SYNTH-PUN-A-0001',
    applicantLabel: 'Synthetic Applicant #01',
    districtPreference: 'PUNE -> MUMBAI -> NAGPUR',
    requiresAccessibility: true,
    centreCode: 'SYN-PUN-A',
    centreDistrict: 'PUNE',
    centreAccessible: true,
    shiftNumber: 1,
    seatNumber: 1,
    simulatedAdmitCardKey: 'admit-cards/synth-exam/synth-app-0001.pdf (simulated key only)',
    recoveryState: 'INITIAL_WORKER',
  },
  {
    rollNumber: 'SYNTH-PUN-B-0001',
    applicantLabel: 'Synthetic Applicant #02',
    districtPreference: 'PUNE -> MUMBAI -> NAGPUR',
    requiresAccessibility: false,
    centreCode: 'SYN-PUN-B',
    centreDistrict: 'PUNE',
    centreAccessible: false,
    shiftNumber: 1,
    seatNumber: 1,
    simulatedAdmitCardKey: 'admit-cards/synth-exam/synth-app-0002.pdf (simulated key only)',
    recoveryState: 'RECOVERED_VIA_XAUTOCLAIM',
  },
  {
    rollNumber: 'SYNTH-MUM-A-0001',
    applicantLabel: 'Synthetic Applicant #03',
    districtPreference: 'MUMBAI -> PUNE -> NAGPUR',
    requiresAccessibility: true,
    centreCode: 'SYN-MUM-A',
    centreDistrict: 'MUMBAI',
    centreAccessible: true,
    shiftNumber: 2,
    seatNumber: 1,
    simulatedAdmitCardKey: 'admit-cards/synth-exam/synth-app-0003.pdf (simulated key only)',
    recoveryState: 'RECOVERED_VIA_XAUTOCLAIM',
  },
]

export const SYNTHETIC_SCORES: SyntheticScoreRow[] = [
  {
    rollNumber: 'SYNTH-PUN-A-0001',
    shiftNumber: 1,
    keyVersion: 2,
    rawV1: 3.75,
    rawV2: 4.75,
    normV1: 3.75,
    normV2: 4.75,
    diffSummary: 'Q5 DROPPED_QUESTION_AWARDED (+1.00); Q3 multi-answer C accepted',
  },
  {
    rollNumber: 'SYNTH-PUN-B-0001',
    shiftNumber: 1,
    keyVersion: 2,
    rawV1: 1.25,
    rawV2: 3.5,
    normV1: 1.25,
    normV2: 3.5,
    diffSummary: 'Q2 & Q4 ANSWER_KEY_REVISED (+1.25 each); Q5 DROPPED_QUESTION_AWARDED (+1.00)',
  },
  {
    rollNumber: 'SYNTH-MUM-A-0001',
    shiftNumber: 2,
    keyVersion: 2,
    rawV1: 2.5,
    rawV2: 3.5,
    normV1: 2.5,
    normV2: 3.5,
    diffSummary: 'Shift 2 paper evaluated; Q5 DROPPED_QUESTION_AWARDED (+1.00)',
  },
]

export const DEPLOYMENT_BOUNDARY_MATRIX: ArchitectureComponentRow[] = [
  {
    component: 'apps/web (React + Vite Static Site)',
    renderHosted: 'YES (₹0 Render Static Site)',
    localDockerOnly: 'Also runs on localhost:5173',
    notes: 'Runs in VITE_APP_MODE=demo on Render with synthetic placeholder fixtures only.',
  },
  {
    component: 'Application / Examination / Evaluation Services',
    renderHosted: 'NO (Not Deployed)',
    localDockerOnly: 'Ports 4000, 4002, 4003',
    notes: 'Omitted from free Render tier because endpoints have no auth/RBAC yet and free DB expires.',
  },
  {
    component: 'Payment Gateway & Scanning Hub Simulators',
    renderHosted: 'NO (Not Deployed)',
    localDockerOnly: 'Ports 4101, 4102',
    notes: 'Local fault-injection simulators for timeouts, duplicate callbacks, and interrupted OMR scans.',
  },
  {
    component: '4 Redis Streams Workers + 5 Outbox/Result Daemons',
    renderHosted: 'NO (Not Deployed)',
    localDockerOnly: 'Docker Compose runtime',
    notes: 'Render free tier does not provide persistent background workers.',
  },
  {
    component: 'PostgreSQL 16 + Redis 7 + MinIO S3',
    renderHosted: 'NO (Not Deployed)',
    localDockerOnly: 'Ports 5433, 6379, 9000-9001',
    notes: 'Not exposed publicly; full persistence & S3 PDF storage stay local.',
  },
]

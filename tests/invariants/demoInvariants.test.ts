import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import {
  allocateEligibleCentre,
  buildSyntheticAdmitCardChecksum,
  createInitialDemoState,
  formatDateTimeIst,
  formatExamDateIst,
  sha256Hex,
} from '../../apps/web/src/demo/fixtures.ts'

const EMPTY_FILE_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

test('Scenario 4 invariant: PwBD candidates never receive non-accessible centres', () => {
  const state = createInitialDemoState()

  for (const alloc of state.allocations) {
    const candidate = state.candidates.find((c) => c.id === alloc.candidateId)
    const centre = state.centres.find((c) => c.id === alloc.centreId)
    assert.ok(candidate, `Missing candidate ${alloc.candidateId}`)
    assert.ok(centre, `Missing centre ${alloc.centreId}`)
    if (candidate.requiresAccessibility) {
      assert.equal(
        centre.accessibilitySupported,
        true,
        `PwBD candidate ${candidate.id} must never be allocated to non-accessible centre ${centre.code}`,
      )
    }
  }

  const pwbdCandidate = state.candidates.find((c) => c.id === 'cand-synth-03')
  assert.ok(pwbdCandidate)
  assert.equal(pwbdCandidate.requiresAccessibility, true)
  assert.equal(pwbdCandidate.districtPreferences[0], 'NASHIK')

  const examCentres = state.centres.filter((c) => c.examId === 'exam-synth-2026-a')
  const nonAccessibleFirstChoice = examCentres.find((c) => c.district === 'NASHIK')
  assert.ok(nonAccessibleFirstChoice)
  assert.equal(nonAccessibleFirstChoice.accessibilitySupported, false)

  const initialChoice = allocateEligibleCentre(pwbdCandidate, examCentres)
  assert.ok(initialChoice)
  assert.equal(initialChoice.centre.accessibilitySupported, true)
  assert.equal(initialChoice.centre.district, 'MUMBAI')

  const fallbackChoice = allocateEligibleCentre(pwbdCandidate, examCentres, [
    initialChoice.centre.id,
  ])
  assert.ok(fallbackChoice)
  assert.equal(fallbackChoice.centre.accessibilitySupported, true)
  assert.notEqual(fallbackChoice.centre.id, nonAccessibleFirstChoice.id)

  const exhaustedChoice = allocateEligibleCentre(
    pwbdCandidate,
    examCentres.filter((c) => !c.accessibilitySupported),
  )
  assert.equal(exhaustedChoice, null)
})

test('Admit card checksums match genuine SHA-256 of synthetic preview bytes and never empty-file hash', () => {
  const sample = '%PDF-1.4\n% ParikshaHub Synthetic Admit Card\n%%EOF'
  const expected = createHash('sha256').update(sample, 'utf8').digest('hex')
  assert.equal(sha256Hex(sample), expected)

  const state = createInitialDemoState()
  for (const card of state.admitCards) {
    assert.match(card.checksumSha256, /^[0-9a-f]{64}$/)
    assert.notEqual(
      card.checksumSha256,
      EMPTY_FILE_SHA256,
      `Admit card ${card.id} must never show empty-file SHA-256`,
    )
  }

  const generated = buildSyntheticAdmitCardChecksum({
    admitCardNumber: 'AC-2026-TEST-99',
    rollNumber: 'TEST-99',
    examId: 'exam-synth-2026-b',
    centreCode: 'PUN-T1',
    shiftNumber: 1,
    storageKey: 'admit-cards/exam-synth-2026-b/test-99.pdf',
  })
  assert.match(generated, /^[0-9a-f]{64}$/)
  assert.notEqual(generated, EMPTY_FILE_SHA256)
})

test('Exam date formatting renders DD MMM YYYY in Asia/Kolkata without mutating stored timestamps', () => {
  const state = createInitialDemoState()
  const mpsc = state.exams.find((e) => e.id === 'exam-synth-2026-a')
  const tech = state.exams.find((e) => e.id === 'exam-synth-2026-b')
  assert.ok(mpsc && tech)

  assert.equal(mpsc.scheduledDate, '2026-12-28T09:00:00.000Z')
  assert.equal(formatExamDateIst(mpsc.scheduledDate), '28 Dec 2026')
  assert.equal(formatExamDateIst(tech.scheduledDate), '14 Jan 2027')
  // 2027-01-02T23:59Z is 03 Jan 2027, 05:29 IST in Asia/Kolkata
  assert.equal(formatExamDateIst(tech.applicationDeadline), '03 Jan 2027')
  assert.equal(formatDateTimeIst(mpsc.scheduledDate), '28 Dec 2026, 14:30 IST')
})

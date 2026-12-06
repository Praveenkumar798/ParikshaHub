import { useCallback, useEffect, useState } from 'react'
import './demo/demo.css'
import { AdminDashboard, type AdminSection } from './demo/AdminDashboard'
import { CandidatePortal, type CandidateSection } from './demo/CandidatePortal'
import { ConfirmModal } from './demo/ConfirmModal'
import {
  AwardIcon,
  BellIcon,
  BuildingIcon,
  ChartIcon,
  CloseIcon,
  CreditCardIcon,
  FileCheckIcon,
  MenuIcon,
  PlayIcon,
  QrCodeIcon,
  RefreshIcon,
  ShieldIcon,
  SlidersIcon,
  UserIcon,
} from './demo/Icons'
import { LandingPage } from './demo/LandingPage'
import { ScenarioStudio } from './demo/ScenarioStudio'
import { clearDemoStateStorage, loadDemoState, saveDemoState } from './demo/fixtures'
import type { SyntheticDemoState } from './demo/types'

export interface DemoViewProps {
  onSwitchToLive?: () => void
}

type TopPortal = 'landing' | 'candidate' | 'admin' | 'scenarios'

interface ParsedRoute {
  portal: TopPortal
  candidateSection: CandidateSection
  adminSection: AdminSection
  path: string
}

function parseRoutePath(rawPath: string): ParsedRoute {
  const clean = (rawPath || '/').replace(/\/+$/, '') || '/'

  if (clean === '/scenarios') {
    return {
      portal: 'scenarios',
      candidateSection: 'dashboard',
      adminSection: 'overview',
      path: '/scenarios',
    }
  }

  if (clean.startsWith('/candidate')) {
    const sub = clean.slice('/candidate'.length)
    const sectionMap: Record<string, CandidateSection> = {
      '': 'dashboard',
      '/dashboard': 'dashboard',
      '/exams': 'exams',
      '/applications': 'applications',
      '/admit-card': 'admit-card',
      '/results': 'results',
      '/notifications': 'notifications',
    }
    const sec = sectionMap[sub] ?? 'dashboard'
    return {
      portal: 'candidate',
      candidateSection: sec,
      adminSection: 'overview',
      path: sec === 'dashboard' ? '/candidate/dashboard' : `/candidate/${sec}`,
    }
  }

  if (clean.startsWith('/admin')) {
    const sub = clean.slice('/admin'.length)
    const sectionMap: Record<string, AdminSection> = {
      '': 'overview',
      '/overview': 'overview',
      '/candidates': 'candidates',
      '/exams-centres': 'exams-centres',
      '/payments-admit': 'payments-admit',
      '/evaluation-keys': 'evaluation-keys',
      '/system': 'system',
    }
    const sec = sectionMap[sub] ?? 'overview'
    return {
      portal: 'admin',
      candidateSection: 'dashboard',
      adminSection: sec,
      path: sec === 'overview' ? '/admin/overview' : `/admin/${sec}`,
    }
  }

  return {
    portal: 'landing',
    candidateSection: 'dashboard',
    adminSection: 'overview',
    path: '/',
  }
}

export function DemoView({ onSwitchToLive }: DemoViewProps) {
  const [state, setState] = useState<SyntheticDemoState>(() => loadDemoState())
  const [routePath, setRoutePath] = useState<string>(() => parseRoutePath(window.location.pathname).path)
  const [selectedExamId, setSelectedExamId] = useState<string>('exam-synth-01')
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false)
  const [toast, setToast] = useState<{ message: string; tone: 'info' | 'success' | 'warn' } | null>(
    null,
  )

  const parsed = parseRoutePath(routePath)

  useEffect(() => {
    saveDemoState(state)
  }, [state])

  useEffect(() => {
    const onPopState = () => {
      setRoutePath(parseRoutePath(window.location.pathname).path)
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(null), 4200)
    return () => window.clearTimeout(timer)
  }, [toast])

  const navigate = useCallback((targetPath: string) => {
    const next = parseRoutePath(targetPath).path
    if (window.location.pathname !== next) {
      window.history.pushState(null, '', next)
    }
    setRoutePath(next)
    setMobileMenuOpen(false)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [])

  const showToast = useCallback(
    (message: string, tone: 'info' | 'success' | 'warn' = 'info') => {
      setToast({ message, tone })
    },
    [],
  )

  const updateState = useCallback(
    (updater: (prev: SyntheticDemoState) => SyntheticDemoState) => {
      setState((prev) => updater(prev))
    },
    [],
  )

  const activeCandidate =
    state.candidates.find((c) => c.id === state.activeCandidateId) ?? null
  const unreadCount = state.notifications.filter(
    (n) => !n.read && (n.candidateId === 'ALL' || n.candidateId === activeCandidate?.id),
  ).length

  const candidateNavItems: Array<{
    path: string
    label: string
    section: CandidateSection
    icon: React.ReactNode
    count?: number
  }> = [
    { path: '/candidate/dashboard', label: 'Dashboard & Profile', section: 'dashboard', icon: <UserIcon size={16} /> },
    { path: '/candidate/exams', label: 'Available Exams', section: 'exams', icon: <FileCheckIcon size={16} />, count: state.exams.length },
    { path: '/candidate/applications', label: 'Applications & Fees', section: 'applications', icon: <CreditCardIcon size={16} /> },
    { path: '/candidate/admit-card', label: 'Centre & E-Admit Card', section: 'admit-card', icon: <QrCodeIcon size={16} /> },
    { path: '/candidate/results', label: 'OMR & Key v2 Results', section: 'results', icon: <AwardIcon size={16} /> },
    { path: '/candidate/notifications', label: 'Notifications', section: 'notifications', icon: <BellIcon size={16} />, count: unreadCount },
  ]

  const adminNavItems: Array<{
    path: string
    label: string
    section: AdminSection
    icon: React.ReactNode
  }> = [
    { path: '/admin/overview', label: 'Overview & Analytics', section: 'overview', icon: <ChartIcon size={16} /> },
    { path: '/admin/candidates', label: 'Candidates & Apps', section: 'candidates', icon: <UserIcon size={16} /> },
    { path: '/admin/exams-centres', label: 'Exams & Centres', section: 'exams-centres', icon: <BuildingIcon size={16} /> },
    { path: '/admin/payments-admit', label: 'Payments & Admit Cards', section: 'payments-admit', icon: <CreditCardIcon size={16} /> },
    { path: '/admin/evaluation-keys', label: 'Answer Keys & DLQ', section: 'evaluation-keys', icon: <AwardIcon size={16} /> },
    { path: '/admin/system', label: 'Simulated System Health', section: 'system', icon: <SlidersIcon size={16} /> },
  ]

  const showSidebar = parsed.portal === 'candidate' || parsed.portal === 'admin'

  return (
    <div className="ph-demo-root">
      <div className="ph-disclosure-bar">
        <div className="ph-disclosure-inner">
          <span>
            <strong>Synthetic Static Demo (`VITE_APP_MODE=demo`):</strong> All profiles, fee
            receipts, QR tokens, and worker states are synthetic fixtures persisted locally in your
            browser. Zero live backend API calls are made.
          </span>
          {activeCandidate ? (
            <span>
              Active Persona: <strong>{activeCandidate.fullName}</strong> (
              {activeCandidate.registrationNo})
            </span>
          ) : (
            <span>No active candidate signed in</span>
          )}
        </div>
      </div>

      <header className="ph-header">
        <div className="ph-header-inner">
          <div className="ph-brand-group">
            {showSidebar ? (
              <button
                type="button"
                className="ph-mobile-menu-btn"
                aria-label="Open portal navigation menu"
                onClick={() => setMobileMenuOpen(true)}
              >
                <MenuIcon size={20} />
              </button>
            ) : null}
            <button type="button" className="ph-brand-btn" onClick={() => navigate('/')}>
              <span className="ph-brand-mark">
                <ShieldIcon size={20} />
              </span>
              <span>
                <span className="ph-brand-title">ParikshaHub</span>
                <span className="ph-brand-sub">Examination & Recruitment Platform</span>
              </span>
            </button>
          </div>

          <nav className="ph-top-nav" aria-label="Primary portals">
            <button
              type="button"
              className={`ph-top-nav-btn ${parsed.portal === 'landing' ? 'is-active' : ''}`}
              onClick={() => navigate('/')}
            >
              Portal Home
            </button>
            <button
              type="button"
              className={`ph-top-nav-btn ${parsed.portal === 'candidate' ? 'is-active' : ''}`}
              onClick={() => navigate('/candidate/dashboard')}
            >
              <UserIcon size={15} />
              <span>Candidate Portal</span>
            </button>
            <button
              type="button"
              className={`ph-top-nav-btn ${parsed.portal === 'admin' ? 'is-active' : ''}`}
              onClick={() => navigate('/admin/overview')}
            >
              <SlidersIcon size={15} />
              <span>Admin Console</span>
            </button>
            <button
              type="button"
              className={`ph-top-nav-btn ${parsed.portal === 'scenarios' ? 'is-active' : ''}`}
              onClick={() => navigate('/scenarios')}
            >
              <PlayIcon size={15} />
              <span>5 Reliability Scenarios</span>
            </button>
          </nav>

          <div className="ph-header-tools">
            <button
              type="button"
              className="ph-top-nav-btn"
              onClick={() => setResetConfirmOpen(true)}
            >
              <RefreshIcon size={14} />
              <span>Reset Demo Data</span>
            </button>
            {onSwitchToLive ? (
              <button type="button" className="ph-top-nav-btn" onClick={onSwitchToLive}>
                Switch to Local Live Console
              </button>
            ) : null}
          </div>
        </div>
      </header>

      <div className="ph-shell">
        {showSidebar ? (
          <aside
            className={`ph-sidebar ${mobileMenuOpen ? 'is-open' : ''}`}
            aria-label={parsed.portal === 'candidate' ? 'Candidate navigation' : 'Admin navigation'}
          >
            <div className="ph-sidebar-head">
              <span>
                {parsed.portal === 'candidate' ? 'Candidate Self-Service' : 'Admin Operations'}
              </span>
              <button
                type="button"
                className="ph-sidebar-close"
                aria-label="Close navigation menu"
                onClick={() => setMobileMenuOpen(false)}
              >
                <CloseIcon size={18} />
              </button>
            </div>
            <nav className="ph-side-nav">
              {parsed.portal === 'candidate'
                ? candidateNavItems.map((item) => (
                    <button
                      key={item.path}
                      type="button"
                      className={`ph-side-link ${
                        parsed.candidateSection === item.section ? 'is-active' : ''
                      }`}
                      onClick={() => navigate(item.path)}
                    >
                      <span className="ph-side-link-left">
                        {item.icon}
                        <span>{item.label}</span>
                      </span>
                      {typeof item.count === 'number' && item.count > 0 ? (
                        <span className="ph-side-count">{item.count}</span>
                      ) : null}
                    </button>
                  ))
                : adminNavItems.map((item) => (
                    <button
                      key={item.path}
                      type="button"
                      className={`ph-side-link ${
                        parsed.adminSection === item.section ? 'is-active' : ''
                      }`}
                      onClick={() => navigate(item.path)}
                    >
                      <span className="ph-side-link-left">
                        {item.icon}
                        <span>{item.label}</span>
                      </span>
                    </button>
                  ))}
            </nav>
          </aside>
        ) : null}

        <main className="ph-main">
          {parsed.portal === 'landing' ? (
            <LandingPage
              state={state}
              onNavigate={navigate}
              onSelectExamAndApply={(examId) => {
                setSelectedExamId(examId)
                const exam = state.exams.find((e) => e.id === examId)
                if (exam?.status === 'RESULTS_PUBLISHED') {
                  navigate('/candidate/results')
                } else {
                  navigate('/candidate/exams')
                }
              }}
            />
          ) : null}

          {parsed.portal === 'candidate' ? (
            <CandidatePortal
              section={parsed.candidateSection}
              state={state}
              selectedExamId={selectedExamId}
              onSelectExamId={setSelectedExamId}
              onNavigate={navigate}
              onUpdateState={updateState}
              onShowToast={showToast}
            />
          ) : null}

          {parsed.portal === 'admin' ? (
            <AdminDashboard
              section={parsed.adminSection}
              state={state}
              onNavigate={navigate}
              onUpdateState={updateState}
              onShowToast={showToast}
            />
          ) : null}

          {parsed.portal === 'scenarios' ? (
            <ScenarioStudio
              state={state}
              onUpdateState={updateState}
              onShowToast={showToast}
            />
          ) : null}
        </main>
      </div>

      <footer className="ph-footer">
        <div className="ph-footer-inner">
          <span>
            ParikshaHub Static Public Demo (`₹0/month` Render Static Site) · Uses browser-local
            synthetic data only. Full PostgreSQL, Redis Streams & MinIO backend runs locally via
            Docker Compose.
          </span>
          <span>
            Source:{' '}
            <a
              href="https://github.com/Praveenkumar798/ParikshaHub"
              target="_blank"
              rel="noreferrer"
            >
              github.com/Praveenkumar798/ParikshaHub
            </a>
          </span>
        </div>
      </footer>

      {toast ? (
        <div
          className={`ph-toast ${
            toast.tone === 'success' ? 'is-success' : toast.tone === 'warn' ? 'is-warn' : ''
          }`}
          role="status"
          aria-live="polite"
        >
          <span>{toast.message}</span>
          <button
            type="button"
            className="ph-icon-btn"
            style={{ color: '#cbd5e1' }}
            aria-label="Dismiss message"
            onClick={() => setToast(null)}
          >
            <CloseIcon size={15} />
          </button>
        </div>
      ) : null}

      <ConfirmModal
        open={resetConfirmOpen}
        title="Reset Synthetic Demo Data?"
        description="This restores all synthetic candidates, applications, fee payments, centre capacities, e-admit cards, evaluations, and notifications back to their initial clean fixture state."
        confirmLabel="Reset All Demo Fixtures"
        tone="danger"
        onConfirm={() => {
          const fresh = clearDemoStateStorage()
          setState(fresh)
          setResetConfirmOpen(false)
          showToast('Restored initial synthetic demo fixtures cleanly.', 'success')
        }}
        onCancel={() => setResetConfirmOpen(false)}
      />
    </div>
  )
}

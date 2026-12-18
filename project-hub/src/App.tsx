import { useEffect } from 'react'
import { BrowserRouter, Routes, Route, Navigate, useNavigate } from 'react-router-dom'

import { useAppUpdater } from '@/hooks/useAppUpdater'
import { useMergeWatcher } from '@/hooks/useMergeWatcher'
import { claudeAvailable } from '@/hooks/useClaudeAccounts'
import { startUsagePoller } from '@/lib/claudeUsage'
import { startBrowserBridge } from '@/lib/claudePanel'
import { startReplyNotifier } from '@/lib/replyNotify'
import { ProtectedRoute } from '@/components/auth/ProtectedRoute'
import { AppLayout } from '@/components/layout/AppLayout'
import { AddToMavisDialog } from '@/components/AddToMavisDialog'
import { Dashboard } from '@/pages/Dashboard'
import { ProjectList } from '@/pages/ProjectList'
import { ProjectDetail } from '@/pages/ProjectDetail'
import { Login } from '@/pages/Login'
import { Signup } from '@/pages/Signup'
import { Settings } from '@/pages/Settings'
import { Standup } from '@/pages/Standup'
import { Notes } from '@/pages/Notes'
import { ClaudeCode } from '@/pages/ClaudeCode'
import { Chat } from '@/pages/Chat'
import { Claude } from '@/pages/Claude'

/** Claude's browser tools need the Claude page (the panel lives there): switch to it when they're used. */
function BrowserBridge() {
  const navigate = useNavigate()
  useEffect(() => startBrowserBridge(() => window.location.pathname !== '/claude' && navigate('/claude')), [navigate])
  return null
}

/** "<chat> replied" desktop notifications; clicking one opens that chat on the Claude page. */
function ReplyNotifier() {
  const navigate = useNavigate()
  useEffect(() => startReplyNotifier(() => window.location.pathname !== '/claude' && navigate('/claude')), [navigate])
  return null
}

function App() {
  useAppUpdater()
  // Phase 5: close tasks whose PR merged (app-wide, independent of the page).
  useMergeWatcher()
  // Claude accounts' usage limits, every 5 minutes in the background.
  useEffect(() => (claudeAvailable ? startUsagePoller() : undefined), [])
  return (
    <BrowserRouter>
      {claudeAvailable && <BrowserBridge />}
      {claudeAvailable && <ReplyNotifier />}
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/signup" element={<Signup />} />
        <Route
          path="/"
          element={
            <ProtectedRoute>
              <AppLayout>
                <Navigate to="/dashboard" replace />
              </AppLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/dashboard"
          element={
            <ProtectedRoute>
              <AppLayout>
                <Dashboard />
              </AppLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/projects"
          element={
            <ProtectedRoute>
              <AppLayout>
                <ProjectList />
              </AppLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/projects/:projectId"
          element={
            <ProtectedRoute>
              <AppLayout>
                <ProjectDetail />
              </AppLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/standup"
          element={
            <ProtectedRoute>
              <AppLayout>
                <Standup />
              </AppLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/notes"
          element={
            <ProtectedRoute>
              <AppLayout>
                <Notes />
              </AppLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/claude-code"
          element={
            <ProtectedRoute>
              <AppLayout>
                <ClaudeCode />
              </AppLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/claude"
          element={
            <ProtectedRoute>
              <AppLayout>
                <Claude />
              </AppLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/chat"
          element={
            <ProtectedRoute>
              <AppLayout>
                <Chat />
              </AppLayout>
            </ProtectedRoute>
          }
        />
        <Route
          path="/settings"
          element={
            <ProtectedRoute>
              <AppLayout>
                <Settings />
              </AppLayout>
            </ProtectedRoute>
          }
        />
        <Route path="*" element={<Navigate to="/dashboard" replace />} />
      </Routes>
      {/* Phase 4 — always listening for unregistered_edit events, regardless of active route */}
      <AddToMavisDialog />
    </BrowserRouter>
  )
}

export default App

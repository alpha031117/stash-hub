import { useState } from 'react'
import { useParams, Link, useLocation } from 'react-router-dom'
import { ArrowLeft, BrainCircuit, ListChecks, Network, Target } from 'lucide-react'
import { useProjects } from '@/hooks/useProjects'
import { memoryAvailable, useProjectMemoryStatus } from '@/hooks/useProjectMemory'
import { useBoardSync } from '@/hooks/useBoardSync'
import { Board } from '@/components/kanban/Board'
import { Button } from '@/components/ui/button'
import { ProjectDialog } from '@/components/projects/ProjectDialog'
import { ProjectMemorySheet } from '@/components/projects/ProjectMemorySheet'
import { PlanDialog } from '@/components/projects/PlanDialog'
import { MemoryGraphDialog } from '@/components/projects/MemoryGraphDialog'
import { ProjectGithubSummary } from '@/components/projects/ProjectGithubSummary'

export function ProjectDetail() {
  const { projectId } = useParams<{ projectId: string }>()
  const location = useLocation()
  const { data: projects = [] } = useProjects()
  const project = projects.find((p) => p.id === projectId)
  // Also creates the project's Stash folder the first time it's opened.
  const { data: memory } = useProjectMemoryStatus(project)
  useBoardSync(project)
  const [briefOpen, setBriefOpen] = useState(false)
  const [memoryOpen, setMemoryOpen] = useState(false)
  const [graphOpen, setGraphOpen] = useState(false)
  // Opened straight after creating a project (kickoff), see ProjectList.
  const [planOpen, setPlanOpen] = useState(!!(location.state as { openPlan?: boolean } | null)?.openPlan)

  if (!projectId) return null

  // Kickoff steps, in order: brief → plan. Both live in the project's Stash
  // folder, which every Claude session reads; a code folder is optional.
  const needsBrief = project && !project.objectives
  const needsPlan = project && !needsBrief && memory && !memory.plan
  const banner = needsBrief
    ? {
        title: 'Set the objectives before starting.',
        body: 'Claude reads the brief and attached requirement files at the start of every session.',
        action: 'Write brief',
        onClick: () => setBriefOpen(true),
      }
    : needsPlan
      ? {
          title: memory?.planDraft ? 'The project plan is waiting for approval.' : 'Plan the phases.',
          body: memory?.planDraft
            ? 'Review the draft and approve it, so Claude works phase by phase.'
            : 'Claude drafts phases from the brief and requirement files; you edit and approve.',
          action: memory?.planDraft ? 'Review plan' : 'Draft plan',
          onClick: () => setPlanOpen(true),
        }
      : null

  return (
    <div className="space-y-4 flex flex-col flex-1 min-h-0">
      <header className="flex items-center gap-3">
        <Link
          to="/projects"
          className="inline-flex items-center justify-center size-7 rounded-md hover:bg-muted transition-colors"
        >
          <ArrowLeft className="size-4" />
        </Link>
        <div>
          <h1 className="text-xl font-semibold leading-none">
            {project?.name ?? 'Project'}
          </h1>
          {project?.description && (
            <p className="text-sm text-muted-foreground mt-0.5">
              {project.description}
            </p>
          )}
        </div>
        {project?.color && (
          <span
            className="size-3 rounded-full ml-1"
            style={{ background: project.color }}
          />
        )}
        {project && (
          <div className="ml-auto flex gap-2">
            {memoryAvailable && (
              <Button variant="outline" size="sm" onClick={() => setPlanOpen(true)}>
                <ListChecks className="size-3.5" />
                Plan
              </Button>
            )}
            {memoryAvailable && (
              <Button variant="outline" size="sm" onClick={() => setGraphOpen(true)}>
                <Network className="size-3.5" />
                Memory graph
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => setMemoryOpen(true)}>
              <BrainCircuit className="size-3.5" />
              Brief & memory
            </Button>
          </div>
        )}
      </header>

      {banner && (
        <div className="flex items-center gap-3 rounded-lg border border-amber-500/40 bg-amber-500/5 px-4 py-3">
          <Target className="size-4 shrink-0 text-amber-600" />
          <div className="flex-1 text-sm">
            <span className="font-medium">{banner.title}</span>{' '}
            <span className="text-muted-foreground">{banner.body}</span>
          </div>
          <Button size="sm" onClick={banner.onClick}>
            {banner.action}
          </Button>
        </div>
      )}

      <ProjectGithubSummary projectId={projectId} />

      <Board projectId={projectId} />

      {project && (
        <>
          <ProjectDialog open={briefOpen} onOpenChange={setBriefOpen} project={project} />
          <PlanDialog project={project} open={planOpen} onOpenChange={setPlanOpen} />
          <MemoryGraphDialog project={project} open={graphOpen} onOpenChange={setGraphOpen} />
          <ProjectMemorySheet
            project={project}
            open={memoryOpen}
            onOpenChange={setMemoryOpen}
            onEditBrief={() => {
              setMemoryOpen(false)
              setBriefOpen(true)
            }}
            onOpenPlan={() => {
              setMemoryOpen(false)
              setPlanOpen(true)
            }}
          />
        </>
      )}
    </div>
  )
}

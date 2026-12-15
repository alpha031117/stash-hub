import { BrainCircuit, FileText, Pencil, RefreshCw, TriangleAlert } from 'lucide-react'
import type { Project } from '@/hooks/useProjects'
import {
  fileLabel,
  memoryAvailable,
  useProjectMemoryStatus,
  useSetupProjectMemory,
} from '@/hooks/useProjectMemory'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Markdown } from '@/components/Markdown'

type Props = {
  project: Project
  open: boolean
  onOpenChange: (open: boolean) => void
  onEditBrief: () => void
  onOpenPlan: () => void
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</h3>
      {children}
    </section>
  )
}

export function ProjectMemorySheet({ project, open, onOpenChange, onEditBrief, onOpenPlan }: Props) {
  const status = useProjectMemoryStatus(project.local_path)
  const setup = useSetupProjectMemory()
  const s = status.data

  const reinstall = () =>
    project.local_path &&
    setup.mutate({
      path: project.local_path,
      brief: {
        projectId: project.id,
        projectName: project.name,
        objectives: project.objectives ?? '',
        successCriteria: project.success_criteria ?? '',
        requirementFiles: project.requirement_files ?? [],
      },
    })

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-xl gap-0 p-0 flex flex-col">
        <SheetHeader className="px-5 pt-5 pb-4 border-b shrink-0">
          <SheetTitle className="flex items-center gap-2">
            <BrainCircuit className="size-4" />
            Brief & memory
          </SheetTitle>
          <SheetDescription>
            Shared by every Claude account working in this project's folder.
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-6">
          <Section title="Folder">
            {!project.local_path ? (
              <p className="text-sm text-muted-foreground">
                Not linked. Add the project folder in the brief so Claude can read it.
              </p>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-sm">
                  <code className="truncate flex-1" title={project.local_path}>{project.local_path}</code>
                </div>
                {!memoryAvailable ? (
                  <p className="text-xs text-muted-foreground">Folder status is only shown in the desktop app.</p>
                ) : s && !s.folderExists ? (
                  <Badge variant="destructive">Folder not found on this machine</Badge>
                ) : s && (!s.linked || !s.hooksInstalled) ? (
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" className="text-amber-600 border-amber-600/40">
                      <TriangleAlert className="size-3" />
                      {s.linked ? 'Claude hooks missing' : 'Not set up'}
                    </Badge>
                    <Button size="sm" variant="outline" onClick={reinstall} disabled={setup.isPending}>
                      <RefreshCw className="size-3.5" />
                      {s.linked ? 'Reinstall hooks' : 'Set up folder'}
                    </Button>
                  </div>
                ) : s ? (
                  <Badge variant="secondary">Claude hooks active</Badge>
                ) : null}
                {setup.error && <p className="text-xs text-destructive">{String(setup.error)}</p>}
              </div>
            )}
          </Section>

          <Section title="Objectives">
            {project.objectives ? (
              <div className="text-sm whitespace-pre-wrap">{project.objectives}</div>
            ) : (
              <p className="text-sm text-muted-foreground">Not written yet.</p>
            )}
          </Section>

          {project.success_criteria && (
            <Section title="What success looks like">
              <div className="text-sm whitespace-pre-wrap">{project.success_criteria}</div>
            </Section>
          )}

          <Section title="Requirement files">
            {(project.requirement_files ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">None attached.</p>
            ) : (
              <ul className="space-y-1">
                {(project.requirement_files ?? []).map((f) => (
                  <li key={f} className="flex items-center gap-2 text-sm" title={f}>
                    <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                    {fileLabel(f)}
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <Button variant="outline" size="sm" onClick={onEditBrief}>
            <Pencil className="size-3.5" />
            Edit brief
          </Button>

          {project.local_path && memoryAvailable && (
            <Section title="Plan">
              <div className="flex items-center gap-2">
                {s?.plan ? (
                  <Badge variant="secondary">Approved: .stashhub/project.md</Badge>
                ) : s?.planDraft ? (
                  <Badge variant="outline" className="text-amber-600 border-amber-600/40">Draft, not approved</Badge>
                ) : (
                  <span className="text-sm text-muted-foreground">No plan yet.</span>
                )}
                <Button variant="outline" size="sm" onClick={onOpenPlan}>
                  {s?.plan || s?.planDraft ? 'Open plan' : 'Draft plan'}
                </Button>
              </div>
            </Section>
          )}

          {project.local_path && memoryAvailable && (
            <Section title={`Memory${s ? ` (${s.memoryEntryCount})` : ''}`}>
              {status.isLoading ? (
                <p className="text-sm text-muted-foreground">Loading…</p>
              ) : !s || s.memory.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No entries yet. Claude appends one each time it finishes a task in this folder.
                </p>
              ) : (
                <ol className="space-y-3">
                  {s.memory.map((e, i) => (
                    <li key={`${e.title}-${i}`} className="rounded-md border p-3 space-y-1.5">
                      <div className="text-sm font-medium">{e.title}</div>
                      {e.body && (
                        <div className="text-sm text-muted-foreground">
                          <Markdown text={e.body} />
                        </div>
                      )}
                    </li>
                  ))}
                </ol>
              )}
              {s && s.memoryEntryCount > s.memory.length && (
                <p className="text-xs text-muted-foreground">
                  Showing the latest {s.memory.length}. Full log: <code>{s.memoryPath}</code>
                </p>
              )}
            </Section>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}

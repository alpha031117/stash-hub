import { BrainCircuit, FileText, FolderOpen, Pencil, RefreshCw, TriangleAlert } from 'lucide-react'
import type { Project } from '@/hooks/useProjects'
import {
  fileLabel,
  memoryAvailable,
  revealFolder,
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
  const status = useProjectMemoryStatus(project)
  const setup = useSetupProjectMemory()
  const s = status.data
  const files = s?.requirementFiles ?? project.requirement_files ?? []

  const reinstall = () =>
    setup.mutate({
      project,
      brief: {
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
            Kept in this project's Stash folder and shared by every Claude account.
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-6">
          {memoryAvailable && (
            <Section title="Stash folder">
              {s ? (
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2 text-sm">
                    <code className="truncate flex-1" title={s.stashDir}>{s.stashDir}</code>
                    <Button size="sm" variant="outline" onClick={() => revealFolder(s.stashDir)}>
                      <FolderOpen className="size-3.5" />
                      Open
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    brief.md, plan.md, progress.md, memory.md and requirements/. Claude reads them at the start of
                    every session.
                  </p>
                  {s.migrated.length > 0 && (
                    <p className="text-xs text-muted-foreground">
                      Moved here from the code folder's old <code>.stashhub/</code>: {s.migrated.join(', ')}.
                    </p>
                  )}
                </div>
              ) : status.isError ? (
                <p className="text-xs text-destructive">{String(status.error)}</p>
              ) : (
                <p className="text-sm text-muted-foreground">Loading…</p>
              )}
            </Section>
          )}

          <Section title="Code folder">
            {!project.local_path ? (
              <p className="text-sm text-muted-foreground">
                None (optional). Add it in the brief if the project has code, so Claude sessions there load this
                project automatically.
              </p>
            ) : (
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-sm">
                  <code className="truncate flex-1" title={project.local_path}>{project.local_path}</code>
                </div>
                {!memoryAvailable ? (
                  <p className="text-xs text-muted-foreground">Folder status is only shown in the desktop app.</p>
                ) : s && !s.codeFolderExists ? (
                  <Badge variant="destructive">Folder not found on this machine</Badge>
                ) : s && (!s.codeLinked || !s.hooksInstalled) ? (
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" className="text-amber-600 border-amber-600/40">
                      <TriangleAlert className="size-3" />
                      {s.codeLinked ? 'Claude hooks missing' : 'Not linked'}
                    </Badge>
                    <Button size="sm" variant="outline" onClick={reinstall} disabled={setup.isPending}>
                      <RefreshCw className="size-3.5" />
                      {s.codeLinked ? 'Reinstall hooks' : 'Link folder'}
                    </Button>
                  </div>
                ) : s ? (
                  <Badge variant="secondary">Linked, Claude hooks active</Badge>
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
            {files.length === 0 ? (
              <p className="text-sm text-muted-foreground">None attached.</p>
            ) : (
              <ul className="space-y-1">
                {files.map((f) => (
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

          {memoryAvailable && (
            <Section title="Plan">
              <div className="flex items-center gap-2">
                {s?.plan ? (
                  <Badge variant="secondary">Approved: plan.md</Badge>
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

          {memoryAvailable && (
            <Section title="Where things stand">
              {s?.progressNow ? (
                <div className="text-sm">
                  <Markdown text={s.progressNow} />
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Nothing yet. Claude updates it in progress.md when it finishes a task.
                </p>
              )}
            </Section>
          )}

          {memoryAvailable && (
            <Section title={`Memory${s ? ` (${s.memoryEntryCount})` : ''}`}>
              {status.isLoading ? (
                <p className="text-sm text-muted-foreground">Loading…</p>
              ) : !s || s.memory.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No entries yet. Claude appends one each time it finishes a task.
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

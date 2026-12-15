import { useState } from 'react'
import { CheckCircle2, Eye, Loader2, Pencil, Save, Sparkles, Wand2 } from 'lucide-react'
import type { Project } from '@/hooks/useProjects'
import {
  memoryAvailable,
  useApprovePlan,
  useDraftPlan,
  useProjectMemoryStatus,
  useSavePlanDraft,
  type PmStatus,
} from '@/hooks/useProjectMemory'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Markdown } from '@/components/Markdown'
import { cn } from '@/lib/utils'

type Props = {
  project: Project
  open: boolean
  onOpenChange: (open: boolean) => void
}

// Project kickoff: Claude Code reads the brief + requirement files and drafts a
// phased plan; the user edits it (or asks Claude to revise), then approves it
// into .stashhub/project.md, which every Claude session in the folder reads.
export function PlanDialog({ project, open, onOpenChange }: Props) {
  const status = useProjectMemoryStatus(open ? project.local_path : null)
  const ready = memoryAvailable && project.local_path && status.data

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-4xl h-[85vh] flex flex-col gap-3">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="size-4" />
            Project plan: {project.name}
          </DialogTitle>
          <DialogDescription>
            Claude drafts phases from the brief and requirement files. Edit it, then approve: it is saved
            to <code>.stashhub/project.md</code> and every Claude session works from it.
          </DialogDescription>
        </DialogHeader>
        {!memoryAvailable ? (
          <p className="text-sm text-muted-foreground">Planning with Claude is only available in the desktop app.</p>
        ) : !project.local_path ? (
          <p className="text-sm text-muted-foreground">Link the project folder in the brief first.</p>
        ) : !ready ? (
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        ) : (
          // The dialog unmounts its content when closed, so each opening starts from
          // the saved draft/plan. Don't key on query updates: a refetch would wipe edits.
          <PlanEditor
            key={project.id}
            project={project}
            path={project.local_path}
            status={status.data!}
            onClose={() => onOpenChange(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function PlanEditor({
  project,
  path,
  status,
  onClose,
}: {
  project: Project
  path: string
  status: PmStatus
  onClose: () => void
}) {
  const draft = useDraftPlan()
  const saveDraft = useSavePlanDraft()
  const approve = useApprovePlan()
  const [text, setText] = useState(status.planDraft ?? status.plan ?? '')
  const [feedback, setFeedback] = useState('')
  const [preview, setPreview] = useState(false)

  const busy = draft.isPending
  const isApproved = !!status.plan && text === status.plan && !status.planDraft
  const hasBrief = !!status.objectives
  const fileCount = status.requirementFiles.length
  const error = draft.error ?? saveDraft.error ?? approve.error

  const runDraft = async (revise: boolean) => {
    const plan = await draft.mutateAsync({
      path,
      projectName: project.name,
      current: revise ? text : undefined,
      feedback: revise ? feedback : undefined,
    })
    setText(plan)
    setFeedback('')
    setPreview(true)
  }

  if (busy) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 text-sm text-muted-foreground">
        <Loader2 className="size-6 animate-spin" />
        <p>
          Claude is reading the brief{fileCount ? ` and ${fileCount} requirement file${fileCount > 1 ? 's' : ''}` : ''}…
        </p>
        <p className="text-xs">This usually takes 1–3 minutes.</p>
      </div>
    )
  }

  if (!text) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-3 text-center">
        {!hasBrief ? (
          <p className="text-sm text-muted-foreground">Save the project brief first, so Claude has objectives to plan from.</p>
        ) : (
          <>
            <p className="text-sm text-muted-foreground max-w-md">
              Claude will read the objectives{fileCount ? ` and ${fileCount} attached requirement file${fileCount > 1 ? 's' : ''}` : ''}{' '}
              and propose phases with deliverables and acceptance criteria. Nothing is saved until you approve it.
            </p>
            <Button onClick={() => runDraft(false)}>
              <Sparkles className="size-4" />
              Draft plan with Claude
            </Button>
            {fileCount === 0 && (
              <p className="text-xs text-amber-600">No requirement files attached: the plan will rely on the brief alone.</p>
            )}
          </>
        )}
        {error && <p className="text-sm text-destructive max-w-lg">{String(error)}</p>}
      </div>
    )
  }

  return (
    <>
      <div className="flex items-center gap-2">
        <div className="flex rounded-md border p-0.5">
          <button
            type="button"
            onClick={() => setPreview(false)}
            className={cn('flex items-center gap-1 rounded px-2 py-1 text-xs', !preview && 'bg-muted font-medium')}
          >
            <Pencil className="size-3" /> Edit
          </button>
          <button
            type="button"
            onClick={() => setPreview(true)}
            className={cn('flex items-center gap-1 rounded px-2 py-1 text-xs', preview && 'bg-muted font-medium')}
          >
            <Eye className="size-3" /> Preview
          </button>
        </div>
        {isApproved ? (
          <Badge variant="secondary">
            <CheckCircle2 className="size-3" /> Approved
          </Badge>
        ) : (
          <Badge variant="outline" className="text-amber-600 border-amber-600/40">
            Draft: not approved yet
          </Badge>
        )}
      </div>

      <div className="flex-1 min-h-0">
        {preview ? (
          <div className="h-full overflow-y-auto rounded-md border p-4 text-sm">
            <Markdown text={text} />
          </div>
        ) : (
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="h-full resize-none font-mono text-xs leading-relaxed"
            spellCheck={false}
          />
        )}
      </div>

      <div className="flex gap-2">
        <Input
          value={feedback}
          onChange={(e) => setFeedback(e.target.value)}
          placeholder="Ask Claude to change something, e.g. “split phase 2, add a testing phase”"
          onKeyDown={(e) => e.key === 'Enter' && feedback.trim() && runDraft(true)}
        />
        <Button variant="outline" onClick={() => runDraft(true)} disabled={!feedback.trim()}>
          <Wand2 className="size-4" />
          Revise
        </Button>
      </div>

      {error && <p className="text-sm text-destructive">{String(error)}</p>}

      <div className="flex justify-end gap-2">
        <Button
          variant="outline"
          onClick={async () => {
            if (!isApproved) await saveDraft.mutateAsync({ path, text })
            onClose()
          }}
          disabled={saveDraft.isPending}
        >
          <Save className="size-4" />
          {isApproved ? 'Close' : 'Save draft & close'}
        </Button>
        <Button
          onClick={async () => {
            await approve.mutateAsync({ path, text })
            onClose()
          }}
          disabled={approve.isPending || !text.trim() || isApproved}
        >
          <CheckCircle2 className="size-4" />
          {status.plan ? 'Approve changes' : 'Approve plan'}
        </Button>
      </div>
    </>
  )
}

import { useState } from 'react'
import { FolderOpen, LogIn, Loader2, Plus } from 'lucide-react'
import { useProjects, useUpdateProject, type Project } from '@/hooks/useProjects'
import { pickProjectFolder, useSetupProjectMemory } from '@/hooks/useProjectMemory'
import { ProjectDialog } from '@/components/projects/ProjectDialog'
import { accountSummary, type ClaudeAccount } from '@/hooks/useClaudeAccounts'
import { startChat, startTerminal } from '@/lib/claudeSessions'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { NEW_SESSION } from '@/lib/sessionGroups'
import { DEFAULT_PERMISSION_MODE } from '@/lib/claudePrefs'

const DEFAULT = '__default__'
const MODELS = [
  { value: DEFAULT, label: 'Account default' },
  { value: 'opus', label: 'Opus' },
  { value: 'sonnet', label: 'Sonnet' },
  { value: 'haiku', label: 'Haiku' },
]
// No "Account default": a session starts in the mode last used (Auto at first), the user's choice.
const MODES = [
  { value: 'manual', label: 'Ask first' },
  { value: 'acceptEdits', label: 'Accept edits' },
  { value: 'plan', label: 'Plan only' },
  { value: 'auto', label: 'Auto' },
]

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  accounts: ClaudeAccount[]
  initialAccount?: string | null
  /** Start on this project (the + beside a project in the session list). */
  initialProject?: string | null
}

export function NewSessionDialog(props: Props) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {/* Mounted only while open, so every opening starts from fresh defaults. */}
      <DialogContent className="sm:max-w-lg">{props.open && <NewSessionForm {...props} />}</DialogContent>
    </Dialog>
  )
}

function NewSessionForm({ onOpenChange, accounts, initialAccount, initialProject }: Props) {
  const projects = useProjects()
  // Projects of the workspace (company) picked in the sidebar.
  const list = [...(projects.data ?? [])].sort((a, b) => a.name.localeCompare(b.name))

  // The main account, unless the session was started from another account's menu.
  // Starts on the main account (or the account whose menu opened this); any account can be picked.
  const [account, setAccount] = useState(
    () => initialAccount ?? accounts.find((a) => a.isMain)?.id ?? accounts[0]?.id ?? '',
  )
  const [projectId, setProjectId] = useState<string | null>(initialProject ?? null)
  const [model, setModel] = useState(DEFAULT)
  const [mode, setMode] = useState<string>(DEFAULT_PERMISSION_MODE)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [linking, setLinking] = useState(false)
  const [folderNote, setFolderNote] = useState<string | null>(null)
  const updateProject = useUpdateProject()
  const setupMemory = useSetupProjectMemory()

  const acc = accounts.find((a) => a.id === account)
  // Default to the first project once the list has loaded.
  const project = list.find((p) => p.id === projectId) ?? list[0] ?? null
  // Listed under its project, so it's named after its first message rather than the project.
  const title = NEW_SESSION

  const start = async () => {
    if (!acc) return
    setStarting(true)
    setError(null)
    try {
      // Every session starts as a chat; its header switches it to the terminal.
      await startChat({
        accountId: acc.id,
        accountLabel: acc.label,
        project,
        title,
        model: model === DEFAULT ? null : model,
        permissionMode: mode,
      })
      onOpenChange(false)
    } catch (err) {
      setError(String(err))
    } finally {
      setStarting(false)
    }
  }

  // Sign the picked account in: a sign-in terminal replaces this dialog.
  const signIn = async () => {
    if (!acc) return
    try {
      await startTerminal({
        accountId: acc.id,
        accountLabel: acc.label,
        project: null,
        title: `Sign in: ${acc.label}`,
        args: ['auth', 'login'],
        signIn: true,
      })
      onOpenChange(false)
    } catch (err) {
      setError(String(err))
    }
  }

  // Set (or change) the project's code folder: saved on the project and linked
  // like the project's Edit dialog does (hooks + .stashhub link, brief kept).
  const setCodeFolder = async (p: Project) => {
    const path = await pickProjectFolder(`Code folder for ${p.name}`)
    if (!path) return
    setLinking(true)
    setFolderNote(null)
    try {
      await updateProject.mutateAsync({ id: p.id, local_path: path })
      await setupMemory.mutateAsync({
        project: { id: p.id, name: p.name, local_path: path },
        brief: {
          objectives: p.objectives ?? '',
          successCriteria: p.success_criteria ?? '',
          requirementFiles: p.requirement_files ?? [],
        },
      })
      setFolderNote(`${p.name} now runs in ${path}.`)
    } catch (err) {
      setFolderNote(`Couldn't set the code folder: ${String(err)}`)
    } finally {
      setLinking(false)
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>New Claude Code session</DialogTitle>
        <DialogDescription>
          Runs Claude Code on this computer as the account below. It opens as a chat; switch it to the terminal from its
          header at any time.
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-4">
        <div className="space-y-1.5">
          <Label>Account</Label>
          <Select value={account} onValueChange={(v) => setAccount(v as string)}>
            <SelectTrigger className="w-full min-w-0">
              <SelectValue>
                {() =>
                  acc ? (
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate">{acc.label}</span>
                      {acc.isMain && (
                        <span className="rounded bg-muted px-1 text-[10px] text-muted-foreground">main</span>
                      )}
                    </span>
                  ) : (
                    'Pick an account'
                  )
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent alignItemWithTrigger={false} align="start" className="max-w-96">
              {accounts.map((a) => (
                <SelectItem key={a.id} value={a.id}>
                  <span className="flex min-w-0 flex-col">
                    <span className="flex items-center gap-1.5">
                      <span
                        className={cn(
                          'size-2 shrink-0 rounded-full',
                          a.status?.loggedIn ? 'bg-green-500' : 'bg-slate-300',
                        )}
                      />
                      <span className="truncate">{a.label}</span>
                      {a.isMain && (
                        <span className="rounded bg-muted px-1 text-[10px] text-muted-foreground">main</span>
                      )}
                    </span>
                    <span className="truncate pl-3.5 text-xs text-muted-foreground">{accountSummary(a)}</span>
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {acc && !acc.status?.loggedIn && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <span className="flex-1">{acc.label} isn't signed in yet.</span>
              <Button size="sm" variant="outline" onClick={() => void signIn()}>
                <LogIn className="size-3.5" /> Sign in
              </Button>
            </div>
          )}
        </div>

        <div className="space-y-1.5">
          <Label>Project</Label>
          <div className="flex gap-2">
            <Select
              value={project?.id ?? ''}
              onValueChange={(v) => {
                setProjectId(v as string)
                setFolderNote(null)
              }}
            >
              <SelectTrigger className="w-full min-w-0">
                <SelectValue>
                  {() => (
                    <span className="truncate">
                      {project ? project.name : projects.isLoading ? 'Loading projects…' : 'No projects'}
                    </span>
                  )}
                </SelectValue>
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false} align="start" className="max-w-96">
                {list.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">{p.name}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {p.local_path ? p.local_path : 'No code folder: runs in its Stash folder'}
                      </span>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              variant="outline"
              size="icon"
              disabled={!project || linking}
              onClick={() => project && void setCodeFolder(project)}
              title={
                project?.local_path
                  ? `Change ${project.name}'s code folder`
                  : `Set ${project?.name ?? 'the project'}'s code folder`
              }
              aria-label="Set code folder"
            >
              {linking ? <Loader2 className="size-4 animate-spin" /> : <FolderOpen className="size-4" />}
            </Button>
            <Button
              variant="outline"
              size="icon"
              onClick={() => setCreating(true)}
              title="New project"
              aria-label="New project"
            >
              <Plus className="size-4" />
            </Button>
          </div>
          {folderNote && <p className="text-xs text-muted-foreground">{folderNote}</p>}
          <p className="text-xs text-muted-foreground">
            {!projects.isLoading && list.length === 0
              ? 'This workspace has no projects yet. Create one on the Projects page, or switch workspace in the sidebar.'
              : "Projects in the workspace selected in the sidebar. Claude Code runs in the project's code folder (or its Stash folder) and loads the project's memory, whichever account runs it."}
          </p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <Label>Model</Label>
            <Select value={model} onValueChange={(v) => setModel(v as string)}>
              <SelectTrigger className="w-full">
                <SelectValue>{(v: string) => MODELS.find((m) => m.value === v)?.label}</SelectValue>
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false} align="start">
                {MODELS.map((m) => (
                  <SelectItem key={m.value} value={m.value}>
                    {m.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>Permissions</Label>
            <Select value={mode} onValueChange={(v) => setMode(v as string)}>
              <SelectTrigger className="w-full">
                <SelectValue>{(v: string) => MODES.find((m) => m.value === v)?.label}</SelectValue>
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false} align="start">
                {MODES.map((m) => (
                  <SelectItem key={m.value} value={m.value}>
                    {m.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {error && <p className="whitespace-pre-wrap text-sm text-destructive">{error}</p>}
      </div>

      <DialogFooter>
        <Button variant="outline" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button onClick={() => void start()} disabled={!acc?.status?.loggedIn || !project || starting}>
          {starting && <Loader2 className="size-4 animate-spin" />}
          Start
        </Button>
      </DialogFooter>
      <ProjectDialog
        open={creating}
        onOpenChange={setCreating}
        onCreated={(p) => {
          setProjectId(p.id)
          setFolderNote(null)
        }}
      />
    </>
  )
}

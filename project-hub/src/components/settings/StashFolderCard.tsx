import { FolderOpen, FolderTree, Loader2 } from 'lucide-react'
import {
  memoryAvailable,
  pickProjectFolder,
  revealFolder,
  useSetStashRoot,
  useStashRoot,
} from '@/hooks/useProjectMemory'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'

/**
 * Where every project's knowledge lives: one folder per project with brief.md,
 * plan.md, progress.md, memory.md and requirements/. Moving it (e.g. into a
 * OneDrive or git-synced folder) lets other machines share it.
 */
export function StashFolderCard() {
  const root = useStashRoot()
  const setRoot = useSetStashRoot()
  const info = root.data

  const change = async () => {
    const dir = await pickProjectFolder('New Stash folder')
    if (dir) setRoot.mutate(dir)
  }

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-semibold flex items-center gap-2">
          <FolderTree className="size-4" />
          Stash folder
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Each project gets a folder here with its brief, plan, progress, memory and requirement files. Every Claude
          account reads it at the start of a session, so they all share one knowledge base.
        </p>
        {!memoryAvailable ? (
          <p className="text-xs text-muted-foreground">Only available in the desktop app.</p>
        ) : root.isLoading ? (
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        ) : info ? (
          <>
            <div className="flex items-center gap-2 text-sm">
              <code className="truncate flex-1 rounded bg-muted px-2 py-1 text-xs" title={info.path}>
                {info.path}
              </code>
              <Button variant="outline" size="sm" onClick={() => revealFolder(info.path)} disabled={!info.projectCount}>
                <FolderOpen className="size-3.5" />
                Open
              </Button>
              <Button variant="outline" size="sm" onClick={change} disabled={setRoot.isPending}>
                {setRoot.isPending && <Loader2 className="size-3.5 animate-spin" />}
                Change…
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {info.projectCount} project folder{info.projectCount === 1 ? '' : 's'}
              {info.isDefault ? ' (default location)' : ''}. Changing it moves them to the folder you pick; choose a
              OneDrive, Dropbox or git-synced folder to share them with another machine.
            </p>
            {setRoot.error && <p className="text-xs text-destructive">{String(setRoot.error)}</p>}
          </>
        ) : (
          <p className="text-xs text-destructive">{String(root.error)}</p>
        )}
      </CardContent>
    </Card>
  )
}

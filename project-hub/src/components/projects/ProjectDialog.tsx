import { useEffect, useMemo, useState } from 'react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { FileText, FolderOpen, Paperclip, X } from 'lucide-react'
import { useCreateProject, useUpdateProject, type Project } from '@/hooks/useProjects'
import { useUiStore } from '@/stores/uiStore'
import { useCompanies } from '@/hooks/useCompanies'
import {
  fileLabel,
  memoryAvailable,
  pickProjectFolder,
  pickRequirementFiles,
  useSetupProjectMemory,
} from '@/hooks/useProjectMemory'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Form, FormControl, FormDescription, FormField, FormItem, FormLabel, FormMessage } from '@/components/ui/form'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { FillWithStasher } from '@/components/projects/FillWithStasher'

const COLORS = ['#6366f1', '#8b5cf6', '#ec4899', '#ef4444', '#f97316', '#eab308', '#22c55e', '#06b6d4']

function makeSchema(requireObjectives: boolean, requireCompany: boolean) {
  return z.object({
    company_id: requireCompany ? z.string().min(1, 'Choose a company') : z.string(),
    name: z.string().min(1, 'Required'),
    description: z.string().optional(),
    status: z.enum(['active', 'on_hold', 'completed', 'archived']),
    color: z.string(),
    objectives: requireObjectives ? z.string().trim().min(1, 'Describe what this project should achieve') : z.string(),
    success_criteria: z.string(),
    local_path: z.string(),
    repo_url: z.string(),
  })
}

type FormValues = z.infer<ReturnType<typeof makeSchema>>

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  project?: Project
  /** After a new project is created; `stashReady` = its Stash folder (brief, memory…) was written. */
  onCreated?: (project: Project, stashReady: boolean) => void
}

function defaults(project?: Project, companyId = ''): FormValues {
  return {
    company_id: project?.company_id ?? companyId,
    name: project?.name ?? '',
    description: project?.description ?? '',
    status: project?.status ?? 'active',
    color: project?.color ?? COLORS[0],
    objectives: project?.objectives ?? '',
    success_criteria: project?.success_criteria ?? '',
    local_path: project?.local_path ?? '',
    repo_url: project?.repo_url ?? '',
  }
}

export function ProjectDialog({ open, onOpenChange, project, onCreated }: Props) {
  const createProject = useCreateProject()
  const updateProject = useUpdateProject()
  const setupMemory = useSetupProjectMemory()
  // Set once the row exists, so a retry after a folder error updates instead
  // of inserting a duplicate project.
  const [created, setCreated] = useState<Project | null>(null)
  const [files, setFiles] = useState<string[]>([])
  const [setupError, setSetupError] = useState<string | null>(null)
  const [drafting, setDrafting] = useState(false)
  const existing = project ?? created
  const isEdit = !!project
  const activeCompanyId = useUiStore((s) => s.activeCompanyId)
  const { data: companies = [] } = useCompanies()
  // In "All companies" mode a new project needs an explicit company.
  const pickCompany = !project && !activeCompanyId
  const onlyCompany = companies.length === 1 ? companies[0].id : ''

  const schema = useMemo(() => makeSchema(!isEdit, pickCompany), [isEdit, pickCompany])
  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: defaults(project, onlyCompany),
  })

  useEffect(() => {
    if (open) {
      form.reset(defaults(project, onlyCompany))
      setFiles(project?.requirement_files ?? [])
      setCreated(null)
      setSetupError(null)
    }
  }, [open, project, form, onlyCompany])

  const chooseFolder = async () => {
    const dir = await pickProjectFolder()
    if (dir) form.setValue('local_path', dir, { shouldDirty: true })
  }

  const addFiles = async () => {
    const picked = await pickRequirementFiles()
    setFiles((cur) => [...cur, ...picked.filter((p) => !cur.includes(p))])
  }

  const onSubmit = async (values: FormValues) => {
    setSetupError(null)
    const path = values.local_path.trim()
    const row = {
      name: values.name,
      description: values.description || null,
      status: values.status,
      color: values.color,
      objectives: values.objectives.trim() || null,
      success_criteria: values.success_criteria.trim() || null,
      local_path: path || null,
      repo_url: values.repo_url.trim() || null,
    }

    let saved: Project
    if (existing) {
      await updateProject.mutateAsync({ id: existing.id, ...row })
      saved = { ...existing, ...row }
    } else {
      saved = await createProject.mutateAsync({ ...row, company_id: values.company_id || undefined })
      setCreated(saved)
    }

    // Every project gets its Stash folder (brief, plan, progress, memory,
    // requirement files); a code folder, if given, is linked to it.
    if (memoryAvailable) {
      try {
        const status = await setupMemory.mutateAsync({
          project: { id: saved.id, name: saved.name, local_path: path || null },
          brief: {
            objectives: row.objectives ?? '',
            successCriteria: row.success_criteria ?? '',
            requirementFiles: files,
          },
        })
        await updateProject.mutateAsync({ id: saved.id, requirement_files: status.requirementFiles })
      } catch (err) {
        setSetupError(String(err))
        return
      }
    }
    onOpenChange(false)
    if (!isEdit) onCreated?.(saved, memoryAvailable)
  }

  const selectedColor = form.watch('color')
  const codePath = form.watch('local_path')

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEdit ? 'Edit project' : 'New project'}</DialogTitle>
          {!isEdit && (
            <DialogDescription>
              Start with a brief: Claude reads it at the start of every session, on every account.
            </DialogDescription>
          )}
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            {pickCompany && !created && (
              <FormField
                control={form.control}
                name="company_id"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Company</FormLabel>
                    <Select value={field.value} onValueChange={field.onChange}>
                      <FormControl>
                        <SelectTrigger className="w-full">
                          <SelectValue placeholder="Choose a company">
                            {(v: string) => companies.find((c) => c.id === v)?.name ?? 'Choose a company'}
                          </SelectValue>
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {companies.map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            <span className="size-2 rounded-full" style={{ background: c.color }} />
                            {c.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {companies.length === 0 && (
                      <FormDescription>Create a company first, from the workspace menu in the sidebar.</FormDescription>
                    )}
                    <FormMessage />
                  </FormItem>
                )}
              />
            )}
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Name</FormLabel>
                  <FormControl>
                    <Input placeholder="e.g. Website Redesign" autoFocus {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="description"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Description</FormLabel>
                  <FormControl>
                    <Textarea placeholder="Optional overview…" className="resize-none" rows={2} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <div className="grid grid-cols-2 gap-4">
              <FormField
                control={form.control}
                name="status"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Status</FormLabel>
                    <Select value={field.value} onValueChange={field.onChange}>
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue>
                            {(v: string) =>
                              ({ active: 'Active', on_hold: 'On Hold', completed: 'Completed', archived: 'Archived' })[
                                v
                              ] ?? v
                            }
                          </SelectValue>
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="active">Active</SelectItem>
                        <SelectItem value="on_hold">On Hold</SelectItem>
                        <SelectItem value="completed">Completed</SelectItem>
                        <SelectItem value="archived">Archived</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="color"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>Color</FormLabel>
                    <FormControl>
                      <div className="flex gap-1.5 flex-wrap pt-1">
                        {COLORS.map((c) => (
                          <button
                            key={c}
                            type="button"
                            onClick={() => field.onChange(c)}
                            className="size-6 rounded-full border-2 transition-transform hover:scale-110"
                            style={{
                              background: c,
                              borderColor: selectedColor === c ? 'white' : 'transparent',
                              outline: selectedColor === c ? `2px solid ${c}` : 'none',
                            }}
                          />
                        ))}
                      </div>
                    </FormControl>
                  </FormItem>
                )}
              />
            </div>

            <Separator />
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-medium">Project brief</h3>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Shared with every Claude account working in the project folder.
                </p>
              </div>
              {memoryAvailable && (
                <FillWithStasher
                  current={() => {
                    const v = form.getValues()
                    return {
                      name: v.name,
                      codePath: v.local_path,
                      objectives: v.objectives,
                      successCriteria: v.success_criteria,
                    }
                  }}
                  projectId={existing?.id ?? null}
                  files={files}
                  hasCode={!!codePath.trim()}
                  onBusy={setDrafting}
                  onFill={(d) => {
                    const opts = { shouldDirty: true, shouldValidate: true }
                    if (d.objectives) form.setValue('objectives', d.objectives, opts)
                    if (d.successCriteria) form.setValue('success_criteria', d.successCriteria, opts)
                  }}
                />
              )}
            </div>

            <FormField
              control={form.control}
              name="objectives"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Objectives</FormLabel>
                  <FormControl>
                    <Textarea placeholder="What are we building, and why?" className="resize-y" rows={3} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="success_criteria"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>What success looks like</FormLabel>
                  <FormControl>
                    <Textarea
                      placeholder="Deliverables, acceptance criteria, constraints…"
                      className="resize-y"
                      rows={3}
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />

            <FormField
              control={form.control}
              name="repo_url"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>Repository URL</FormLabel>
                  <FormControl>
                    <Input placeholder="https://github.com/owner/repo" {...field} />
                  </FormControl>
                  <FormDescription>
                    Claude sessions in a clone of this repo pick up the project automatically.
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />

            {memoryAvailable ? (
              <>
                <FormField
                  control={form.control}
                  name="local_path"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>Code folder (optional)</FormLabel>
                      <div className="flex gap-2">
                        <FormControl>
                          <Input placeholder="C:\path\to\project" {...field} />
                        </FormControl>
                        <Button type="button" variant="outline" onClick={chooseFolder}>
                          <FolderOpen className="size-4" />
                          Browse
                        </Button>
                      </div>
                      <FormDescription>
                        The brief, plan, progress and memory live in this project's Stash folder (<code>~/Stash</code>).
                        If the project has code, pick its folder: Claude sessions there then load them automatically
                        (StashHub adds a link and the hooks to <code>.claude/settings.json</code>).
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium">Requirement files</span>
                    <Button type="button" variant="outline" size="sm" onClick={addFiles}>
                      <Paperclip className="size-3.5" />
                      Attach
                    </Button>
                  </div>
                  {files.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      Specs, PRDs, designs… Copied into the project's Stash folder so Claude can read them.
                    </p>
                  ) : (
                    <ul className="space-y-1">
                      {files.map((f) => (
                        <li key={f} className="flex items-center gap-2 rounded-md border px-2 py-1 text-sm" title={f}>
                          <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                          <span className="truncate flex-1">{fileLabel(f)}</span>
                          <button
                            type="button"
                            className="text-muted-foreground hover:text-foreground"
                            onClick={() => setFiles((cur) => cur.filter((x) => x !== f))}
                            aria-label={`Remove ${fileLabel(f)}`}
                          >
                            <X className="size-3.5" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </>
            ) : (
              <p className="text-xs text-muted-foreground">
                The Stash folder, code folder and requirement files are only available in the desktop app.
              </p>
            )}

            {setupError && (
              <p className="text-sm text-destructive">
                Project saved, but its Stash folder could not be set up: {setupError}
              </p>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={form.formState.isSubmitting || drafting}>
                {isEdit || created ? 'Save' : 'Create'}
              </Button>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}

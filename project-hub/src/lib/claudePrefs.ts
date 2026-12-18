// The permission mode Claude sessions start in. Every new chat and terminal
// starts in Auto, so Claude edits files without asking (the user's request);
// passing it explicitly matters because only the main account's own settings
// default to Auto. A mode the user picks applies to that session only (kept on
// the session through Continue and chat ⇄ terminal switches), never to new ones.

/** The modes StashHub offers. Claude Code reports "Ask first" back as `default`. */
export const PERMISSION_MODES = ['manual', 'acceptEdits', 'plan', 'auto'] as const

export const DEFAULT_PERMISSION_MODE = 'auto'

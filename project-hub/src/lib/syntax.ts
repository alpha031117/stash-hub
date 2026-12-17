// A small, dependency-free syntax colourer for the Changes panel: comments,
// strings, numbers, keywords, types, function names and PHP-style $variables,
// good enough to read a diff (the user's reference shows coloured code). One
// line at a time; a block comment left open carries over to the next line.
// Pure: no React.

export type TokenKind = 'plain' | 'kw' | 'str' | 'com' | 'num' | 'fn' | 'type' | 'var' | 'tag'
export type Token = { text: string; kind: TokenKind }
export type Lang = 'c' | 'hash' | 'markup' | 'plain'
/** Carried between lines: inside a block comment ending with `end`. */
export type LineState = { end: string } | null

const KEYWORDS = new Set(
  (
    'abstract as async await break case catch class const continue crate def default defer del delete do elif else ' +
    'enum export extends false final finally fn for foreach from func function go if impl implements import in ' +
    'instanceof interface is let loop match mod module mut namespace new nil none null of override package pass ' +
    'private protected pub public raise readonly ref return self Self static struct super switch this throw throws ' +
    'trait true try type typeof undefined unsafe use var void where while with yield echo require include fun val ' +
    'string number boolean bool int float double char long short byte any unknown never object array mixed ' +
    'callable iterable usize isize u8 u16 u32 u64 i8 i16 i32 i64 f32 f64 str True False None and or not lambda ' +
    'elseif endif endforeach then fi esac done'
  ).split(' '),
)

const EXT: Record<string, Lang> = {
  ts: 'c',
  tsx: 'c',
  js: 'c',
  jsx: 'c',
  mjs: 'c',
  cjs: 'c',
  rs: 'c',
  go: 'c',
  java: 'c',
  kt: 'c',
  swift: 'c',
  c: 'c',
  h: 'c',
  cc: 'c',
  cpp: 'c',
  hpp: 'c',
  cs: 'c',
  php: 'c',
  css: 'c',
  scss: 'c',
  less: 'c',
  json: 'c',
  dart: 'c',
  scala: 'c',
  sql: 'c',
  vue: 'c',
  svelte: 'c',
  py: 'hash',
  rb: 'hash',
  sh: 'hash',
  bash: 'hash',
  zsh: 'hash',
  ps1: 'hash',
  yml: 'hash',
  yaml: 'hash',
  toml: 'hash',
  ini: 'hash',
  env: 'hash',
  r: 'hash',
  pl: 'hash',
  dockerfile: 'hash',
  makefile: 'hash',
  html: 'markup',
  htm: 'markup',
  xml: 'markup',
  svg: 'markup',
  md: 'markup',
  mdx: 'markup',
}

export function langOf(path: string): Lang {
  const name = path.split(/[\\/]/).pop()?.toLowerCase() ?? ''
  const ext = name.includes('.') ? name.split('.').pop()! : name
  return EXT[ext] ?? 'plain'
}

/** Colours one line; returns its tokens and the state for the next line. */
export function tokenize(line: string, lang: Lang, state: LineState): { tokens: Token[]; state: LineState } {
  if (lang === 'plain') return { tokens: [{ text: line, kind: 'plain' }], state: null }
  const tokens: Token[] = []
  const push = (text: string, kind: TokenKind) => {
    if (!text) return
    const last = tokens[tokens.length - 1]
    if (last && last.kind === kind) last.text += text
    else tokens.push({ text, kind })
  }
  let i = 0
  // Still inside a block comment from an earlier line.
  if (state) {
    const end = line.indexOf(state.end)
    if (end < 0) return { tokens: [{ text: line, kind: 'com' }], state }
    push(line.slice(0, end + state.end.length), 'com')
    i = end + state.end.length
    state = null
  }
  while (i < line.length) {
    const rest = line.slice(i)
    const c = line[i]
    // Comments.
    const block =
      lang === 'c' ? '/*' : lang === 'markup' ? '<!--' : lang === 'hash' && rest.startsWith('"""') ? '"""' : null
    if (block && rest.startsWith(block)) {
      const close = block === '/*' ? '*/' : block === '<!--' ? '-->' : '"""'
      const end = line.indexOf(close, i + block.length)
      if (end < 0) {
        push(rest, 'com')
        return { tokens, state: { end: close } }
      }
      push(line.slice(i, end + close.length), 'com')
      i = end + close.length
      continue
    }
    if ((lang === 'c' && rest.startsWith('//')) || (lang === 'hash' && c === '#')) {
      push(rest, 'com')
      break
    }
    // Markup tags.
    if (lang === 'markup' && c === '<') {
      const m = /^<\/?[A-Za-z][\w:-]*/.exec(rest)
      if (m) {
        push(m[0], 'tag')
        i += m[0].length
        continue
      }
    }
    // Strings.
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1
      while (j < line.length && line[j] !== c) j += line[j] === '\\' ? 2 : 1
      push(line.slice(i, Math.min(j + 1, line.length)), 'str')
      i = j + 1
      continue
    }
    // Numbers.
    const num = /^(0x[\da-fA-F_]+|\d[\d_]*(\.\d+)?([eE][+-]?\d+)?)\b/.exec(rest)
    if (num && !/\w/.test(line[i - 1] ?? '')) {
      push(num[0], 'num')
      i += num[0].length
      continue
    }
    // $variables (PHP, shell).
    const v = /^\$[A-Za-z_]\w*/.exec(rest)
    if (v) {
      push(v[0], 'var')
      i += v[0].length
      continue
    }
    // Words.
    const w = /^[A-Za-z_]\w*/.exec(rest)
    if (w) {
      const word = w[0]
      const after = line.slice(i + word.length).trimStart()
      const kind: TokenKind = KEYWORDS.has(word)
        ? 'kw'
        : after.startsWith('(')
          ? 'fn'
          : /^[A-Z][a-z]/.test(word)
            ? 'type'
            : 'plain'
      push(word, kind)
      i += word.length
      continue
    }
    push(c, 'plain')
    i++
  }
  return { tokens, state }
}

/** Tokens for every line of a file section, carrying block-comment state through. */
export function tokenizeLines(lines: string[], lang: Lang): Token[][] {
  let state: LineState = null
  return lines.map((l) => {
    const r = tokenize(l, lang, state)
    state = r.state
    return r.tokens
  })
}

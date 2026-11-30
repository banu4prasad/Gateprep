import { Children, Fragment, memo, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { getCachedKatex, loadKatex } from './katexLoader'
import type { KatexModule } from './katexLoader'

// ── Table detection ──────────────────────────────────────────────
// Require 3+ pipes (2+ columns) so |x| (absolute value) never matches
const TABLE_LINE = /^\|.+\|.+\|$/
const SEPARATOR_ROW = /^\|[-| :]+\|$/
// Multiline anchors: only match whole lines starting/ending with |, not mid-line |x|
const BLOCK_SPLIT = /((?:^\|.+\|.+\|[ \t]*$\n?)+)/gm

function isTableBlock(text: string): boolean {
  const lines = text.trim().split('\n').map(l => l.trim())
  // A real table MUST have a separator row (e.g. |---|---|)
  const hasSeparator = lines.some(l => SEPARATOR_ROW.test(l))
  if (!hasSeparator) return false
  // And at least one data row with 2+ columns
  return lines.some(l => TABLE_LINE.test(l) && !SEPARATOR_ROW.test(l))
}

function isEscapedPipeAt(str: string, i: number): boolean {
  return str[i] === '\\' && i + 1 < str.length && str[i + 1] === '|'
}

function matchMathSpanEnd(str: string, start: number): number | null {
  let delimiter: string
  if (str.startsWith('$$', start)) {
    delimiter = '$$'
  } else if (str[start] === '$') {
    delimiter = '$'
  } else if (str.startsWith('\\(', start)) {
    delimiter = '\\)'
  } else if (str.startsWith('\\[', start)) {
    delimiter = '\\]'
  } else {
    return null
  }

  for (let i = start + (delimiter === '$' ? 1 : 2); i < str.length; i++) {
    if (delimiter === '\\)' && str.startsWith('\\)', i)) return i + 2
    if (delimiter === '\\]' && str.startsWith('\\]', i)) return i + 2
    if (str[i] === '\\') {
      i++
      continue
    }
    if (delimiter === '$' && str[i] === '$') {
      if (/\s/.test(str[i - 1])) continue
      return i + 1
    }
    if (delimiter === '$$' && str.startsWith('$$', i)) {
      return i + 2
    }
  }
  return null
}

function tokenizeRowCells(inner: string): string[] {
  const cells: string[] = []
  let current = ''
  for (let i = 0; i < inner.length; i++) {
    const mathEnd = matchMathSpanEnd(inner, i)
    if (mathEnd !== null) {
      current += inner.slice(i, mathEnd)
      i = mathEnd - 1
      continue
    }
    if (isEscapedPipeAt(inner, i)) {
      current += '|'
      i++
    } else if (inner[i] === '\\' && i + 1 < inner.length) {
      current += inner[i] + inner[i + 1]
      i++
    } else if (inner[i] === '|') {
      cells.push(current.trim())
      current = ''
    } else {
      current += inner[i]
    }
  }
  cells.push(current.trim())
  return cells
}

function mergeExcessCells(cells: string[], expectedCols: number): string[] {
  const extraCount = cells.length - expectedCols
  const merged: string[] = []
  for (let i = 0; i < cells.length; i++) {
    if (i > 0 && i <= extraCount) {
      merged[merged.length - 1] += ' | ' + cells[i]
    } else {
      merged.push(cells[i])
    }
  }
  return merged
}

/** Split a row on unescaped | outside math spans, respecting \| as a literal pipe. */
function splitTableCells(row: string, expectedCols: number | null): string[] {
  const inner = row.slice(1, -1) // strip leading/trailing |
  const cells = tokenizeRowCells(inner)

  if (expectedCols && cells.length > expectedCols) {
    return mergeExcessCells(cells, expectedCols)
  }

  return cells
}

function parseTable(text: string, keyPrefix: string): React.ReactElement {
  const allRows = text.trim().split('\n').map(l => l.trim()).filter(l => TABLE_LINE.test(l))

  // Detect column count from the separator row (e.g. |---|---|)
  const sepRow = allRows.find(r => SEPARATOR_ROW.test(r))
  const expectedCols = sepRow ? sepRow.slice(1, -1).split('|').length : null

  const [headerRow, ...bodyRows] = allRows.filter(l => !SEPARATOR_ROW.test(l))

  return (
    <div className="overflow-x-auto my-3">
      <table className="math-table">
        {headerRow && (
          <thead>
            <tr>
              {splitTableCells(headerRow, expectedCols).map((cell, j) => (
                <th key={j} scope="col" className="math-table-cell">
                  {renderMathSegment(cell, `${keyPrefix}th${j}-`)}
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {bodyRows.map((row, i) => (
            <tr key={i} className={i % 2 === 1 ? 'math-table-row-alt' : ''}>
              {splitTableCells(row, expectedCols).map((cell, j) => (
                <td key={j} className="math-table-cell">
                  {renderMathSegment(cell, `${keyPrefix}td${i}-${j}-`)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ── Math patterns ────────────────────────────────────────────────
const MATH_FUNCTIONS_STR = "sqrt|frac|sum|int|log|ln|sin|cos|tan|sec|csc|cot|arcsin|arccos|arctan|sinh|cosh|tanh|exp|lim|max|min|det";
const GREEK_LETTERS_STR = "alpha|beta|gamma|theta|Theta|pi|infty|Omega";

const MATH_PATTERN = /(\$\$[\s\S]+?\$\$|\$[^$]+\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\])/g
const LEGACY_MATH_PATTERN = new RegExp(
  `(\\\\(?:${MATH_FUNCTIONS_STR}|${GREEK_LETTERS_STR})(?:[\\^_]\\s*(?:\\{[^{}]*\\}|[A-Za-z0-9]+))*(?:\\s*(?:\\{[^{}]*\\}|\\([^()]*\\)|[A-Za-z0-9]+))*|` +
  `\\\\?(?:Theta|Omega)\\s*\\([^()]+\\)|` +
  `\\bO\\s*\\([^()]+\\)|` +
  `\\b(?:${MATH_FUNCTIONS_STR})\\s*(?:[\\^_]\\s*(?:\\{[^{}]*\\}|[A-Za-z0-9]+))*\\s*\\([^()]+\\)|` +
  `\\b[A-Za-z0-9]+\\^(?:\\{[^{}]+\\}|\\([^()]+\\)|[A-Za-z0-9]+)(?:\\s*[-+]\\s*\\d+)?|` +
  `\\b(?:[A-Za-z]\\s+)?(?:log|ln)(?:\\s*\\^\\s*(?:\\{[^{}]+\\}|\\([^()]+\\)|[A-Za-z0-9]+))?\\s+[A-Za-z]\\b)`,
  "g"
);
const RAW_LATEX_HINT = new RegExp(
  `\\\\(${MATH_FUNCTIONS_STR}|${GREEK_LETTERS_STR})|\\\\?(Theta|Omega)\\s*\\(|\\bO\\s*\\(|[^\\s][\\^_]\\{?[\\w\\d]+|\\b(?:[A-Za-z]\\s+)?(?:log|ln)(?:\\s*\\^\\s*[\\w\\d]+)?\\s+[A-Za-z]\\b`
);

const MATH_WORDS = new Set([
  'O', 'o', 'n', 'h', 'm', 'k', 'x', 'y', 'z',
  'log', 'ln', 'sin', 'cos', 'tan', 'sec', 'csc', 'cot', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh', 'exp', 'lim', 'max', 'min', 'det',
  'sqrt', 'frac', 'sum', 'int',
  'Theta', 'theta', 'Omega',
  'alpha', 'beta', 'gamma', 'pi', 'infty',
])

const TEXT_MODE_COMMANDS = new Set([
  'text',
  'mathrm',
  'textbf',
  'textit',
  'texttt',
  'textsf',
  'textrm',
  'mbox',
  'operatorname',
])

function findMatchingBraceEnd(str: string, openBraceIdx: number): number {
  let depth = 0
  for (let i = openBraceIdx; i < str.length; i++) {
    if (str[i] === '\\') {
      i++
      continue
    }
    if (str[i] === '{') {
      depth++
    } else if (str[i] === '}') {
      depth--
      if (depth === 0) return i + 1
    }
  }
  return str.length
}

function normalizeMathSegment(segment: string): string {
  return segment
    .replace(/(^|[^\\])\blog~/g, '$1\\log ')
    .replace(/\^\(([^()]+)\)/g, '^{$1}')
    .replace(/(^|[^\\])\b(log|ln|sin|cos|tan|sec|csc|cot|arcsin|arccos|arctan|sinh|cosh|tanh|exp|lim|max|min|det)\b/g, '$1\\$2')
    .replace(/(^|[^\\])\bTheta\b/g, '$1\\Theta')
    .replace(/(^|[^\\])\bOmega\b/g, '$1\\Omega')
}

function normalizeMathBody(body: string): string {
  let result = ''
  let lastIndex = 0

  for (let i = 0; i < body.length; i++) {
    if (body[i] !== '\\') continue
    if (i + 1 < body.length && !/[A-Za-z]/.test(body[i + 1])) {
      i++
      continue
    }

    let cmdEnd = i + 1
    while (cmdEnd < body.length && /[A-Za-z]/.test(body[cmdEnd])) {
      cmdEnd++
    }
    const cmdName = body.slice(i + 1, cmdEnd)
    if (!TEXT_MODE_COMMANDS.has(cmdName)) {
      i = cmdEnd - 1
      continue
    }

    let braceIdx = cmdEnd
    while (braceIdx < body.length && (body[braceIdx] === ' ' || body[braceIdx] === '\t')) {
      braceIdx++
    }
    if (braceIdx >= body.length || body[braceIdx] !== '{') {
      i = cmdEnd - 1
      continue
    }

    const blockEnd = findMatchingBraceEnd(body, braceIdx)
    result += normalizeMathSegment(body.slice(lastIndex, i))
    result += body.slice(i, blockEnd)
    lastIndex = blockEnd
    i = blockEnd - 1
  }

  result += normalizeMathSegment(body.slice(lastIndex))
  return result
}

function normalizeMath(math: string): string {
  const stripped = math
    .replace(/^\\\(/, '')
    .replace(/\\\)$/, '')
    .replace(/^\\\[/, '')
    .replace(/\\\]$/, '')
    .replace(/^\$\$/, '')
    .replace(/\$\$$/, '')
    .replace(/^\$/, '')
    .replace(/\$$/, '')

  return normalizeMathBody(stripped)
}

function mathAriaLabel(math: string): string {
  const label = normalizeMath(math)
    .replace(/\\frac/g, ' fraction ')
    .replace(/\\sqrt/g, ' square root ')
    .replace(/\\sum/g, ' summation ')
    .replace(/\\int/g, ' integral ')
    .replace(/\\log/g, ' log ')
    .replace(/\\ln/g, ' natural log ')
    .replace(/\\sin/g, ' sine ')
    .replace(/\\cos/g, ' cosine ')
    .replace(/\\tan/g, ' tangent ')
    .replace(/\\Theta/g, ' Theta ')
    .replace(/\\Omega/g, ' Omega ')
    .replace(/\\alpha/g, ' alpha ')
    .replace(/\\beta/g, ' beta ')
    .replace(/\\gamma/g, ' gamma ')
    .replace(/\\theta/g, ' theta ')
    .replace(/\\pi/g, ' pi ')
    .replace(/\\infty/g, ' infinity ')
    .replace(/\^/g, ' to the power of ')
    .replace(/_/g, ' subscript ')
    .replace(/\\/g, ' ')
    .replace(/[{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

  return `Math expression: ${label}`
}

function isStandaloneMath(text: string): boolean {
  const trimmed = text.trim()
  if (!RAW_LATEX_HINT.test(trimmed)) return false

  // Strip LaTeX commands (e.g., \to, \infty, \text) so their names don't trigger the plain-text word check
  const textWithoutCommands = trimmed.replace(/\\[A-Za-z]+/g, '')
  
  const words = textWithoutCommands.match(/[A-Za-z]+/g) || []
  if (words.some(word => word.length > 1 && !MATH_WORDS.has(word))) {
    return false
  }

  return true
}

interface MathPart {
  type: 'text' | 'math'
  value: string
}

function splitLegacyMath(text: string): MathPart[] {
  const parts: MathPart[] = []
  let lastIndex = 0

  for (const match of text.matchAll(LEGACY_MATH_PATTERN)) {
    const value = match[0]
    const index = match.index ?? 0

    if (index > lastIndex) {
      parts.push({ type: 'text', value: text.slice(lastIndex, index) })
    }

    parts.push({ type: 'math', value })
    lastIndex = index + value.length
  }

  if (lastIndex < text.length) {
    parts.push({ type: 'text', value: text.slice(lastIndex) })
  }

  return parts
}

function renderKatexHtml(katex: KatexModule, math: string, displayMode: boolean): string {
  return katex.renderToString(normalizeMath(math), {
    displayMode,
    throwOnError: false,
    errorColor: 'var(--destructive)',
  })
}

function useKatexHtml(math: string, displayMode: boolean): {
  html: string | null
  failed: boolean
  ariaLabel: string
} {
  const ariaLabel = mathAriaLabel(math)
  const [katex, setKatex] = useState<KatexModule | null>(() => getCachedKatex())
  const [loadFailed, setLoadFailed] = useState(false)

  useEffect(() => {
    if (katex) return
    let cancelled = false
    loadKatex()
      .then((mod) => {
        if (!cancelled) {
          setLoadFailed(false)
          setKatex(() => mod)
        }
      })
      .catch((err: unknown) => {
        console.error('KaTeX load error:', err, 'Original:', math)
        if (!cancelled) setLoadFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [katex, math])

  const rendered = useMemo(() => {
    if (!katex) return { html: null, renderFailed: false }
    try {
      return { html: renderKatexHtml(katex, math, displayMode), renderFailed: false }
    } catch (err: unknown) {
      console.error('KaTeX render error:', err, 'Original:', math)
      return { html: null, renderFailed: true }
    }
  }, [katex, math, displayMode])

  return {
    html: rendered.html,
    failed: loadFailed || rendered.renderFailed,
    ariaLabel,
  }
}

function SafeInlineMath({ math }: { math: string }): React.ReactElement {
  const { html, failed, ariaLabel } = useKatexHtml(math, false)
  if (html !== null) {
    return <span role="math" aria-label={ariaLabel} className="inline-math" dangerouslySetInnerHTML={{ __html: html }} />
  }
  return <span role="math" aria-label={ariaLabel} className="inline-math">{failed ? math : null}</span>
}

function SafeBlockMath({ math }: { math: string }): React.ReactElement {
  const { html, failed, ariaLabel } = useKatexHtml(math, true)
  if (html !== null) {
    return <div role="math" aria-label={ariaLabel} className="block-math my-4 flex justify-center" dangerouslySetInnerHTML={{ __html: html }} />
  }
  return <div role="math" aria-label={ariaLabel} className="block-math my-4 flex justify-center">{failed ? math : null}</div>
}

function getMathPartKind(part: string): 'block' | 'inline' | 'text' {
  if (part.startsWith('$$') || part.startsWith('\\[')) return 'block'
  if (part.startsWith('$') || part.startsWith('\\(')) return 'inline'
  return 'text'
}

const FENCE = /```[^\r\n]*\r?\n([\s\S]*?)```/g
const BOLD = /(?<![*\w])\*\*(?![\s*])([^*\n]+?)(?<!\s)\*\*(?![*\w])/g

interface FencePart {
  code: boolean
  value: string
}

function pushText(parts: FencePart[], value: string): void {
  const trimmed = value.replace(/^\r?\n/, '').replace(/\r?\n$/, '')
  if (trimmed) parts.push({ code: false, value: trimmed })
}

function splitFences(text: string): FencePart[] {
  const parts: FencePart[] = []
  let last = 0
  for (const match of text.matchAll(FENCE)) {
    const idx = match.index ?? 0
    if (idx > last) pushText(parts, text.slice(last, idx))
    parts.push({ code: true, value: match[1].replace(/\r?\n$/, '') })
    last = idx + match[0].length
  }
  if (last < text.length) pushText(parts, text.slice(last))
  return parts
}

function renderBold(text: string, keyPrefix: string): ReactNode {
  if (!text.includes('**')) return text
  const out: ReactNode[] = []
  let last = 0
  for (const match of text.matchAll(BOLD)) {
    const idx = match.index ?? 0
    if (idx > last) out.push(text.slice(last, idx))
    out.push(<strong key={`${keyPrefix}b${idx}`}>{match[1]}</strong>)
    last = idx + match[0].length
  }
  if (last === 0) return text
  if (last < text.length) out.push(text.slice(last))
  return <>{out}</>
}

function renderLegacyMathText(text: string, keyPrefix: string): ReactNode {
  if (isStandaloneMath(text)) {
    return <SafeInlineMath math={text} />
  }

  const legacyParts = splitLegacyMath(text)
  const hasLegacyMath = legacyParts.some(part => part.type === 'math')

  if (!hasLegacyMath) {
    return <>{renderBold(text, keyPrefix)}</>
  }

  return (
    <>
      {legacyParts.map((part, index) =>
        part.type === 'math'
          ? <SafeInlineMath key={`${keyPrefix}l${index}`} math={part.value} />
          : <Fragment key={`${keyPrefix}l${index}`}>{renderBold(part.value, `${keyPrefix}l${index}-`)}</Fragment>
      )}
    </>
  )
}

function renderExplicitMathParts(text: string, keyPrefix: string): ReactNode {
  const parts = text.split(MATH_PATTERN)

  return (
    <>
      {parts.map((part, index) => {
        if (!part) return null

        switch (getMathPartKind(part)) {
          case 'block':
            return <SafeBlockMath key={`${keyPrefix}m${index}`} math={part} />
          case 'inline':
            return <SafeInlineMath key={`${keyPrefix}m${index}`} math={part} />
          default:
            return <Fragment key={`${keyPrefix}m${index}`}>{renderBold(part, `${keyPrefix}m${index}-`)}</Fragment>
        }
      })}
    </>
  )
}

function renderMathSegment(text: string, keyPrefix = ''): ReactNode {
  const hasExplicitMath = text.search(MATH_PATTERN) !== -1
  return hasExplicitMath
    ? renderExplicitMathParts(text, keyPrefix)
    : renderLegacyMathText(text, keyPrefix)
}

function renderPlain(text: string, keyPrefix: string): ReactNode {
  if (!text) return null

  // Split on table blocks first, then parse math in non-table segments
  const segments = text.split(BLOCK_SPLIT)

  const hasTable = segments.some(seg => isTableBlock(seg))

  if (!hasTable) {
    return renderMathSegment(text, keyPrefix)
  }

  return (
    <>
      {segments.map((seg, i) =>
        isTableBlock(seg)
          ? <Fragment key={`${keyPrefix}${i}`}>{parseTable(seg, `${keyPrefix}t${i}-`)}</Fragment>
          : <Fragment key={`${keyPrefix}${i}`}>{renderMathSegment(seg, `${keyPrefix}s${i}`)}</Fragment>
      )}
    </>
  )
}

const MathText = memo(function MathText({ children }: { children?: ReactNode }): ReactNode {
  const text = Children.toArray(children)
    .filter((child): child is string | number => typeof child === 'string' || typeof child === 'number')
    .join('')

  if (!text.trim()) return null

  if (!text.includes('```')) {
    return renderPlain(text, '')
  }

  return (
    <>
      {splitFences(text).map((part, i) =>
        part.code
          ? <pre key={i} className="code-block"><code>{part.value}</code></pre>
          : <Fragment key={i}>{renderPlain(part.value, `f${i}-`)}</Fragment>
      )}
    </>
  )
})

export default MathText;

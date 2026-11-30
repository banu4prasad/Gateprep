import { cleanup, render, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import MathText from './MathText'
import { preloadKatex } from './katexLoader'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('MathText', () => {
  it('renders math inside table cells, splits thead/tbody, wraps in overflow-x-auto, and stripes tbody rows', async () => {
    const markdownTable = [
      '| Algorithm | Time | Space |',
      '|---|---|---|',
      '| Merge Sort | $O(n \\log n)$ | $O(n)$ |',
      '| Binary Search | $O(\\log n)$ | 2^n |',
      '| Linear Scan | $\\Theta(n)$ | $O(1)$ |',
    ].join('\n')

    const { container } = render(<MathText>{markdownTable}</MathText>)

    const table = container.querySelector('table.math-table')
    expect(table).toBeInTheDocument()
    expect(table?.parentElement).toHaveClass('overflow-x-auto')

    const thead = table?.querySelector('thead')
    const tbody = table?.querySelector('tbody')
    expect(thead).toBeInTheDocument()
    expect(tbody).toBeInTheDocument()

    const headerRows = thead?.querySelectorAll('tr') ?? []
    expect(headerRows).toHaveLength(1)
    expect(headerRows[0]).not.toHaveClass('math-table-row-alt')

    const headerCells = thead?.querySelectorAll('th') ?? []
    expect(headerCells).toHaveLength(3)
    expect(headerCells[0]).toHaveAttribute('scope', 'col')

    const bodyRows = tbody?.querySelectorAll('tr') ?? []
    expect(bodyRows).toHaveLength(3)
    expect(bodyRows[0]).not.toHaveClass('math-table-row-alt')
    expect(bodyRows[1]).toHaveClass('math-table-row-alt')
    expect(bodyRows[2]).not.toHaveClass('math-table-row-alt')

    await waitFor(() => {
      expect(bodyRows[0].querySelectorAll('.katex')).toHaveLength(2)
    })
    expect(bodyRows[0].textContent).not.toContain('$O(n \\log n)$')
    expect(bodyRows[1].querySelectorAll('.katex')).toHaveLength(2)
    expect(bodyRows[2].querySelectorAll('.katex')).toHaveLength(2)
  })

  it('keeps pipes inside inline and display math from splitting table columns', async () => {
    const tableWithMathPipes = [
      '| Case | Abs | Probability |',
      '|---|---|---|',
      '| Cond | $|x|$ | $P(A|B)$ |',
      '| Norm | $\\|v\\|$ | \\(P(C|D)\\) |',
    ].join('\n')

    const { container } = render(<MathText>{tableWithMathPipes}</MathText>)

    const bodyRows = container.querySelectorAll('tbody tr')
    expect(bodyRows).toHaveLength(2)

    const firstRowCells = bodyRows[0].querySelectorAll('td')
    expect(firstRowCells).toHaveLength(3)
    expect(firstRowCells[0]).toHaveTextContent('Cond')

    const secondRowCells = bodyRows[1].querySelectorAll('td')
    expect(secondRowCells).toHaveLength(3)
    expect(secondRowCells[0]).toHaveTextContent('Norm')

    await waitFor(() => {
      expect(firstRowCells[1].querySelector('.katex')).toBeInTheDocument()
      expect(firstRowCells[2].querySelector('.katex')).toBeInTheDocument()
      expect(secondRowCells[1].querySelector('.katex')).toBeInTheDocument()
      expect(secondRowCells[2].querySelector('.katex')).toBeInTheDocument()
    })

    expect(firstRowCells[2].querySelector('[role="math"]')).toHaveAttribute(
      'aria-label',
      expect.stringContaining('P(A|B)')
    )
    expect(firstRowCells[0]).not.toHaveTextContent('|')
  })

  it('handles escaped pipes outside math and unclosed dollars without swallowing table columns', () => {
    const tableWithEdgePipes = [
      '| Expr | Note |',
      '|---|---|',
      '| a \\| b | Cost $5 |',
    ].join('\n')

    const { container } = render(<MathText>{tableWithEdgePipes}</MathText>)
    const cells = container.querySelectorAll('tbody td')
    expect(cells).toHaveLength(2)
    expect(cells[0]).toHaveTextContent('a | b')
    expect(cells[1]).toHaveTextContent('Cost $5')
  })

  it('keeps currency cells with leading dollar signs separate instead of merging across pipes', () => {
    const currencyTable = [
      '| Item A | Item B |',
      '|---|---|',
      '| $5 | $10 |',
    ].join('\n')

    const { container } = render(<MathText>{currencyTable}</MathText>)
    const cells = container.querySelectorAll('tbody td')
    expect(cells).toHaveLength(2)
    expect(cells[0]).toHaveTextContent('$5')
    expect(cells[1]).toHaveTextContent('$10')
  })

  it('renders fenced code blocks as <pre><code> without applying math or bold parsing inside', async () => {
    const stem = [
      'Trace $O(n)$:',
      '```c',
      'int x = log(i);',
      'int y = a^b;',
      'int **p = NULL;',
      '```',
      'Then $2^n$.',
    ].join('\n')

    const { container } = render(<MathText>{stem}</MathText>)

    const pre = container.querySelector('pre.code-block')
    expect(pre).toBeInTheDocument()
    const code = pre?.querySelector('code')
    expect(code).toBeInTheDocument()
    expect(code?.textContent).toBe('int x = log(i);\nint y = a^b;\nint **p = NULL;')
    expect(pre?.querySelector('.inline-math')).not.toBeInTheDocument()
    expect(pre?.querySelector('[role="math"]')).not.toBeInTheDocument()
    expect(pre?.querySelector('strong')).not.toBeInTheDocument()

    await waitFor(() => {
      expect(container.querySelectorAll('.katex')).toHaveLength(2)
    })

    const adjacent = render(
      <MathText>{'Intro:\n```c\nint a = 1;\n```\nWhat is the time complexity?'}</MathText>
    )
    const adjacentPre = adjacent.container.querySelector('pre.code-block')
    expect(adjacentPre?.previousSibling?.textContent).toBe('Intro:')
    expect(adjacentPre?.nextSibling?.textContent).toBe('What is the time complexity?')

    const unclosed = '```c\nint keep = 1;'
    const unclosedView = render(<MathText>{unclosed}</MathText>)
    expect(unclosedView.container.querySelector('pre.code-block')).not.toBeInTheDocument()
    expect(unclosedView.container).toHaveTextContent('```c int keep = 1;', { normalizeWhitespace: true })
  })

  it('renders safe **bold** phrases without bolding C pointer syntax or math', async () => {
    const { container, rerender } = render(
      <MathText>{'**Total** and **IP Address:** with $O(n)$'}</MathText>
    )

    const strongs = Array.from(container.querySelectorAll('strong')).map(el => el.textContent)
    expect(strongs).toEqual(['Total', 'IP Address:'])

    await waitFor(() => {
      expect(container.querySelector('.katex')).toBeInTheDocument()
    })

    rerender(<MathText>{'| Metric | Value |\n|---|---|\n| **Total** | $O(n)$ |'}</MathText>)
    expect(container.querySelector('tbody td strong')).toHaveTextContent('Total')

    rerender(<MathText>{'**Note:** 2^n steps'}</MathText>)
    expect(container.querySelector('strong')).toHaveTextContent('Note:')
    await waitFor(() => {
      expect(container.querySelector('.katex')).toBeInTheDocument()
    })

    const pointerCases = [
      'int **p2)\n{\n**p2=5;',
      'struct s **ap[] = {a};',
      'int *** array',
      'int **p1, **p2;',
    ]
    for (const cCode of pointerCases) {
      rerender(<MathText>{cCode}</MathText>)
      expect(container.querySelector('strong')).not.toBeInTheDocument()
      expect(container).toHaveTextContent(cCode.replace(/\n/g, ' '), { normalizeWhitespace: true })
    }

    rerender(<MathText>{'$-/**ABCDE$'}</MathText>)
    expect(container.querySelector('strong')).not.toBeInTheDocument()
    await waitFor(() => {
      expect(container.querySelector('.katex')).toBeInTheDocument()
    })
  })

  it('renders array children without inserting commas and drops non-primitive elements', () => {
    const val = 42
    const { rerender, container } = render(<MathText>Value: {val}</MathText>)
    expect(container).toHaveTextContent('Value: 42')
    expect(container.textContent).not.toContain(',')

    rerender(
      <MathText>
        {['Count ', 0, ' items', <span key="el">ignored</span>, null, false]}
      </MathText>
    )
    expect(container).toHaveTextContent('Count 0 items')
    expect(container.textContent).not.toContain('[object Object]')
    expect(container.textContent).not.toContain(',')
  })

  it('does not turn spaced bitwise XOR into exponents while keeping compact exponent shorthand', async () => {
    const { container, rerender } = render(
      <MathText>Evaluate a ^ b and x ^ 1 in C</MathText>
    )
    expect(container).toHaveTextContent('Evaluate a ^ b and x ^ 1 in C')
    expect(container.querySelector('[role="math"]')).not.toBeInTheDocument()

    rerender(<MathText>a ^ b</MathText>)
    expect(container).toHaveTextContent('a ^ b')
    expect(container.querySelector('[role="math"]')).not.toBeInTheDocument()

    rerender(<MathText>Complexity is 2^n + x^{'{n-1}'}</MathText>)
    await waitFor(() => {
      expect(container.querySelectorAll('.katex')).toHaveLength(2)
    })

    rerender(<MathText>2^n</MathText>)
    await waitFor(() => {
      expect(container.querySelector('.katex')).toBeInTheDocument()
    })
  })

  it('preserves \\text, \\mathrm, and \\textbf bodies while normalizing math functions outside them', async () => {
    const expr = '$\\text{min cost} + min(a, b) + \\mathrm{max} + \\textbf{log n} + \\text{Theta}$'
    const { container } = render(<MathText>{expr}</MathText>)

    await waitFor(() => {
      expect(container.querySelector('.katex')).toBeInTheDocument()
    })

    expect(container.querySelector('.katex-error')).not.toBeInTheDocument()
    const textRuns = Array.from(container.querySelectorAll('.katex-html .mord.text')).map(el => el.textContent)
    expect(textRuns.join(' ').replace(/\u00a0/g, ' ')).toContain('min cost')
    expect(textRuns.join(' ').replace(/\u00a0/g, ' ')).toContain('Theta')
    expect(container.querySelector('.katex-html .mop')?.textContent).toBe('min')
    expect(container.textContent).toContain('max')
    expect(container.textContent?.replace(/\u00a0/g, ' ')).toContain('log n')

    const mathEl = container.querySelector('[role="math"]')
    expect(mathEl).toHaveAttribute('aria-label', expect.stringContaining('min(a, b)'))
  })

  it('uses theme-aware destructive errorColor for invalid LaTeX and supports block math', async () => {
    const { container } = render(<MathText>{'$$\\frac{1$$'}</MathText>)

    await waitFor(() => {
      expect(container.querySelector('.katex-error')).toBeInTheDocument()
    })

    const blockMath = container.querySelector('.block-math')
    expect(blockMath).toBeInTheDocument()
    expect(container.querySelector('.katex-error')).toHaveAttribute(
      'style',
      expect.stringContaining('var(--destructive)')
    )
  })

  it('renders synchronously on subsequent mounts once KaTeX is preloaded or cached', async () => {
    await preloadKatex()

    const { container } = render(<MathText>$y^3 + z$</MathText>)
    expect(container.querySelector('.katex')).toBeInTheDocument()
  })

  it('cancels pending KaTeX updates on unmount and falls back to raw text on load failure', async () => {
    vi.resetModules()

    let resolveKatex!: (mod: { default: { renderToString: (s: string) => string } }) => void
    const pendingKatex = new Promise<{ default: { renderToString: (s: string) => string } }>(
      (resolve) => {
        resolveKatex = resolve
      }
    )
    const renderToString = vi.fn(() => '<span class="katex">rendered</span>')

    vi.doMock('katex', async () => await pendingKatex)
    const { default: FreshMathText } = await import('./MathText')

    const first = render(<FreshMathText>$a^2$</FreshMathText>)
    first.unmount()

    resolveKatex({ default: { renderToString } })
    await Promise.resolve()
    await Promise.resolve()

    expect(renderToString).not.toHaveBeenCalled()

    vi.resetModules()
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.doMock('katex', async () => {
      throw new Error('Chunk load failed')
    })
    const { default: FailingMathText } = await import('./MathText')

    const failed = render(<FailingMathText>$x+1$</FailingMathText>)
    await waitFor(() => {
      expect(failed.container).toHaveTextContent('$x+1$')
    })
    expect(errorSpy).toHaveBeenCalled()
  })
})

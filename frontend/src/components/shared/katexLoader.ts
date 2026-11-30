export type KatexModule = typeof import('katex').default

let cachedKatex: KatexModule | null = null
let katexLoadPromise: Promise<KatexModule> | null = null

export function getCachedKatex(): KatexModule | null {
  return cachedKatex
}

export function loadKatex(): Promise<KatexModule> {
  if (cachedKatex) return Promise.resolve(cachedKatex)
  if (!katexLoadPromise) {
    katexLoadPromise = Promise.all([
      import('katex'),
      import('katex/dist/katex.min.css'),
    ])
      .then(([mod]) => {
        cachedKatex = mod.default
        return cachedKatex
      })
      .catch((err: unknown) => {
        katexLoadPromise = null
        throw err
      })
  }
  return katexLoadPromise
}

/** Preloads the KaTeX runtime and stylesheet so subsequent math renders synchronously. */
export function preloadKatex(): Promise<KatexModule> {
  return loadKatex()
}

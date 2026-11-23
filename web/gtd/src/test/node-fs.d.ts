// A deliberately minimal stand-in for @types/node — one function, test-only.
//
// `src/theme.test.ts` has to read `src/index.css` off disk: Vitest resolves a
// `.css` import to an empty stub, and `?raw` and `import.meta.glob` do not
// escape it (both were tried — they return a zero-length string), so every
// assertion against the stylesheet would pass vacuously. Reading the file needs
// `node:fs`, and `tsc -b` needs a type for it.
//
// Installing @types/node instead would mean adding "node" to tsconfig's `types`
// array, which makes `process`, `fs` and the rest visible to **all** of `src/`
// — every component in a browser-only app. That is a boundary worth keeping.
// This declares the single call the single test makes, and nothing else.
declare module 'node:fs' {
  export function readFileSync(path: string, encoding: 'utf8'): string
}

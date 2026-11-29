/// <reference types="vite/client" />

declare module 'pdfjs-dist/build/pdf.worker.min.mjs?url' {
  const url: string
  export default url
}

declare module '@chikatina/casparser-js' {
  export function setPdfBackend(backend: unknown): void
  export function createPdfjsBackend(lib: unknown): unknown
  export function readCasPdf(source: unknown, password: string, options?: unknown): Promise<unknown>
}

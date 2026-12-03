import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

function localNetlifyApiPlugin(): Plugin {
  return {
    name: 'local-netlify-api',
    configureServer(server) {
      const env = loadEnv('development', process.cwd(), '')
      for (const [k, v] of Object.entries(env)) {
        if (process.env[k] === undefined) process.env[k] = v
      }

      server.middlewares.use(async (req, res, next) => {
        const urlStr = req.url || ''
        if (!urlStr.startsWith('/api/')) return next()

        const url = new URL(urlStr, 'http://localhost')
        const fnName = url.pathname.replace(/^\/api\//, '').split('/')[0]
        if (!['state', 'goals', 'cas', 'nav', 'metals', 'exit-load'].includes(fnName)) return next()

        try {
          const chunks: Buffer[] = []
          for await (const chunk of req) chunks.push(Buffer.from(chunk))
          const body = chunks.length > 0 ? Buffer.concat(chunks).toString('utf-8') : null

          const queryStringParameters: Record<string, string> = {}
          url.searchParams.forEach((v, k) => {
            queryStringParameters[k] = v
          })

          const mod = await server.ssrLoadModule(`/netlify/functions/${fnName}.ts`)
          const result = await mod.handler({
            httpMethod: req.method || 'GET',
            headers: req.headers,
            body,
            queryStringParameters,
            path: url.pathname,
          })

          res.statusCode = result.statusCode || 200
          if (result.headers) {
            for (const [k, v] of Object.entries(result.headers)) {
              if (typeof v === 'string') res.setHeader(k, v)
            }
          }
          res.end(result.body || '')
        } catch (err) {
          res.statusCode = 500
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ error: err instanceof Error ? err.message : 'Local API error' }))
        }
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), localNetlifyApiPlugin()],
})

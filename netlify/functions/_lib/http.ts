import type { HandlerResponse } from '@netlify/functions'

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
  'Content-Type': 'application/json; charset=utf-8',
}

export function json(statusCode: number, body: unknown): HandlerResponse {
  return {
    statusCode,
    headers: CORS_HEADERS,
    body: JSON.stringify(body),
  }
}

export function preflight(): HandlerResponse {
  return {
    statusCode: 204,
    headers: CORS_HEADERS,
    body: '',
  }
}

export function errorResponse(err: unknown): HandlerResponse {
  const statusCode =
    typeof err === 'object' && err !== null && 'statusCode' in err && typeof (err as { statusCode?: number }).statusCode === 'number'
      ? (err as { statusCode: number }).statusCode
      : 500
  const message = err instanceof Error ? err.message : 'Internal server error'
  return json(statusCode, { error: message })
}

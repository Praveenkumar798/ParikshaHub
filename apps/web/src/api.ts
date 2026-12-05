export type AppMode = 'live' | 'demo'

export const CONFIGURED_APP_MODE: AppMode =
  import.meta.env.VITE_APP_MODE?.trim().toLowerCase() === 'demo' ? 'demo' : 'live'

export const API_URLS = {
  application: import.meta.env.VITE_APPLICATION_SERVICE_URL ?? 'http://localhost:4000',
  examination: import.meta.env.VITE_EXAMINATION_SERVICE_URL ?? 'http://localhost:4002',
  evaluation: import.meta.env.VITE_EVALUATION_SERVICE_URL ?? 'http://localhost:4003',
  paymentGateway: import.meta.env.VITE_PAYMENT_GATEWAY_URL ?? 'http://localhost:4101',
  scanningHub: import.meta.env.VITE_SCANNING_HUB_URL ?? 'http://localhost:4102',
} as const

export interface ServiceHealth {
  key: keyof typeof API_URLS
  name: string
  baseUrl: string
  hasDbCheck: boolean
  ok: boolean
  dbOk: boolean | null
  detail: string
  checkedAt: string
}

export interface ApiResult<T> {
  ok: boolean
  status: number
  data: T | null
  error: string | null
}

export async function requestJson<T>(url: string, init?: RequestInit): Promise<ApiResult<T>> {
  try {
    const response = await fetch(url, {
      ...init,
      headers: {
        'content-type': 'application/json',
        ...(init?.headers ?? {}),
      },
    })
    const text = await response.text()
    let parsed: unknown = null
    try {
      parsed = text ? (JSON.parse(text) as unknown) : null
    } catch {
      parsed = null
    }
    if (!response.ok) {
      const msg =
        parsed && typeof parsed === 'object' && 'message' in parsed && typeof parsed.message === 'string'
          ? parsed.message
          : `HTTP ${response.status}`
      return { ok: false, status: response.status, data: parsed as T | null, error: msg }
    }
    return { ok: true, status: response.status, data: parsed as T, error: null }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      data: null,
      error: err instanceof Error ? err.message : 'Network error',
    }
  }
}

export async function checkAllServicesHealth(): Promise<ServiceHealth[]> {
  const targets: Array<{ key: keyof typeof API_URLS; name: string; hasDbCheck: boolean }> = [
    { key: 'application', name: 'Application Service', hasDbCheck: true },
    { key: 'examination', name: 'Examination Service', hasDbCheck: true },
    { key: 'evaluation', name: 'Evaluation Service', hasDbCheck: true },
    { key: 'paymentGateway', name: 'Payment Gateway Simulator', hasDbCheck: false },
    { key: 'scanningHub', name: 'Scanning Hub Simulator', hasDbCheck: false },
  ]

  return Promise.all(
    targets.map(async (target) => {
      const baseUrl = API_URLS[target.key]
      const health = await requestJson<{ message?: string }>(`${baseUrl}/health`)
      let dbOk: boolean | null = null
      let detail = health.error ?? health.data?.message ?? 'OK'

      if (target.hasDbCheck) {
        const dbHealth = await requestJson<{ database?: string; message?: string }>(`${baseUrl}/health/db`)
        dbOk = dbHealth.ok && dbHealth.data?.database === 'connected'
        if (!dbOk) {
          detail = dbHealth.error ?? dbHealth.data?.message ?? 'DB disconnected'
        }
      }

      return {
        key: target.key,
        name: target.name,
        baseUrl,
        hasDbCheck: target.hasDbCheck,
        ok: health.ok,
        dbOk,
        detail,
        checkedAt: new Date().toLocaleTimeString(),
      }
    }),
  )
}

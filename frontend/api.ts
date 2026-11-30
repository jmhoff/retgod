// JSON API client. Errors become ApiClientError with the server's code (errors.<CODE>).
import { hasTranslation, t } from './i18n.ts';

export class ApiClientError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(code);
    this.name = 'ApiClientError';
  }
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: 'same-origin',
      // FormData sets its own multipart Content-Type (with the boundary).
      headers:
        body === undefined ? {} : body instanceof FormData ? { 'X-Requested-With': 'retgod' } : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiClientError(0, 'NETWORK');
  }
  const data = (await response.json().catch(() => null)) as (T & { error?: { code?: string } }) | null;
  if (!response.ok) {
    const { code = 'INTERNAL', ...extra } = (data?.error ?? {}) as { code?: string } & Record<string, unknown>;
    throw new ApiClientError(response.status, code, extra);
  }
  return data as T;
}

/** A user-facing message for any error. */
export function errorMessage(error: unknown): string {
  if (error instanceof ApiClientError && hasTranslation(`errors.${error.code}`)) return t(`errors.${error.code}`);
  console.error(error);
  return t('errors.INTERNAL');
}

// Only replay automatically when the failure identifies a rejected or unsent request.
export function isSafeTransient(diagnostic: unknown): boolean {
  return Boolean(diagnostic && typeof diagnostic === 'object' && 'safe_retry' in diagnostic && diagnostic.safe_retry === true);
}

export function retryDiagnostic(error: unknown) {
  const err = error as { status?: number; code?: string; cause?: { code?: string; cause?: { code?: string } }; headers?: Headers } | null;
  const code = err?.cause?.cause?.code ?? err?.cause?.code ?? err?.code;
  const safe = err?.status === 429 || ['EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_CONNECT_TIMEOUT'].includes(code ?? '');
  const header = err?.headers?.get?.('retry-after');
  const delay = header ? (/^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now()) : NaN;
  return { ...(err?.status ? { http_status: err.status } : {}), ...(safe ? { safe_retry: true } : {}),
    ...(safe && Number.isFinite(delay) && delay > 0 ? { retry_after_ms: Math.min(delay, 600_000) } : {}) };
}

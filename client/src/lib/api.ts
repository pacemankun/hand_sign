import type {
  ApiErrorResponse,
  AppConfig,
  ManageEnvelopeResponse,
  PrepareEnvelopeResponse,
  PublishEnvelopeRequest,
  PublishEnvelopeResponse,
  SignEnvelopeViewResponse,
  SubmitSignatureResponse,
} from '@hand-sign/shared';

export class ApiClientError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
    this.name = 'ApiClientError';
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    ...init,
  });
  if (!res.ok) {
    let message = `请求失败（${res.status}）`;
    let code: string | undefined;
    try {
      const err = (await res.json()) as Partial<ApiErrorResponse>;
      if (err.error) message = err.error;
      code = err.code;
    } catch {
      // 忽略非 JSON 错误体
    }
    throw new ApiClientError(message, res.status, code);
  }
  return (await res.json()) as T;
}

export function fetchConfig(): Promise<AppConfig> {
  return requestJson<AppConfig>('/api/config');
}

export function verifyAdminPasscode(passcode: string): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>('/api/admin/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode }),
  });
}

export function prepareEnvelope(files: File[]): Promise<PrepareEnvelopeResponse> {
  const fd = new FormData();
  for (const file of files) {
    fd.append('files', file, file.name);
  }
  return requestJson<PrepareEnvelopeResponse>('/api/envelopes/prepare', {
    method: 'POST',
    body: fd,
  });
}

export function publishEnvelope(
  envelopeId: string,
  payload: PublishEnvelopeRequest,
): Promise<PublishEnvelopeResponse> {
  return requestJson<PublishEnvelopeResponse>(`/api/envelopes/${encodeURIComponent(envelopeId)}/publish`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

export function fetchManageEnvelope(adminToken: string): Promise<ManageEnvelopeResponse> {
  return requestJson<ManageEnvelopeResponse>(`/api/manage/${encodeURIComponent(adminToken)}`);
}

export function voidEnvelope(adminToken: string): Promise<{ status: 'voided' }> {
  return requestJson<{ status: 'voided' }>(`/api/manage/${encodeURIComponent(adminToken)}/void`, {
    method: 'POST',
  });
}

export function fetchSignEnvelope(
  signToken: string,
  poll = false,
): Promise<SignEnvelopeViewResponse> {
  const query = poll ? '?poll=1' : '';
  return requestJson<SignEnvelopeViewResponse>(
    `/api/sign/${encodeURIComponent(signToken)}${query}`,
  );
}

export function unlockSignEnvelope(
  signToken: string,
  passcode: string,
): Promise<{ ok: boolean }> {
  return requestJson<{ ok: boolean }>(`/api/sign/${encodeURIComponent(signToken)}/unlock`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ passcode }),
  });
}

export function submitSignature(
  signToken: string,
  signatureDataUrl: string,
): Promise<SubmitSignatureResponse> {
  return requestJson<SubmitSignatureResponse>(
    `/api/sign/${encodeURIComponent(signToken)}/submit`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ signatureDataUrl }),
    },
  );
}

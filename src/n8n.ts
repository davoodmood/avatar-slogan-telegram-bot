import axios from 'axios';

export type N8nEventEnvelope = {
  event: string;
  occurredAt: string;
  source: 'telegram-bot';
  payload: unknown;
};

function getEnv(name: string): string | undefined {
  const v = process.env[name];
  if (!v) return undefined;
  const trimmed = v.trim();
  return trimmed.length ? trimmed : undefined;
}

export async function emitN8nEvent(event: string, payload: unknown): Promise<void> {
  const url = getEnv('N8N_WEBHOOK_URL');
  if (!url) return;

  const secret = getEnv('N8N_WEBHOOK_SECRET');
  const timeoutMs = Number(getEnv('N8N_WEBHOOK_TIMEOUT_MS') ?? '10000');

  const envelope: N8nEventEnvelope = {
    event,
    occurredAt: new Date().toISOString(),
    source: 'telegram-bot',
    payload,
  };

  try {
    await axios.post(url, envelope, {
      timeout: Number.isFinite(timeoutMs) ? timeoutMs : 10000,
      headers: {
        ...(secret ? { 'x-n8n-secret': secret } : {}),
        'content-type': 'application/json',
      },
      // n8n webhooks are often behind proxies; avoid axios throwing on 3xx.
      maxRedirects: 0,
      validateStatus: (status) => status >= 200 && status < 300,
    });
  } catch (err) {
    // Intentionally non-fatal: bot should keep working even if n8n is down.
    // eslint-disable-next-line no-console
    console.error('[n8n] emit failed', err);
  }
}


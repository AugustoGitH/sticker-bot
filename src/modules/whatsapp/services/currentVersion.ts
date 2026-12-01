import { DEFAULT_CONNECTION_CONFIG, fetchLatestWaWebVersion } from '@whiskeysockets/baileys';

/** Query the current client version because WhatsApp rejects outdated versions with 405. */
export async function currentVersion() {
  const response = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(8000) }).catch(() => undefined);
  return response?.isLatest ? response.version : DEFAULT_CONNECTION_CONFIG.version;
}

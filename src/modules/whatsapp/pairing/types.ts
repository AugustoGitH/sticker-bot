import type { AuthenticationCreds, WASocket } from '@whiskeysockets/baileys';

export type Target = Pick<WASocket, 'sendNode'> & { ws: Pick<WASocket['ws'], 'on'>; creds: AuthenticationCreds };

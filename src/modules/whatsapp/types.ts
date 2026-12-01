import type { Contact, WAMessage, WASocket, proto } from '@whiskeysockets/baileys';

export type Owner = Pick<Contact, 'id' | 'lid'>;

export type Connection = {
  /** The active socket changes on reconnect. */
  socket: WASocket;
  ownerJid: string;
  owner: Owner;
  /** Cache sent messages for devices that request a resend. */
  remember: (id: string, content: proto.IMessage) => void;
  close: () => void;
};

export type Options = {
  /** Receive only messages authored by the owner. */
  onMessage?: (message: WAMessage) => void;
  /** Enable reconnects and notify the caller when the connection fails permanently. */
  onDisconnect?: (reason: string) => void;
};

export type Acknowledgment = { result: 'accepted' | 'rejected' | 'no response'; error?: string };

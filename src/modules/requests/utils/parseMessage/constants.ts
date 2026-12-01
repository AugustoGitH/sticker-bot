import { proto } from '@whiskeysockets/baileys';

export const MAX_MESSAGE_AGE_MS = 10 * 60_000;

export const COMMAND = /^!sticker(?=\s|$)/i;

const { AssociationType } = proto.MessageAssociation;

/** WhatsApp may send a second quality variant linked to the original upload. */
export const SECONDARY_UPLOADS = new Set<number>([
  AssociationType.HD_VIDEO_DUAL_UPLOAD, AssociationType.HD_IMAGE_DUAL_UPLOAD, AssociationType.HEVC_VIDEO_DUAL_UPLOAD, AssociationType.MOTION_PHOTO,
]);

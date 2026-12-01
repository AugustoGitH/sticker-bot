import type { Acknowledgment } from '@sticker-bot/modules/whatsapp';
import { RESTRICTION_CODE } from '../constants.ts';

/** Retry format rejections without audio. Account restrictions block retries. */
export const shouldRetryWithoutAudio = ({ result, error }: Acknowledgment, hasAudio: boolean): boolean =>
  hasAudio && result === 'rejected' && error !== RESTRICTION_CODE;

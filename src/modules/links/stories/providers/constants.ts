import { apify } from './apify.ts';
import { hikerapi } from './hikerapi.ts';
import { instagapi } from './instagapi.ts';
import type { Provider } from './types.ts';

export const PROVIDERS: readonly Provider[] = [instagapi, apify, hikerapi];

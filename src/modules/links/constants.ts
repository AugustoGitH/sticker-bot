export const TIKTOK_HOSTS = new Set(['tiktok.com', 'www.tiktok.com', 'm.tiktok.com', 'vm.tiktok.com', 'vt.tiktok.com']);

export const INSTAGRAM_HOSTS = new Set(['instagram.com', 'www.instagram.com']);

export const MAX_REDIRECTS = 5;

export const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const TRANSIENT_FAILURE = /Unexpected response|timed out|unreachable|Unable to download|HTTP Error 5\d\d|Connection/i;

# Sticker Bot

Turn photos, GIFs, videos and TikTok or Instagram links into WhatsApp stickers. Sticker Bot runs locally and pairs with your existing WhatsApp account as a linked device.

## Getting started

Use Node.js 24 or newer and npm. Install FFmpeg with ffprobe for media conversion, and yt-dlp for TikTok and Instagram posts. The session lock uses Linux's `/proc` filesystem.

```sh
npm ci
npm start
```

On your phone, open **Settings → Linked devices → Link a device** and scan the terminal QR code. Send a photo or short video to your self-chat. The bot replies there with the sticker.

## Requesting a sticker

| In WhatsApp | Result |
| --- | --- |
| Send media or a supported link in your self-chat | Create a sticker. Ordinary captions are treated as notes. |
| Add `mute` or `full` to the caption or link | Remove audio or keep the whole frame. Both options can be combined. |
| Reply to media or a link with `!sticker full` in another chat | Send the requested sticker to that chat. Only commands you send are accepted. |
| Reply to a clip prompt with `0:12-0:18` or `0:12` | Select that range or up to ten seconds from the start time. Prompts arrive in your self-chat. |

Direct media can be up to 16 MB and linked videos up to 100 MB. The bot fills the square frame and keeps sound by default. If WhatsApp rejects the audio format, the bot retries without sound and tells you in your self-chat. View-once media is excluded.

## Local commands

| Command | Purpose |
| --- | --- |
| `npm start` | Pair or reconnect and listen for requests. |
| `npm run convert -- video.mp4 mute 0:02-0:05` | Convert a video, GIF or supported video link without WhatsApp. Writes `output/sticker.webp` and, when produced, `output/sticker.ogg`. |
| `npm run send -- photo.jpg full` | Send a local file to your self-chat. Stop the listener first so the sender can acquire the session lock. |
| `npm run logout` | Delete the local pairing. Stop the bot first and remove the linked device on your phone afterward. |
| `npm run check` | Type-check and run the offline tests. Install FFmpeg to include conversion coverage. |
| `npm run e2e` | Send real stickers to the paired account's self-chat. Stop the listener first. Add `-- --story <url>` for an active story. |

## Session and provider keys

New installations store encrypted credentials in `~/.local/state/sticker-bot/session/` and the encryption key in `~/.config/sticker-bot/key`. Existing installations continue to use their original `figurinha-bot` directories, including the session, its lock, provider keys and cached quotas. No new pairing is required for the rename.

Public Instagram video stories require at least one configured provider. Place each API key in a private, single-line file named `instagapi`, `apify` or `hikerapi` under the active configuration directory. The bot reads keys on demand and tries providers in that order. Each provider contacted can see the requested story. Regular TikTok and Instagram video posts use yt-dlp.

For product limits and outstanding device checks, see [requirements](REQUIREMENTS.md). For development conventions, see [AGENTS.md](AGENTS.md). Attribution for the audio sticker implementation is in [third-party licenses](THIRD-PARTY-LICENSES.md).

## License

Sticker Bot is available under the [MIT License](LICENSE).

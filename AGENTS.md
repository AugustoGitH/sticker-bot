# Working on Sticker Bot

Read [README.md](README.md) for setup, chat behavior, storage locations and commands. Use [REQUIREMENTS.md](REQUIREMENTS.md) for product limits and phase boundaries.

## Repository conventions

- Write filenames, identifiers, comments, test descriptions, documentation, terminal output and WhatsApp messages in English. Preserve external API fields, protocol values and legacy storage names required to read existing installations.
- Use strict TypeScript, ES modules and explicit `.ts` extensions for local imports. Node runs the source directly. Keep dependency versions pinned in the manifest and lockfile.
- Import `src/terminal.ts` first in executable entry points and use its output helpers. Dependency console output can expose session keys.

## Where to make changes

| Concern | Files under `src/` |
| --- | --- |
| Connection, QR refresh, credentials and single-process lock | `whatsapp.ts`, `pairing.ts`, `session.ts`, `session-lock.ts`, `storage-paths.ts` |
| Recognizing requests, parsing options and scheduling work | `request.ts`, `options.ts`, `request-handler.ts`, `duplicates.ts`, `pending-clips.ts` |
| Social links, story lookup and provider quotas | `links.ts`, `stories.ts`, `providers.ts` |
| Media conversion, metadata and sending | `converter.ts`, `webp.ts`, `sticker-with-audio.ts`, `send-sticker.ts` |
| Listener and command-line tools | `bot.ts`, `convert-cli.ts`, `send-cli.ts` |

Keep owner checks at message intake and destination checks at send time. Route prompts and errors to the self-chat. Preserve the explicit clip selection for long videos, disappearing-message expiration, external-chat send limits and cleanup of temporary media. Keep the license attribution with changes to the adapted sticker envelope, EXIF encoding or audio parameters.

## Verification

Run `npm run check` from the project root. The offline suite in `test/sticker.test.ts` uses mocked WhatsApp and provider connections, temporary storage and local FFmpeg fixtures. Use the authenticated `test/e2e.ts` suite when real self-chat delivery is part of the task. It requires an existing pairing and exclusive access to the session. Phone rendering and forwarding need separate device checks.

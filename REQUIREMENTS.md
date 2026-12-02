# Sticker Bot requirements

Sticker Bot runs on the owner's computer and uses the main WhatsApp account as a linked device. The project targets zero operating cost and requires no extra SIM, server, database or container. The owner accepted the account restriction risk of the unofficial Baileys integration on December 1, 2026.

## Functional requirements

| ID | Behavior | Phase |
| --- | --- | --- |
| R01 | Accept requests only from the owner. Accept media directly in the self-chat. Require `!sticker` in other chats, in a caption or a reply to media or a link. | MVP |
| R02 | Accept photos, GIFs and videos up to 16 MB. Treat ordinary captions in the self-chat as notes and leave them unanswered. | MVP |
| R03 | Accept TikTok and Instagram video links up to 100 MB, including shortened links. | MVP |
| R04 | Keep audio by default. Support `mute` to remove it. | MVP |
| R05 | Convert videos up to 10 seconds. Ask the owner for a range on longer videos, including linked videos. Accept an explicit range or a start time for up to 10 seconds. | MVP |
| R06 | Fill the square frame by default. Support `full` to preserve the entire frame. | MVP |
| R07 | When audio fails, send a silent sticker and explain why. | MVP |
| R08 | Reconnect automatically and process requests one at a time. | MVP |
| R09 | Support carousels and links from X. | Phase 2 |
| R10 | Download active video stories from public Instagram profiles. Rotate through InstaGapi, Apify and HikerAPI, with one account per provider. Exhausting a single provider's quota should leave the others available. | MVP |

The [security gates](SECURITY.md) map these constraints to enforcement, verification and known limits.

## Operating constraints

- Produce 512×512 WebP. Animated stickers have a combined 500 KB budget for the final WebP and optional audio, and a duration limit of 10 seconds. Photos have a limit of 100 KB. Include the pack name in EXIF and encode sound as mono 48 kHz Ogg/Opus.
- Baileys decrypts incoming messages in memory. The application processes only owner-authored commands and the content they quote. Keep history sync, read receipts and online presence disabled.
- Encrypt the session, exclude it from Git and keep the encryption key outside the project. Suppress dependency console output because libsignal can log private keys.
- Send only requested stickers to other chats. Send status and errors to the owner's self-chat. Limit other chats to 20 stickers per hour and pause those sends on restriction code 463. Exclude view-once media and preserve disappearing-message expiration.
- Remove temporary media after handling a request. Restrict links to allowed domains, validate redirects and block internal network destinations.
- Pin dependencies and use the official Baileys package.

## Verification and milestones

Run `npm run check` for offline checks. The authenticated self-chat suite uses `npm run e2e` with the bot stopped. Pass `-- --story <link>` to include a live story.

Pairing and sending a sticker with sound were verified on December 1, 2026. The original milestone checklist still calls for Android, iPhone and forwarding checks, real-account checks for direct media and social links, and automatic startup. Reconnection and rate limiting are implemented.

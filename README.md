# Sticker Bot

Turn photos, GIFs, videos and TikTok or Instagram links into WhatsApp stickers. Sticker Bot runs locally and pairs with your existing WhatsApp account as a linked device.

<p align="center">
  <a href="https://github.com/AugustoGitH/sticker-bot#start-of-content"><img src="docs/media/star-sticker-bot.svg" width="820" alt="Augusto Westphal invites you to star Sticker Bot on GitHub." /></a>
</p>

<p align="center">
  <video controls playsinline preload="metadata" width="820" src="https://raw.githubusercontent.com/AugustoGitH/sticker-bot/main/docs/media/sticker-bot-demo.mp4" aria-label="Sticker Bot demo"></video>
  <a href="https://raw.githubusercontent.com/AugustoGitH/sticker-bot/main/docs/media/sticker-bot-demo.mp4"><img src="docs/media/demo-preview.gif" width="820" alt="Play the full Sticker Bot demo (1 min 49 s)" /></a>
</p>

## Architecture

<p align="center"><img src="docs/media/architecture.svg" width="820" alt="The WhatsApp listener passes owner messages to requests. Requests optionally uses links and calls delivery. Delivery converts through media and relays through WhatsApp." /></p>

Sticker Bot is a **local modular monolith**. Its listener, send CLI and offline converter share one TypeScript package. The arrows show calls in the listener path. The dashed arrow applies when the input is a link.

`requests` owns the lifetime of a sticker request. For example, when `media` asks for a shorter clip, `requests` prompts the owner privately, matches their reply and resumes delivery to the original chat. Its queue, duplicate history and pending selections live in memory and clear on restart.

The offline converter calls `media` directly and uses `links` for URL inputs. The send CLI calls `delivery` for the owner's self-chat. [Module contracts and runtime flow](docs/engineering/architecture.md) · [Architecture decision](docs/decisions/0001-local-modular-application.md)

## Security gates

<p align="center"><img src="docs/media/security-gates.svg" width="820" alt="Security gates grouped by intake, delivery and local runtime. Each decision is listed below." /></p>

| Gate | Decision |
| --- | --- |
| G01 · Incoming messages | Only messages marked `fromMe` reach the handler. The linked device still decrypts incoming traffic in memory. |
| G02 · Command authority | Verify the paired account and destination. Help and clip replies require the owner's self-chat. |
| G03 · Intent | Accept supported inputs in self-chat. In contacts and groups, require the owner's explicit `!sticker` command. |
| G04 · Freshness and replay | The sticker parser ignores inputs older than ten minutes. The handler suppresses repeated IDs, in-flight duplicates and equivalent requests for 60 seconds after success. |
| G05 · Protected media | Reject recognized view-once media, including quoted media. Carry the available disappearing-message expiration into the sticker. |
| G06 · Destination | Deliver only to supported contacts and groups. Validate the destination again before upload. |
| G07 · Private feedback | Route help, prompts, errors and warnings to the owner. Only the requested sticker goes to the external chat. |
| G08 · Sending limits | Allow five requests including active work. Count up to 20 successful external sends per rolling hour. Rejection 463 pauses external sends until restart. |
| G09 · Pairing and revocation | Pair by QR and lock the session to one live process. Logout and unlinking on the phone revoke access. |
| G10 · Credentials | Encrypt session records with AES-256-GCM. Keep the key outside the checkout and restrict local file permissions. |
| G11 · Retention | Keep transient request and resend data in memory, clean up temporary media when processing settles and suppress dependency console output. |
| G12 · Links | Check supported hosts and redirect targets. Restrict story media URLs to allowed HTTPS CDN hosts when first received. |
| G13 · Provider disclosure | A configured provider can see the requested public Instagram story or profile. Its lookup cache lives outside the encrypted session. |
| G14 · Resource limits | Check declared direct input size at 16 MiB. Cap converted photos at 100 KB and animation plus audio at 500 KB. |
| G15 · Dependencies | Pin direct dependencies and install with the committed lockfile. The audio sticker envelope depends on an unofficial protocol integration. |

`npm run check` runs TypeScript and the offline suite, including architecture checks. Live self-chat delivery uses `npm run e2e`. Read indicators, playback and forwarding need device checks. The three-minute request timeout can expire while underlying work continues, and the direct download limit relies on the declared size. [Gate enforcement and known limits](SECURITY.md)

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
| Send `!sticker help` in your self-chat | See available options and a ready-to-use example. |
| Reply to a clip prompt with `0:12-0:18` or `0:12` | Select that range or up to ten seconds from the start time. Prompts arrive in your self-chat. |

Direct media can be up to 16 MB and linked videos up to 100 MB. Animated stickers have a 500 KB budget for the final WebP and audio combined. The bot tries progressively smaller encodings and asks you to choose a shorter clip if none fits, even for videos under ten seconds. The bot fills the square frame and keeps sound by default. If WhatsApp rejects the audio format, the bot retries without sound and tells you in your self-chat. View-once media is excluded.

In self-chat, 🕒 means your request is queued, ⏳ means processing, and ✅ means the sticker was sent. A ✂️ prompt asks you to choose a clip.

## Local commands

| Command | Purpose |
| --- | --- |
| `npm start` | Pair or reconnect and listen for requests. |
| `npm run convert -- video.mp4 mute 0:02-0:05` | Convert a video, GIF or supported video link without WhatsApp. Writes `output/sticker.webp` and, when produced, `output/sticker.ogg`. |
| `npm run send -- photo.jpg full` | Send a local file to your self-chat. Stop the listener first so the sender can acquire the session lock. |
| `npm run logout` | Delete the local pairing. Stop the bot first and remove the linked device on your phone afterward. |
| `npm run check` | Type-check and run the offline tests. Install FFmpeg to include conversion coverage. |
| `npm run e2e` | Send real stickers to the paired account's self-chat. Stop the listener first. Add `-- --story <url>` for an active story. |

## Running tests by module

Run `npm test` for all offline tests. To exercise just one module, run its test files directly from the project root. For example, `node --test src/modules/requests/tests/*.test.ts` checks command parsing, queue behavior and clip replies using a simulated WhatsApp connection.

Each module owns its `tests/` directory. Storage and runtime follow the same layout. The root [test directory](test/) holds repository-wide architecture checks and the end-to-end flow. Run `npm run e2e` separately with an authenticated session for real WhatsApp delivery.

## Session and provider keys

New installations store the encrypted WhatsApp session in `session/` at the project root. Git ignores this path. The encryption key stays in `~/.config/sticker-bot/key`. Existing installations reuse the session under `~/.local/state/sticker-bot/session/` or `~/.local/state/figurinha-bot/sessao/` with its original key and lock. For an existing installation, a local `session` symlink can point to that directory.

## How many stickers can I make for free?

**The bot has no monthly conversion quota for photos, GIFs or videos sent directly to WhatsApp, local files, or ordinary TikTok and Instagram video posts.** These use local conversion tools. File-size, clip-length and chat sending limits still apply. Only links to public Instagram video **stories** use the providers below.

| Story provider | Free allowance | What that means for stickers |
| --- | --- | --- |
| InstaGapi Basic | 30 requests per month | About 30 new story stickers if each profile lookup finds one requested video. If every story needs a second lookup by ID, the same allowance covers 15. One lookup can also cache several videos from a profile. [Basic plan](https://www.instagapi.com/docs) |
| Apify Free | US$5 in shared credit per month | About 13,157 new story stickers **if** each run resolves one usable video, incurs one US$0.00005 start charge and one US$0.00033 story charge, and the bot has the whole credit. Retries and other account usage reduce that estimate. [Free plan](https://apify.com/pricing) · [Downloader rates](https://apify.com/coder2077/instagram-downloader#pricing) |
| HikerAPI | 100 request units once, after signup and Telegram verification | **Zero recurring monthly credit.** The trial covers up to 100 new story stickers if each costs one unit and succeeds. Private or missing stories can also consume credit. [Trial and billing](https://hikerapi.com/faq) |

Rates checked December 1, 2026. A cached video can produce another sticker without a new provider lookup while its download URL is valid.

## Get a key for Instagram video stories

One key is enough. The bot tries configured providers in this order: InstaGapi, Apify, HikerAPI. Each provider contacted can see the requested story.

From the project directory, run `cp -n .env.example .env` and open `.env` in a text editor. Follow the steps for your chosen provider and leave unused entries blank.

### InstaGapi

1. Select **Start Free** and register for the **Basic** plan. [InstaGapi](https://www.instagapi.com/)
2. Sign in and generate an API key in your dashboard.
3. Copy the key into `.env` after `INSTAGAPI_API_KEY=`.

### Apify

1. Create a Free account or sign in. [Apify Console](https://console.apify.com/)
2. Open **Settings → API & Integrations → Personal API tokens**. Select **Create a new token**, name it `sticker-bot` and select **Create**. [Token instructions](https://docs.apify.com/integrations/api)
3. Copy the token before closing the dialog. Paste it into `.env` after `APIFY_API_KEY=`.

### HikerAPI

1. Register for an account and complete the Telegram verification to activate the trial. [HikerAPI signup instructions](https://hikerapi.com/faq)
2. Sign in and open **Tokens** in the dashboard to get your API key.
3. Copy the token into `.env` after `HIKERAPI_API_KEY=`.

Save `.env` and start or restart the bot with `npm start`. The startup line for Instagram stories shows `active` when a key is configured and outside its cooldown. Send a public video story link to your self-chat to test the key. Keep the values in your local `.env`, which Git ignores.

Existing installations can keep a private file named `instagapi`, `apify` or `hikerapi` in the active configuration directory. A nonempty environment key takes precedence over that provider's file.

For the runtime flow and module contracts, see the [architecture](docs/engineering/architecture.md). For product limits and outstanding device checks, see [requirements](REQUIREMENTS.md). For development conventions, see [AGENTS.md](AGENTS.md). Attribution for the audio sticker implementation is in [third-party licenses](THIRD-PARTY-LICENSES.md).

## License

Sticker Bot is available under the [MIT License](LICENSE).

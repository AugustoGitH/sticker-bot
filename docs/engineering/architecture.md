# Sticker Bot architecture

Sticker Bot is a modular Node.js application running on the owner's Linux machine. One listener holds the linked WhatsApp session. The local sender and offline converter reuse the same media code through separate entry points. Each capability has an owner under `src/` and modules call each other directly. The reasons for this topology and the Engineering Guide profile are recorded in [ADR 0001](../decisions/0001-local-modular-application.md).

## Source layout

```text
src/
  entrypoints/        Listener, local sender and offline converter
  modules/
    requests/         Chat interpretation, queue, duplicate tracking and clip prompts
    links/            Social downloads, story providers and quota handling
    media/            Conversion options, FFmpeg encoding and WebP metadata
    delivery/         Sticker upload, audio envelope and send policy
    whatsapp/         Linked-device connection, pairing and destination checks
  storage/            Encrypted session, process lock and filesystem paths
  runtime/            Terminal output and external process execution
```

## Reading a capability

Start at the capability's `index.ts` to see its public API. Application code imports that API through the package's native Node.js self-reference, for example `import { convertAndSend } from '@sticker-bot/modules/delivery'`. Within the capability, relative imports identify the implementation that owns each operation. Tests that inspect wire bytes or simulate a provider may import those internals directly.

Each category with consumers elsewhere has an `index.ts`. For example, the handler imports `DuplicateTracker` from `./stores/index.ts`, which reexports it from `./duplicateTracker/index.ts`. The module index can expose a narrower API than its categories. Implementations use direct sibling imports inside their category. Ambient declarations such as the QR terminal types load through TypeScript.

Use the following files for delivery changes.

| Change | Owner under `src/modules/delivery/` |
| --- | --- |
| Change the send sequence or acknowledgment handling | `main.ts` implements `convertAndSend`. |
| Change the data callers must supply | `types.ts` defines `SendRequest`. |
| Change the silent retry decision | `utils/shouldRetryWithoutAudio.ts` applies the policy using the WhatsApp restriction code in `constants.ts`. |
| Change audio upload or message encoding | `prepareSticker/main.ts` coordinates the upload. Its `utils/` folder owns envelope encoding and sidecar generation. Its `libs/` folder owns the Baileys encoder hook. Its private types and wire constants live in the same directory. |

Reserve source files at the root of a capability or compound operation for `index.ts`, `main.ts`, `types.ts` and `constants.ts`. Extracted helpers live under their owner. For example, `requests/factories/createRequestDependencies.ts` wires the production services and applies caller overrides. Pure formatting and predicates go under `utils/`, operations that coordinate I/O go under `services/`, and external library adapters go under `libs/`. Each `main.ts` contains its imports and one exported implementation at module scope. Move other module-level declarations to their owning category. Methods that operate on class state and callbacks that capture invocation state remain inside the implementation. A compound operation with its own contracts or helpers gets a directory and an `index.ts` that exposes what its parent needs. The module index publishes the operations that other capabilities consume. Keep named types and declarative constants in the closest owner's `types.ts` and `constants.ts`. Add these files when there are declarations to put in them.

The request handler groups compound implementations by responsibility. Message parsing lives in `requests/utils/parseMessage/`. The handler keeps duplicate history and outstanding clip prompts in `requests/stores/`, and builds its runtime dependencies in `requests/factories/`.

## Public modules and their consumers

Arrows point from the caller to the module it uses. The diagram follows production entry points and runtime imports. For the sequence of events during a request, see the runtime flow below.

```mermaid
flowchart LR
    bot["npm start"] --> requests
    bot --> whatsapp
    bot --> links
    send["npm run send"] --> delivery
    send --> media
    send --> whatsapp
    convert["npm run convert"] --> media
    convert --> links
    requests --> links
    requests --> media
    requests --> delivery
    requests --> whatsapp
    delivery --> media
    delivery --> whatsapp
```

| Module | Public operations | What callers use them for |
| --- | --- | --- |
| `requests` | `RequestHandler` | The listener instantiates the handler and passes owner-authored messages to `receive`. |
| `links` | `findLink`, `downloadLink`, `providerPool` | Requests and the offline converter recognize and download links. The listener reads the provider pool summary at startup. |
| `media` | `parseOptions`, `convertPhoto`, `convertVideo`, `ClipRequiredError` | Requests and both CLIs parse options. Delivery converts photos or videos. The offline converter calls `convertVideo` directly. The request handler catches `ClipRequiredError` to prompt for a range. |
| `delivery` | `convertAndSend`, `describeSticker`, `SendError`, `RESTRICTION_CODE` | Requests and the send CLI convert, send and describe a sticker. Requests uses the error and restriction code to pause external-chat sends. |
| `whatsapp` | `connect`, `isSelfChat`, `isAllowedDestination`, `waitForAck`, `logger` | The listener and send CLI connect. Requests checks ownership and destinations and uses the logger for media downloads. Delivery checks the destination and awaits the server acknowledgment. |

## Runtime flow

```mermaid
flowchart LR
    WA[WhatsApp] -->|owner messages| Listener[Listener]
    Listener --> Handler[Request handler]
    Handler -->|media or link| Input[Acquire local file]
    Input --> Delivery[Convert and send]
    Sender[Send CLI] --> Delivery
    Delivery --> Convert[Media conversion]
    Convert -->|WebP and optional Ogg| Delivery
    Delivery -->|relay sticker| WA
    Offline[Convert CLI] --> Convert
    Convert -->|offline result| Output[output/]
```

1. The listener connects through Baileys and passes outgoing account messages to `RequestHandler.receive`. The parser checks ownership, age, destination, command and media eligibility. It returns a request, an actionable error for the owner, or no action. A request carries its original destination and disappearing-message duration.
2. The handler suppresses duplicates, queues eligible work and obtains a local file from WhatsApp or a supported link. For social posts, the link module validates the URL and redirects before invoking yt-dlp. For public Instagram stories, the provider pool resolves a video URL and streams the media into the request directory.
3. Conversion produces a static or animated WebP and optional Ogg/Opus audio. If a long video needs a range, the converter raises `ClipRequiredError`. The handler prompts in the self-chat. A reply resumes the original request with new clip options and the original destination.
4. Delivery checks the destination, prepares and relays the sticker, and waits for a server acknowledgment. Audio format rejection permits a silent retry. Restriction code 463 stops further sends to other chats until restart. Status and errors go to the self-chat. The handler releases temporary files when its work settles.

## Module contracts and dependency direction

| Capability | Owner and contract | Change boundary |
| --- | --- | --- |
| WhatsApp connection | `modules/whatsapp/index.ts` exposes `connect`, the active `Connection` and `waitForAck`. `modules/whatsapp/pairing/main.ts` handles QR refresh. | Keep socket replacement, reconnect policy and server acknowledgments in the transport. The listener supplies the callback that dispatches messages. |
| Request interpretation | `modules/requests/utils/parseMessage/main.ts` maps a Baileys message and owner identity to `ParseResult`. `modules/media/types.ts` owns `Options` and `Clip`. | Keep chat authorization, quoted-message interpretation and destination identity here. The same option grammar serves chat and CLI inputs. |
| Request coordination | `modules/requests/main.ts` composes parsing, acquisition, delivery and owner feedback. `modules/requests/stores/duplicateTracker/main.ts` and `modules/requests/stores/pendingClips/main.ts` own their respective in-memory state. | Supply download and send dependencies at the handler boundary for offline tests. Keep queue and cross-chat policies with the handler. |
| Linked media acquisition | `modules/links/index.ts` exposes `downloadLink(link, directory)`. `modules/links/stories/main.ts` owns lookup, cache, cooldowns and CDN downloads. `modules/links/stories/providers/types.ts` defines the `Provider.query` contract. | A new story provider implements that contract and joins the ordered provider list. Keep provider response formats and credentials inside this capability. |
| Media conversion | `modules/media/index.ts` exposes `convertPhoto` and `convertVideo`. Both take a local file and options and return `ConversionResult`. `modules/media/webp/main.ts` owns frame measurement and EXIF metadata. | Keep FFmpeg and ffprobe calls here through `runtime/process.ts`. Both the offline CLI and WhatsApp delivery consume the same conversion result. |
| Sticker delivery | `modules/delivery/main.ts` owns `convertAndSend(connection, request)`, including destination validation and sound fallback. `modules/delivery/prepareSticker/main.ts` owns upload preparation, the audio sidecar and protobuf envelope. | Keep Baileys wire details inside delivery. Preserve ordinary message encoding and attribution when changing the audio envelope. |
| Local state and output | `storage/session.ts` encrypts credentials, `storage/session-lock.ts` enforces exclusive use, and `storage/storage-paths.ts` resolves current and legacy paths. `runtime/terminal.ts` controls console output. | Use the same paths and lock for processes opening a session. Import terminal handling first in each executable so dependency logs cannot expose keys. |

Entry points compose these capabilities. The offline converter can run without pairing. The send CLI uses delivery directly and targets the self-chat. Socket callbacks, prompts and queue state belong to the listener. Media conversion owns the `Sticker` type consumed by the delivery envelope. Delivery owns `SendRequest`, and intake adds chat context before acquisition supplies the local file. Its runtime contract is local files and bytes.

## State lifetime and failure behavior

| Lifetime | Owner | Recovery |
| --- | --- | --- |
| Process | Handler queue, duplicate history, pending clips, external-send counter and restriction flag | Survive socket reconnection within the running listener. Restart clears them. A pending clip then requires a new request. |
| Session | Encrypted Baileys credentials, separate encryption key and PID lock | Credentials survive restart. The lock prevents a second live process from replacing the connection and can reclaim a stale PID. Existing installations keep their legacy layout. |
| Provider | API key files, story URLs and quota cooldowns | Keys are read on demand. Cached URLs expire and provider cooldowns survive restart when disk writes succeed. |
| Conversion | Temporary input and encoder directories | The code that creates each directory cleans it up in `finally`. The offline CLI writes the requested result under `output/`. |

**Known limit on serial execution.** The handler races fulfillment against a three-minute deadline. If the deadline wins, the queue can advance while the earlier download, conversion or relay is still running. Strict serialization across timeouts would require cancellation or waiting for the underlying work to settle. This matters for any change that adds automatic retries.

## Verification

Run `npm run check` for the TypeScript contracts, mocked request and delivery flows, encrypted storage, provider rotation and real FFmpeg output. Authenticated self-chat delivery uses `npm run e2e` with the listener stopped. Device rendering and forwarding require phone checks. Product acceptance criteria live in [REQUIREMENTS.md](../../REQUIREMENTS.md).

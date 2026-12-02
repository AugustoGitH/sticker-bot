# Working on Sticker Bot

Read [README.md](README.md) for setup, chat behavior, storage locations and commands. Use [REQUIREMENTS.md](REQUIREMENTS.md) for product limits and phase boundaries.

## Repository conventions

- Write filenames, identifiers, comments, test descriptions, documentation, terminal output and WhatsApp messages in English. Preserve external API fields, protocol values and legacy storage names required to read existing installations.
- Use strict TypeScript, ES modules and explicit `.ts` extensions for local imports. Node runs the source directly. Keep dependency versions pinned in the manifest and lockfile.
- Import `src/runtime/terminal.ts` first in executable entry points and use its output helpers. Dependency console output can expose session keys.
- Import another capability through its public `@sticker-bot/modules/<name>` entry. Inside a capability, use relative imports. Keep named contracts in the owning `types.ts` and declarative constants in `constants.ts`. A compound operation keeps only imports and one exported implementation at module scope in `main.ts` and exposes its API through `index.ts`.
- Import or reexport category operations through their category’s `index.ts`. Use direct relative imports between siblings inside that category to avoid cycles.
- Reserve the root of a capability or compound operation for its entry points, types and constants. Place extracted pure helpers in `utils/`, dependency composition in `factories/`, I/O coordination in `services/` and library adapters in `libs/` under the closest owner.

## Where to make changes

Use the [architecture](docs/engineering/architecture.md) to find the owning module, its public contract, dependency direction and state lifetime.

Keep owner checks at message intake and destination checks at send time. Route prompts and errors to the self-chat. Preserve the explicit clip selection for long videos, disappearing-message expiration, external-chat send limits and cleanup of temporary media. Keep the license attribution with changes to the adapted sticker envelope, EXIF encoding or audio parameters.

Review the [security gates](SECURITY.md) when changing authorization, privacy, storage, downloads or delivery. Keep the documented enforcement and verification aligned with the implementation.

## Verification

Run `npm run check` from the project root. Place offline tests of a single capability in its own `tests/` directory. Keep related fixtures there. Put cross-module integration, end-to-end flows and repository-wide architecture checks in the root `test/` directory. Use the authenticated `test/e2e.ts` suite when real self-chat delivery is part of the task. It requires an existing pairing and exclusive access to the session. Phone rendering and forwarding need separate device checks.

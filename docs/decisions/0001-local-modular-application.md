# ADR 0001 — Local modular application

**Decision.** Keep Sticker Bot in one TypeScript package. Organize changes by capability and use the listener, sender and offline converter as composition points. The module contracts and state owners are defined in the [architecture](../engineering/architecture.md).

**Context.** The owner runs the bot on one computer. WhatsApp allows one active connection for the linked session, while the offline converter needs only local files and media tools. A separate HTTP backend would introduce another process, a network contract and a file transfer for an operation that both entry points can already call directly. A workspace would add package boundaries without an independently deployed consumer.

**Consequences.** Each entry point can reuse the converter. The listener owns scheduling and routing, and the delivery module owns WhatsApp send semantics. New capabilities start beside the code that owns their inputs and outputs. Revisit the package or process boundary if another application needs a separately released converter, or if a requirement for durable jobs changes how requests survive restarts.

**Engineering Guide profile.** Generated with the local Engineering Guide CLI 0.1.1. The selected profile describes a headless single application. Its `storage none` option selects no database adapter. The filesystem still holds the encrypted session, provider configuration and cache. The CLI's platform choices describe application frontends, so the Linux terminal needs no platform preset.

To reproduce the source templates, run the following from the Engineering Guide checkout with an empty scratch directory. The repository adopts the architecture documents from this profile. The full bootstrap also contains general workflow and agent templates.

```sh
node bin/engineering-guide.mjs init <scratch-directory> --name "Sticker Bot" \
  --structure single-app --platforms none --frontend none --backend none \
  --storage none --workflow solo --yes
```

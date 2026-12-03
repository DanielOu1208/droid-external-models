<h1 align="center">droid-models</h1>

<p align="center">
  <strong>Bring your own model providers to Factory Droid.</strong>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#usage">Usage</a> ·
  <a href="#providers">Providers</a> ·
  <a href="#how-it-works">How it works</a>
</p>

<p align="center">
  <a href="https://github.com/DanielOu1208/droid-external-models/releases/latest"><img src="https://img.shields.io/github/v/release/DanielOu1208/droid-external-models?style=flat&amp;label=release" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat" alt="MIT license"></a>
  <a href="#install"><img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-555?style=flat" alt="macOS and Linux"></a>
</p>

---

A terminal app for managing external BYOK providers in [Factory Droid](https://factory.ai). Add your API keys, browse live model catalogs straight from each provider's API, and tick the models you want. Droid reloads automatically.

*Independent project, not affiliated with or endorsed by Factory.*

<p align="center">
  <img src="docs/images/home.png" alt="droid-models home screen showing 61 built-in providers and the live provider inspector" width="820">
</p>

## Features

- **61 built-in providers.** OpenRouter, Anthropic, OpenAI, Google Gemini, DeepSeek, Groq, Together, xAI, Mistral, Meta, DeepInfra, Alibaba/Qwen, Zhipu/z.ai, MiniMax, Moonshot/Kimi, OpenCode Go & Zen, Vercel AI Gateway, and more, plus custom providers.
- **Live model catalogs.** Fetches directly from each provider's model API with [models.dev](https://models.dev) metadata for context windows, pricing, vision, and reasoning capabilities.
- **Fast TUI.** Split-pane provider inspector, instant `/` and `Ctrl+F` search, capability filters (`All`, `Ticked`, `Vision`, `Reasoning`), sorting (`Newest`, `Cheapest`, `Context`, `Name`), and clipboard paste (`Ctrl+V`) that auto-strips quotes, `Bearer `, and `KEY=` wrappers.
- **Safe by default.** Only touches entries it created in `~/.factory/settings.json`, backs up before writing, and keeps API keys out of Droid's settings file.
- **Zero extra dependencies.** Single standalone binary. No Bun, Node, or Git required.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/DanielOu1208/droid-external-models/main/install.sh | sh
```

Downloads the latest release, verifies its SHA-256 checksum, and installs `droid-models` to `~/.local/bin`. Run the same command again to update.

Supports **macOS** and **Linux (glibc)** on Intel and ARM. Windows is not supported.

<details>
<summary>Note on macOS Gatekeeper (manual downloads)</summary>

The macOS binaries are not signed with an Apple Developer ID. Installing via the `curl` line above is not affected; if you download a tarball manually in a browser, macOS may ask you to allow it in System Settings.

</details>

## Usage

```sh
droid-models
```

1. **Pick a provider** (press `/` or `Ctrl+F` to search) and press `Enter` or `a` to add your API key.
2. **Tick models** with `Space`. Filter by vision or reasoning with `Tab`, or sort by price and context with `S`.
3. **Sync to Droid** with `s` or `Esc`. Your ticked models appear right away under Custom Models in `/model`.

<p align="center">
  <img src="docs/images/models.png" alt="droid-models provider screen showing live OpenRouter models with capabilities, context limits, pricing, and model details" width="820">
</p>

### Keyboard shortcuts

| Key | Where | Action |
|---|---|---|
| `↑` `↓` / `j` `k` | Lists | Move cursor |
| `PgUp` `PgDn` / `Ctrl+U` `Ctrl+D` / `g` `G` | Lists | Page or jump to top / bottom |
| `/` or `Ctrl+F` | Either list | Search providers or models |
| `Tab` | Either list | Filter (`All` / `Connected`, or `All` / `Ticked` / `Vision` / `Reasoning`) |
| `S` | Provider | Sort models (`Newest` / `Cheapest` / `Context` / `Name`) |
| `Space` | Provider | Tick or untick a model |
| `Enter` | Home | Open provider |
| `a` / `d` | Home or Provider | Add or replace key (`a`) / remove key (`d`) |
| `Ctrl+V` | Key entry | Paste key from clipboard |
| `o` | Home or Provider | Open provider's API key page in your browser |
| `r` | Home or Provider | Refresh model catalog from provider API & models.dev |
| `s` | Home or Provider | Sync ticked models to Droid now |
| `i` / `c` | Home | Import existing keys (`i`) / clean up overlapping manual entries (`c`) |
| `,` | Home | Settings (reasoning effort, output token cap, daily sync, opt-in health check) |
| `Esc` / `q` | Anywhere / Home | Clear search or go back / quit |

### CLI commands

```sh
droid-models                      # launch the TUI
droid-models status               # show providers, keys, and synced models
droid-models sync [--dry-run]     # sync ticked models to Droid
droid-models schedule [--remove]  # toggle daily background sync (macOS)
droid-models key <provider>       # print a saved key (called by Droid's apiKeyHelper)
```

## Providers

61 standard API-key providers are built in, covering major inference APIs, routers, and regional coding plans. Subscription logins (Claude Pro/Max, ChatGPT Plus/Pro, GitHub Copilot, Cursor, Gemini CLI) are intentionally not bridged; standard API keys for Anthropic, OpenAI, and Google Gemini work directly.

<details>
<summary>Add a custom provider</summary>

Add entries under `customProviders` in `~/.config/droid-models/settings.json`:

```json
{
  "customProviders": [
    {
      "id": "my-provider",
      "label": "My Provider",
      "envNames": ["MY_PROVIDER_API_KEY"],
      "listUrl": "https://api.example.com/v1/models",
      "droidProvider": "generic-chat-completion-api",
      "baseUrl": "https://api.example.com/v1"
    }
  ]
}
```

`droidProvider` must be `generic-chat-completion-api`, `anthropic`, or `openai`. IDs and labels must be unique and not conflict with built-in providers. URLs must use `https://` (or `http://` on localhost).

</details>

## How it works

- **Only what you tick.** New models from a provider never show up in Droid uninvited, and a provider outage or rejected key never deletes models you already selected.
- **Keys stay out of Droid's config.** Saved in `~/.config/droid-models/keys.json` (`0600`, readable only by your user account). Droid fetches them on demand through `apiKeyHelper` (`droid-models key <provider>`).
- **Safe settings edits.** Only touches `customModels` entries created by `droid-models` in `~/.factory/settings.json`, saving a backup (`settings.json.droid-models.bak`) first. If you already had overlapping manual models, cleanup lets you migrate them safely while repointing any settings that referenced them.
- **Optional daily sync.** Refreshes context limits and pricing automatically at login and each morning on macOS (or run `droid-models sync` via cron on Linux).

<details>
<summary>Opt-in health check, Gemini tool-fix, and security notes</summary>

### Opt-in health check

Off by default. When enabled in Settings, `droid-models` sends a tiny test request to each ticked model (using your API keys, typically under 1¢ per model) so broken or retired models are kept out of Droid until they recover. Newly ticked models are checked once, working ones weekly, and failing ones at each sync. Account-level errors (rate limits, empty balance) never mark a model as failing.

### Gemini tool-schema fixer

Google's API rejects the standard `exclusiveMinimum` field in tool schemas that Droid sends. For Gemini models on Google and GMI Cloud, requests route through a tiny local helper process (starts on demand, stops after 30 idle minutes) that strips that field and injects your key locally.

*Shared-machine note:* On a multi-user computer, if that local helper crashes, another local account could bind port `47613` briefly before it restarts. It cannot obtain your provider API key (the local token is useless externally), though Droid could send prompts to that port until the helper restarts.

</details>

<details>
<summary>Build from source</summary>

Requires [Bun](https://bun.sh).

```sh
git clone https://github.com/DanielOu1208/droid-external-models.git
cd droid-external-models
bun install
bun run dev            # run from source
bun test               # run test suite
bun run build          # compile standalone binary in dist/
bun run install-local  # build and install to ~/.local/bin
```

Tagging a release (for example `v0.9.0`) triggers GitHub Actions to build, test, smoke-test all four targets (`darwin-arm64`, `darwin-x64`, `linux-arm64`, `linux-x64`), and publish the GitHub Release with SHA-256 checksums.

</details>

## License

MIT. See [LICENSE](LICENSE).

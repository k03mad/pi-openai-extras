[cmd-btw](https://github.com/k03mad/pi-cmd-btw/blob/master/README.md) · [cmd-context](https://github.com/k03mad/pi-cmd-context/blob/master/README.md)\
[prompt-code-audit](https://github.com/k03mad/pi-prompt-code-audit/blob/master/README.md) · [prompt-deps-rollout](https://github.com/k03mad/pi-prompt-deps-rollout/blob/master/README.md)\
[tool-background](https://github.com/k03mad/pi-tool-background/blob/master/README.md) · [tool-reload](https://github.com/k03mad/pi-tool-reload/blob/master/README.md) · [tool-subagent](https://github.com/k03mad/pi-tool-subagent/blob/master/README.md) · [tool-todo](https://github.com/k03mad/pi-tool-todo/blob/master/README.md) · [tool-web](https://github.com/k03mad/pi-tool-web/blob/master/README.md)\
[ui-bell](https://github.com/k03mad/pi-ui-bell/blob/master/README.md) · [ui-clean-copy](https://github.com/k03mad/pi-ui-clean-copy/blob/master/README.md) · [ui-edit](https://github.com/k03mad/pi-ui-edit/blob/master/README.md) · [ui-editor](https://github.com/k03mad/pi-ui-editor/blob/master/README.md) · [ui-footer](https://github.com/k03mad/pi-ui-footer/blob/master/README.md) · [ui-rounded](https://github.com/k03mad/pi-ui-rounded/blob/master/README.md) · [ui-shell](https://github.com/k03mad/pi-ui-shell/blob/master/README.md) · [ui-sidebar](https://github.com/k03mad/pi-ui-sidebar/blob/master/README.md)\
[session-memory](https://github.com/k03mad/pi-session-memory/blob/master/README.md) · [session-name](https://github.com/k03mad/pi-session-name/blob/master/README.md) · [session-temp](https://github.com/k03mad/pi-session-temp/blob/master/README.md)\
[agents-md](https://github.com/k03mad/pi-agents-md/blob/master/README.md) · [config-backup](https://github.com/k03mad/pi-config-backup/blob/master/README.md) · **`openai-extras`**

# [Pi OpenAI Extras](https://pi.dev/packages/@k03mad/pi-openai-extras)

Configure OpenAI models, generate images and sound, and analyze audio and video in [Pi](https://pi.dev).

![OpenAI model settings and tool switches in Pi](https://raw.githubusercontent.com/k03mad/pi-openai-extras/master/screenshot.svg)

## Install

```bash
pi install npm:@k03mad/pi-openai-extras
```

Use `/login` to sign in with ChatGPT and select an `openai` or `openai-codex` model. Media tools require an `openai-codex` login, even in an `openai` chat. API keys do not enable the extension.

## Usage

Run `/openai` to change preferences. [Fast mode](https://developers.openai.com/codex/speed/) requests priority and may use more of your allowance. The `fast` indicator means priority was requested, not guaranteed. Default verbosity leaves Pi’s choice unchanged.

Ask Pi to use the tools directly or in Code Mode:

- `openai_image` — create a PNG or edit one using up to five local files, public HTTPS links or recent chat images. Animated GIFs require [ImageMagick](https://imagemagick.org/) (`magick`).
- `openai_sound` — generate WAV effects, music or speech. Ask for available voices or continue a clip using its private `.dat` file.
- `openai_media` — transcribe or analyze audio (up to 25 MiB), or inspect video (up to 100 MiB, 60 seconds and 60 frames per request). Selecting a time range still uploads the whole file to OpenAI.

Tools send their inputs to OpenAI. Generated files go to the working directory unless you specify a new path. Existing files are never overwritten.

## Configuration

`/openai` saves only non-default preferences in `~/.pi/agent/ext-config.json`. For example:

```json
{
  "openai-extras": {
    "fast": true,
    "verbosity": "low",
    "tools": {"sound": false}
  }
}
```

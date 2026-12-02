# Pulse Squared plugins

The official plugins for Pulse Squared, the Android app for G-Shock watches. The app lists them under
Routines > Plugins > Available; a plugin installs off, you turn it on on its page.

| Plugin | What it does | Needs |
|---|---|---|
| [GitHub notifications](github_notifications) | New GitHub notifications on the watch, in three sources (Reviews and mentions, Comments and updates, CI). Read only. | A GitHub token with access to notifications |

Each plugin is one folder with `manifest.yaml` and `index.js`. Tests: `node --test test/*.test.mjs`.

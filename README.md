# Pulse Squared plugins

The official plugins for Pulse Squared, the Android app for G-Shock watches. The app lists them under
Routines > Plugins > Available; a plugin installs off, you turn it on on its page.

| Plugin | What it does | Needs |
|---|---|---|
| [GitHub notifications](github_notifications) | New GitHub notifications on the watch, in three sources (Reviews and mentions, Comments and updates, CI). Read only. | A GitHub token with access to notifications |
| [Weather](weather) | Rain ahead, pollen and air quality on the watch; conditions (rain within 15, 30 or 60 min, colder than, windy, poor air, pollen high) and the trigger Rain starts within 15 min. Open-Meteo, no account. | The phone's coarse location |

Each plugin is one folder with `manifest.yaml` and `index.js`. Tests: `node --test test/*.test.mjs`.

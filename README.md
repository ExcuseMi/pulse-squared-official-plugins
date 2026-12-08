# Pulse Squared plugins

The official plugins for Pulse Squared, the Android app for G-Shock watches. The app lists them under
Routines > Plugins > Available; a plugin installs off, you turn it on on its page.

| Plugin | What it does | Needs |
|---|---|---|
| [GitHub notifications](github_notifications) | New GitHub notifications on the watch, in three sources (Reviews and mentions, Comments and updates, CI). Read only. | A GitHub token with access to notifications |
| [Stress](stress) (beta) | Stress minutes estimated from heart rate while you sit still (per hour and per day), an energy level from 0 to 100, an optional breathing prompt on the watch and a morning check of last night's HRV and resting heart rate against your own normal. An estimate, not a medical measure. | The watch's heart rate, steps, energy and sleep history |
| [Weather](weather) | Rain ahead, pollen and air quality on the watch; conditions (rain within 15, 30 or 60 min, colder than, windy, poor air, pollen high) and the trigger Rain starts within 15 min. Open-Meteo, no account. | The phone's coarse location |

Each plugin is one folder with `manifest.yaml` and `index.js`. Tests: `node --test test/*.test.mjs`.

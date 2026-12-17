# Pulse Squared plugins

The official plugins for Pulse Squared, the Android app for G-Shock watches. The app lists them under
Routines > Plugins > Available; a plugin installs off, you turn it on on its page.

| Plugin | What it does | Needs |
|---|---|---|
| [Prayer times](prayer_times) (beta) | The prayer times of one tradition (Islam, Judaism, Christianity, Sikhism, Bahá'í Faith, Hinduism, Zoroastrianism) for routines: the moment Prayer time (at the time or minutes before), the conditions Prayer time now and Next prayer within, a suggested watch message, and today's times on its page and Today. Worked out on the phone, no network. | The phone's coarse location |
| [Weather](weather) | For your routines: rain, snow or hail coming (15 min to 3 h before), rain today, pollen high today, poor air today, and conditions (raining, rain within, colder than, windy, poor air, pollen high); a suggested rain warning; sends nothing to the watch by itself. Open-Meteo, no account. | The phone's coarse location |

Each plugin is one folder with `manifest.yaml` and `index.js`. Tests: `node --test test/*.test.mjs`.

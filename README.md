# Pulse Squared plugins

The official plugins for Pulse Squared, the Android app for G-Shock watches. The app lists them under
Routines > Plugins > Available; a plugin installs off, you turn it on on its page.

| Plugin | What it does | Needs |
|---|---|---|
| [Prayer times](prayer_times) (beta) | The prayer times of one tradition (Islam, Judaism, Christianity, Sikhism, Bahá'í Faith, Hinduism, Zoroastrianism) for routines: the moment Prayer time (at the time or minutes before), the conditions Prayer time now and Next prayer within, a suggested watch message, and today's times on its page and Today. Worked out on the phone, no network. | The phone's coarse location |
| [Stress](stress) (beta) | Stress minutes estimated from heart rate while you sit still, against your own usual heart rate for that hour (per hour and per day; learns for a few days first), a night check of your sleeping heart rate (lower, normal or higher than your last 14 nights), the trigger Stress minutes in an hour and the conditions Stress minutes this hour above and Last night's heart rate higher than usual for routines (a suggested breathing reminder; nothing sent by itself). An estimate, not a medical measure. | The watch's heart rate, steps, workouts and sleep history |
| [Weather](weather) | For your routines: rain, snow or hail coming (15 min to 3 h before), rain today, pollen high today, poor air today, and conditions (raining, rain within, colder than, windy, poor air, pollen high); a suggested rain warning; sends nothing to the watch by itself. Open-Meteo, no account. | The phone's coarse location |

Each plugin is one folder with `manifest.yaml` and `index.js`. Tests: `node --test test/*.test.mjs`.

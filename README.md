# Pulse Squared plugins

The official plugins for Pulse Squared, the Android app for G-Shock watches. The app lists them under
Routines > Plugins > Available; a plugin installs off, you turn it on on its page.

| Plugin | What it does | Needs |
|---|---|---|
| [Calories](calories) (beta) | What you ate against what your watch says you burned, per day: quick add, one tap for foods you had before, a barcode lookup at Open Food Facts, a fixed goal or burned minus a margin, a 30-day chart, a Today card and the condition Food entered today (a suggested routine reminds at 20:00). Entries are the app's food data (other plugins, Export data, Health Connect). | The watch's energy (kcal) per day; the camera for a barcode |
| [Prayer times](prayer_times) (beta) | The prayer times of one tradition (Islam, Judaism, Christianity, Sikhism, Bahá'í Faith, Hinduism, Zoroastrianism) for routines: the moment Prayer time (at the time or minutes before), the conditions Prayer time now and Next prayer within, a suggested watch message, and today's times on its page and Today. Worked out on the phone, no network. | The phone's coarse location |
| [Stress](stress) (beta) | Stress minutes estimated from heart rate while you sit still (per hour and per day), an energy level from 0 to 100, the trigger High stress for 10 to 45 min for routines (a suggested breathing reminder; nothing sent by itself) and a morning check of last night's HRV and resting heart rate against your own normal. An estimate, not a medical measure. | The watch's heart rate, steps, energy and sleep history |
| [Weather](weather) | For your routines: rain, snow or hail coming (15 min to 3 h before), rain today, pollen high today, poor air today, and conditions (raining, rain within, colder than, windy, poor air, pollen high); a suggested rain warning; sends nothing to the watch by itself. Open-Meteo, no account. | The phone's coarse location |

Each plugin is one folder with `manifest.yaml` and `index.js`. Tests: `node --test test/*.test.mjs`.

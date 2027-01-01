# Weather

Weather for your routines, from the free Open-Meteo forecast (no account; "Weather data by Open-Meteo.com", CC BY 4.0).
It sends nothing to the watch by itself: every rain, pollen or air quality message is a routine under Routines (the
app suggests a few), so the person sees and changes all of them in one place.

- Moment `precipitation` "Rain or snow coming": each spell ahead (48 h) with `kind` (rain, snow or hail), `start` and
  `end`; the app fires it `before` (15 min to 3 h) the start, for the `kinds` picked. The 15-minute steps where they
  reach (6 h), then the hours. A start that moves up to 90 min is the same spell.
  The steps are the mean of the models with real 15-minute rain that cover the place, wet from 0.1 mm: DWD ICON-D2
  (Central Europe, Belgium and the Netherlands included) and Météo-France AROME HD (France and around it, about 5 h ahead).
  Elsewhere they are Open-Meteo's best match: real steps in North America, and where only
  hours exist the hour split in four, so the start is then the whole hour. A start is a forecast, often half an hour
  off: the suggested message says "about 18:00".
  Rain that starts again after a dry break of at most an hour is the same rain: no new moment, and `end` is the end
  after the breaks. This also holds when a new forecast calls the last steps dry and after a restart, within 25 km.
  Snow after rain, or hail after rain or snow, is a moment of its own after such a break. "Rain within" and `raining`
  still follow the forecast step by step.
- Triggers (event): `rain_today` at the check time `at` a routine sets (08:00 by default) when rain or snow comes
  before 22:00 (values `start`, `forecast` "Rain 14:00 to 17:00"); `pollen_high_today` (param `kinds`, value `types`)
  and `air_poor_today` (value `level`), once a day each from 07:00 about the rest of the day.
- Facts and conditions: `raining`; `rain_at` (time: the start of the next spell, the forecast's end when it stays dry,
  the current spell's start while it is wet now) with "Rain within {n}" (the app turns it at its edges); `temperature` with "Colder than {n}";
  `windy` (gusts from 50 km/h); `air_poor` (European AQI over 60); `pollen_high` and
  `pollen_high_<alder|birch|grass|mugwort|olive|ragweed>`. Unknown (not "no") without a fresh forecast (older than 3 h)
  or data for now.
- Suggestion (off until turned on): a watch message 15 min before rain, snow or hail while not home and not asleep.
- No settings.
- Network: only `api.open-meteo.com` and `air-quality-api.open-meteo.com`. The forecast at most hourly (sooner after
  a move over 5 km, never twice within 10 min); the 15-minute rain steps once per quarter, all models in one
  request. The phone's coarse location
  is rounded to 0.05 degree (about 5 km) and never logged. Several watches at once: one forecast for all of them, each
  watch gets its own triggers and conditions.
- Failures: offline or HTTP errors keep the kept forecast (within 25 km) and try again after 10 min; an answer that is
  not Open-Meteo's is a failure; no location uses the kept forecast; HTTP 429 waits its Retry-After (at most 6 h) or 1 h.
  HTTP 400 (a rain model Open-Meteo no longer knows): a day without the two models, with the best match alone.

## Differences from the built-in weather

Parity was checked by running the inputs and expected values of the app's own weather tests (facts, rain ahead,
pollen, air quality, parsing, schedule, rain check) against this plugin: `test/weather.test.mjs`. Where it differs:

1. The rain check (15-minute steps) runs every quarter while the plugin is on; the built-in runs it only while a
   routine or rule uses a rain condition (a plugin cannot see that). About 4 small requests an hour more.
2. Timing: the plugin runs on the app's 15-minute timer (in the background up to 15 min late), when it starts and
   when the watch connects; the built-in has an exact alarm just after each quarter. Rain conditions
   and triggers can come later.
3. Day boundaries (08:00, 22:00, the morning check, the date of a day) use the forecast place's UTC offset, not the
   phone's time zone. The same unless the phone and the place differ, or a DST change falls in the 2 days. Clock
   times in fields use the app's format (time zone, 12/24 h) like the built-in.
4. Location comes from the plugin's `PHONE_LOCATION` permission (2 decimals), then rounded to 0.05 like the built-in.
5. Requests leave out wind speed, PM2.5 and PM10 (no condition or trigger uses them).
6. HTTP 429 waits its Retry-After or an hour (built-in: any failure, 10 min). After a failed, spaced or rate-limited
   forecast load no rain check runs in the same run (built-in asks anyway).
7. "Colder than" takes any whole degree in °C. Conditions show under the plugin's name, without the built-in's groups
   (Rain, Temperature, Pollen, Wind and air).
8. Messages: none. The built-in sent Rain ahead, pollen and air quality messages itself; here they are triggers and
   the person's routines send what they want (the leave-home check is a routine on leaving with "Rain within 3 h").
9. While on, it always fetches hourly; the built-in fetches only while one of its messages is on or a rule uses it.
10. Rain coming: the built-in told rain starting at the next hour, once an hour from the hours; here each spell is a
    moment the app fires at its own time, from the 15-minute steps where they reach.
11. Rain today: checked at each time a routine sets (any time; built-in: one setting).
12. Log: one line with the facts that changed (built-in: a line per fact after each fetch). No Remote help part.
13. Rain, its chance, snow and hail of an hour or a step count for the time before the one Open-Meteo names ("preceding
    hour sum"); the built-in and this plugin up to 0.2.3 took them for the time after it, an hour or a quarter late.
14. Its page shows the temperature now, the main conditions and the Open-Meteo credit; the built-in page also had the
    location state, last fetch and settings.

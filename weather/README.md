# Weather

Weather for your routines, from the free Open-Meteo forecast (no account; "Weather data by Open-Meteo.com", CC BY 4.0).
It sends nothing to the watch by itself: every rain, pollen or air quality message is a routine under Routines (the
app suggests a few), so the person sees and changes all of them in one place.

- Conditions (same ids as the built-in): `rain_within_15`, `_30`, `_60`, `_120`, `_180`; `colder_than_0`, `_5`, `_10`;
  `windy` (gusts from 50 km/h); `air_poor` (European AQI over 60); `pollen_high` and
  `pollen_high_<alder|birch|grass|mugwort|olive|ragweed>`. Unknown (not "no") without a fresh forecast (older than 3 h)
  or data for now.
- Triggers:
  - `rain_starts_<15|30|60|120|180>` "Rain starts within ...": once per spell of rain or snow for each window, while it
    is dry now, at any time of day (a routine's conditions decide the rest). Field `start`: the start as a clock time
    in the app's format ("14:25"). The minutes come last in each name, so the app shows them as one trigger with a
    minutes choice.
  - `rain_today` "Rain today": at the morning check time when rain or snow comes before 22:00. Fields `start` and
    `forecast` (the first spell in words, "Rain 14:00 to 17:00").
  - `pollen_high_today` (field `types`, "birch, grass") and `air_poor_today` (field `level`, "poor" or "very poor"):
    once a day each from 07:00, about the rest of the day until 22:00.
- Settings: the morning check time (06:00 to 10:00, every half hour).
- Network: only `api.open-meteo.com` and `air-quality-api.open-meteo.com`. The forecast at most hourly (sooner after
  a move over 5 km, never twice within 10 min); the 15-minute rain steps once per quarter. The phone's coarse location
  is rounded to 0.05 degree (about 5 km) and never logged. Several watches at once: one forecast for all of them, each
  watch gets its own triggers and conditions.
- Failures: offline or HTTP errors keep the kept forecast (within 25 km) and try again after 10 min; an answer that is
  not Open-Meteo's is a failure; no location uses the kept forecast; HTTP 429 waits its Retry-After (at most 6 h) or 1 h.

## Differences from the built-in weather

Parity was checked by running the inputs and expected values of the app's own weather tests (facts, rain ahead,
pollen, air quality, parsing, schedule, rain check) against this plugin: `test/weather.test.mjs`. Where it differs:

1. The rain check (15-minute steps) runs every quarter while the plugin is on; the built-in runs it only while a
   routine or rule uses a rain condition (a plugin cannot see that). About 4 small requests an hour more.
2. Timing: the plugin runs on the app's 15-minute timer (in the background up to 15 min late), when it starts, when a
   setting changes and when the watch connects; the built-in has an exact alarm just after each quarter. Rain conditions
   and triggers can come later.
3. Day boundaries (08:00, 22:00, the morning check, the date of a day) use the forecast place's UTC offset, not the
   phone's time zone. The same unless the phone and the place differ, or a DST change falls in the 2 days. Clock
   times in fields use the app's format (time zone, 12/24 h) like the built-in.
4. Location comes from the plugin's `PHONE_LOCATION` permission (2 decimals), then rounded to 0.05 like the built-in.
5. Requests leave out wind speed, PM2.5 and PM10 (no condition or trigger uses them).
6. HTTP 429 waits its Retry-After or an hour (built-in: any failure, 10 min). After a failed, spaced or rate-limited
   forecast load no rain check runs in the same run (built-in asks anyway).
7. "Colder than" names show both units ("0 °C (32 °F)"); the built-in shows the app's unit. Conditions show under the
   plugin's name, without the built-in's groups (Rain, Temperature, Pollen, Wind and air).
8. Messages: none. The built-in sent Rain ahead, pollen and air quality messages itself; here they are triggers and
   the person's routines send what they want (the leave-home check is a routine on leaving with "Rain within 3 h").
9. While on, it always fetches hourly; the built-in fetches only while one of its messages is on or a rule uses it.
10. Rain starts: the built-in told rain starting at the next hour, once an hour from the hours; these triggers fire
    for each window every run, from the 15-minute steps where they cover it.
11. Morning check time is a choice of half hours from 06:00 to 10:00 (built-in: any time).
12. Log: one line with the conditions that changed (built-in: a line per fact after each fetch). No Remote help part.
13. Its page shows the temperature now, the main conditions and the Open-Meteo credit; the built-in page also had the
    location state, last fetch and settings (the settings are on the plugin's page here).

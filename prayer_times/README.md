# Prayer times (beta)

The moments of one tradition, worked out on the phone from its coarse location (no network): a watch message at each
moment switched on (sources At the time and Reminder before: on/off, alert pattern and When rule are set there),
the conditions `prayer_now` and `next_within_5`, `_15`, `_30`, and today's times on its page and Today.

- Sun: the Astronomical Almanac's low precision formulas (as NOAA and Meeus), each event worked out at its own time.
  Tested within a minute of AlAdhan, Diyanet, Kemenag and Hebcal times (`test/prayer_times.test.mjs`).
- Islam: methods MWL, ISNA, Egyptian, Karachi, Umm al-Qura (Isha 120 min in Ramadan), Dubai, Qatar, Kuwait, Singapore,
  Diyanet, Tehran. Automatic by country uses rough boxes per country: near a border it may pick a neighbour's method.
  Ramadan from the tabular Hijri calendar, with a setting of -2 to +2 days for local moon sighting.
- Judaism: GRA hours (sunrise to sunset), tzeit at 8.5 degrees; no holiday candle lighting yet.
- Bahá'í: Naw-Ruz from the March equinox and Tehran's sunset, 2026 from the published date.
- Zoroastrianism: Uzerin at solar noon + 3 h, Ushahin at solar midnight, Rapithwin 21 March to 22 October (Fasli).
- Delivery: the app runs plugin timers every 15 min (later in the background); a moment within 15 min gets a timer to
  its minute while the app runs. Up to 20 min late is still sent. The watch's own alarms are not open to plugins.
- Your night: on by default, so a moment in your night (like Fajr) also gives a message; switch it off to keep the watch's night window (else 22:00 to 09:30) quiet.

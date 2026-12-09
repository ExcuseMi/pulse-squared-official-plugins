# Prayer times (beta)

The moments of one tradition, worked out on the phone from its coarse location (no network): a watch message at each
moment switched on (sources At the time and Reminder before: on/off, alert pattern and When rule are set there),
the conditions `prayer_now` and `next_within_5`, `_15`, `_30`, and today's times on its page and Today.

- Sun: the Astronomical Almanac's low precision formulas (as NOAA and Meeus), each event worked out at its own time.
  Tested within a minute of AlAdhan, Diyanet, Kemenag and Hebcal times (`test/prayer_times.test.mjs`).
- Islam: methods MWL, ISNA, Egyptian, Karachi, Umm al-Qura (Isha 120 min in Ramadan), Dubai, Qatar, Kuwait, Singapore,
  Diyanet, Tehran. Automatic by country uses rough boxes per country: near a border it may pick a neighbour's method.
  Iran uses Tehran, Japan MWL. Ramadan from the tabular Hijri calendar, with a setting of -2 to +2 days for local moon sighting.
- Judaism: GRA hours (sunrise to sunset), tzeit at 8.5 degrees; no holiday candle lighting yet. Where the sun does not
  get 8.5 degrees low (far north in summer) there is no Maariv or Havdalah that day; the page says so.
- Bahá'í: Naw-Ruz from the March equinox and Tehran's sunset, 2026 from the published date.
- Zoroastrianism: Uzerin at solar noon + 3 h, Ushahin at solar midnight, Rapithwin 21 March to 22 October (Fasli).
- Delivery: the app runs plugin timers every 15 min (later in the background), and the plugin also runs when it starts,
  when a setting changes and when the watch connects or sends values; a moment within 15 min gets a timer to its minute while the
  app runs. Up to 20 min late is still sent, also when the watch was not connected at the moment. The conditions follow
  the same runs, so in the background they may switch up to 15 min late (unknown, never wrong, once they run out).
  The watch's own alarms are not open to plugins. Several watches at once: each instance sends to its own watch, with
  that watch's night.
- Your night: off by default, so no message in the watch's night window or bedtime to wake-up (else 22:00 to 09:30,
  judged at the time the message goes out); switch Also during your night on for Fajr and the like. The When rule of
  At the time (by default not while asleep or driving) holds as well.
- Kept on the phone (storage, part of Export data): the place rounded to about 5 km, the tradition, the moments switched
  on, own times and minutes, and which moments were sent in the last 2 days. Logs name kinds and counts only, never a
  moment, the tradition or the location.

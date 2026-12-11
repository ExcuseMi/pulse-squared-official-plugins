# Prayer times (beta)

The moments of one tradition, worked out on the phone from its coarse location (no network), for routines: the moment
`prayer`, the conditions Prayer time now and Next prayer within, and today's times on its page and Today. The plugin
sends nothing itself.

- Moment `prayer`: params `prayers` (My prayers, every moment, or single moments of the tradition; options from
  `options.set`) and `before` (0, 5, 10, 15 or 30 min, several at once); still fired up to 15 min late. Key: the
  moment's id, each its own also at the same minute as another (`maariv` and `havdalah` are two messages, as calendar
  events); attrs `prayers` its id plus `mine` when in My prayers; instant: the real time at the place, so a
  moment worked out again after travel is its own occurrence when it moved over 10 min. Values `name`, `time`, `next`
  ("Next: Maghrib 18:45"). Published from 15 min ago to at least 48 h ahead, again when it changes.
- My prayers: the switches on its page (defaults per tradition). They tag moments with `mine` and are what the
  conditions count (Sunrise and Imsak are marks, never counted).
- Facts: `prayer_now` (for "Prayer time now lasts", a setting) and `next_prayer_at` (time: the next of My prayers,
  until it comes) with "Next prayer within {n}"; the app turns that condition at its edges itself. Set again each run
  (every 15 min, plus a timer to each change within 15 min while the app runs).
- Suggestion (off until turned on): a watch message at each of My prayers, with the next one, not while asleep.
- Sun: the Astronomical Almanac's low precision formulas (as NOAA and Meeus), each event worked out at its own time.
  Tested within a minute of AlAdhan, Diyanet, Kemenag and Hebcal times (`test/prayer_times.test.mjs`).
- Islam: methods MWL, ISNA, Egyptian, Karachi, Umm al-Qura (Isha 120 min in Ramadan), Dubai, Qatar, Kuwait, Singapore,
  Diyanet, Tehran. Automatic by country uses rough boxes per country: near a border it may pick a neighbour's method.
  Iran uses Tehran, Japan MWL. Ramadan from the tabular Hijri calendar, with a setting of -2 to +2 days for local moon
  sighting. Far north or south, Fajr and Isha follow the high latitude rule; where the sun does not rise or set at all
  that day there is no Sunrise, Maghrib or Isha (no fallback); the page names what is left out.
- Judaism: GRA hours (sunrise to sunset), tzeit at 8.5 degrees; no holiday candle lighting yet. Where the sun does not
  get 8.5 degrees low (far north in summer) there is no Maariv or Havdalah that day; the page says so.
- Bahá'í: Naw-Ruz from the March equinox and Tehran's sunset, 2026 from the published date.
- Zoroastrianism: Uzerin at solar noon + 3 h, Ushahin at solar midnight, Rapithwin 21 March to 22 October (Fasli).
- Kept on the phone (storage, part of Export data): the place rounded to about 5 km, the tradition, My prayers, own
  times and minutes, and the last published moments. Logs name kinds and counts only, never a moment, the tradition or
  the location.

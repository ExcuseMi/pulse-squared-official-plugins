# Stress (beta)

Stress minutes estimated from the heart rate while you sit still, against your own usual heart rate for that hour of
the day, per hour and per day; a night check of your sleeping heart rate against your last 14 nights; a trigger and two
conditions for routines. An estimate, not a medical measure. It sends nothing to the watch by itself.

- Still: the watch gives steps per hour only, so a sample counts as still in an hour of at most 100 steps, not asleep,
  not in a workout, not in the 10 min after an hour with more steps or after a workout (nor in the last 5 min before
  such an hour). Energy (kcal) is not used. Without last night from the watch the morning is not still (it may be sleep).
- Baseline: per hour of the day, the median of the still samples of the 14 days before (that hour, else with the hours
  next to it), once there are 30 of them from 3 days. Until then the day shows "learning" and nothing else.
- Stress minute: a still sample at least 10 bpm (or twice the hour's spread) and at most 35 bpm above the baseline, in a
  run of 3 or more (about 6 min). More than 35 bpm while still is taken as effort without steps (cycling).
- Night check: the lowest 30 min of heart rate asleep against the median of the 14 nights before (at least 5): lower,
  normal or higher (3 bpm or 1.5 times the nights' spread), with the difference. The watch's HRV the same way when the
  night has one (5 ms).
- Trigger `stress_hour` "Stress minutes in an hour" (event, param `minutes`: 10, 15, 20 or 30, `match: plugin`): once per
  clock hour for each N a routine uses, when the hour holds N stress minutes (the hour before too, in the first 20 min of
  the next, as the watch's samples come late); tagged `{minutes: [N]}`, value `minutes`.
- Conditions: `stress_hour_above` (fact `hour_stress`, this hour's stress minutes, 0 while learning) and
  `night_hr_higher` (fact `night_hr_higher`, today's night check; false without one).
- Suggestion (off until turned on): a breathing reminder on the watch when an hour holds 20 stress minutes, not while
  asleep, driving or in Do Not Disturb.
- Runs: the first run scores today and the 14 days before, then the rest of the 30 day chart; each run today and
  yesterday; on a health read days 2 to 6 back again when their data changed.
- Logs: in the plugin's own log on the phone only, without heart rates or HRV values.

# Stress (beta)

Stress minutes estimated from the heart rate while you sit still (per hour and per day), an energy level from 0 to 100,
an optional breathing prompt on the watch and a morning check of last night's HRV and resting heart rate. An estimate,
not a medical measure.

- Stress: each heart rate sample as % of the heart rate reserve above your usual resting heart rate (the middle of the
  14 days before). Hours with many steps or high energy, the 15 min after them, workouts and sleep do not count. A day
  without a heart rate while still shows "-", not 0.
- Energy (on by default): the evening before plus a share of what it lacked that the night gave back (length, recharge,
  HRV); awake time, activity and stress use it, calm moments fill it. Without last night's sleep it waits.
- Breathing prompt (off by default): after 10 to 45 min of high stress while still, at most once every 2 h. Never at
  night (22:00 to 09:00, and the watch's night window and bedtime to wake-up), asleep, driving or on Do Not Disturb.
- Morning check: 2 days in a row of low HRV and high resting heart rate give one advice line, on that day only.
- Late data: on each health read the days 2 to 6 back are scored again when their heart rate or hours changed.
- First run: the page fills when the plugin starts; a changed setting is worked out at once (energy switched on scores
  the last days again).
- Several watches at once: each instance uses its own watch's heart rate, body profile and night window.
- Logs: in the plugin's own log on the phone only, without heart rates or HRV values.

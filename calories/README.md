# Calories (beta)

What you ate against what the watch says you burned, per day: left or over today, a meter against the goal, a 30-day
chart of eaten and burned (also the Today card), the average eaten over the last 7 days, today's entries (remove from
the row menu) and the foods you had before under Often and Recent (tap to add again).

- Adding: quick add (energy, with an optional name; a named food is remembered), or scan a barcode and pick a portion
  or grams.
- Burned: the watch's energy as it is, already the day's total (resting included); nothing is added to it. An estimate.
- Goal: fixed (default 2000 kcal) or burned so far minus a margin (default 500 kcal; the fixed goal until the watch
  has a value).
- Data: entries are the app's food data (`food.add`), seen by other plugins with `food` history, Export data, the
  backup and Health Connect. Storage keeps only caches: recent foods and looked-up products.
- Network: only a scanned barcode goes to `world.openfoodfacts.org` (data ODbL), once per product; kcal per 100 g,
  from kJ when only that is given; above 900 kcal per 100 g is refused as wrong. Not found or no answer: a note,
  use quick add.
- Units: the page shows and takes the app's unit (kcal or kJ); entries and settings are in kcal.
- Reminder (off by default): a phone notification at 20:00 when nothing is entered that day.

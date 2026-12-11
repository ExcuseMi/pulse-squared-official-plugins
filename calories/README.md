# Calories (beta)

What you ate against what the watch says you burned, per day: left or over today, a meter against the goal, a 30-day
chart of eaten and burned (also the Today card), the average eaten over the last 7 days, today's entries (this plugin's own
ones can be removed from the row menu) and the foods you had before under Often and Recent (tap to add again).

- Adding: quick add (energy, with an optional name; a named food is remembered), or scan a barcode and pick a portion
  or grams.
- Burned: the watch's energy as it is, already the day's total (resting included); nothing is added to it. An estimate.
  Only a read of today counts: after midnight it says "not read yet" until the watch is read again.
- Goal: fixed (default 2000 kcal) or the day's burned minus a margin (default 500 kcal). The day's burned is burned so
  far, but at least the average of the last 7 days, so a morning is not "over"; the fixed goal while neither is known.
- Data: entries are the app's food data (`food.add`), seen by other plugins with `food` history, Export data, the
  backup and Health Connect. Storage keeps only caches: recent foods and looked-up products.
- Network: only a scanned barcode goes to `world.openfoodfacts.org` (data ODbL), asked again after 30 days (at most
  300 kept); kcal per 100 g or 100 ml (drinks in ml), from kJ when only that is given; a name is cut at 100
  characters; above 900 kcal per 100 g is refused as wrong. Not found or no answer: a note, use quick add.
- Units: the page shows and takes the app's unit (kcal or kJ); entries and settings are in kcal.
- Fact `entered_today` (any food of today, valid to midnight) with the condition "Food entered today". The reminder is
  a suggested routine (off until turned on): at 20:00, when nothing is entered, a phone notification. The plugin sends
  nothing itself.
- Several watches at once: burned is each instance's own watch's; each instance has its own Recent list.

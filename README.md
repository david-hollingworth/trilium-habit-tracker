# Value Habits for Trilium

A habit tracker that lives inside [Trilium Notes](https://github.com/TriliumNext/Trilium) as a single script. Instead of ticking "done" boxes, it records the **raw value** for each habit and day (7,412 steps, 6h 40m of sleep, 1.5 litres of water) and works out whether you hit your target when the page is drawn. Change a target later and your whole history is re-judged against it.

It sits alongside your journal rather than replacing it. Your day notes stay the single place where your writing lives, and the dashboard reads from and adds to them.

**What's in it**

- A weekly habit grid with daily and weekly targets, streaks, near-miss colouring and pauses
- Calendar heat maps for every habit
- A **Weather** page: pick icons for conditions, temperature, wind, cloud types and cloud cover, and drop them into the day note as captioned picture cards
- A **Mood** page: mood, stress and energy on five-level icon scales, plus a tick-list of emotions, saved to the day note and to a data log for later analysis
- Optional one-click "current weather" lines from OpenWeatherMap

Everything is stored as ordinary Trilium notes and labels. There is no server, no external database, and no build step: one JavaScript file.

---

## Requirements

- Trilium Notes (desktop or server). Developed and tested on the desktop app, version 0.108 (Trilium Next).
- Scripting must be allowed. Frontend scripts run in your own Trilium, so only paste scripts you trust. This one makes no network calls except to OpenWeatherMap, and only if you give it a key.
- Optional: a free [OpenWeatherMap](https://openweathermap.org/api) API key, for the current-weather button and the "fill temperature and wind" shortcut.

## Installation

1. **Create the script note.** Make a new note anywhere. Set its type to **Code** and the language to **JS frontend**. Name it whatever you like (for example "Value Habits script").
2. **Paste the script.** Open `value-habits.js` from this repository, copy all of it, and paste it into that note, replacing any placeholder text.
3. **Create the dashboard note.** Make another new note and set its type to **Render Note**. Name it whatever you like. This is the note you will open every day.
4. **Wire the two together.** On the Render Note, open the attributes editor (Alt+L) and add:
   - a relation `~renderNote` pointing at the script note from step 1
   - a label `#vhRoot`

   The label tells the script which note is its home. The script finds that note by its label, so the title does not matter and you can rename or move it freely.
5. **Open the Render Note.** You should see an empty "Habits" page. If you see "Setup needed", the `#vhRoot` label is missing. Press Ctrl+R after adding it.
6. Click **Add starter habits** for a small example set (steps, calories burned, a yes/no walk, a study habit, sleep, hydration), or **+ Habit** to make your own.

Habits, entries, the weather page, the mood page and the heat maps are all created as child notes of the dashboard note the first time you need them. Don't delete the dashboard note, or its children, unless you intend to throw the data away.

### Updating

Open the script note, select everything (Ctrl+A), paste the new version over it, then reload Trilium with **Ctrl+R**. Your data lives in separate notes, so an update does not touch it. Your own emotions and OpenWeatherMap key survive too, because they are stored on notes, not in the script.

---

## User guide

### The habit grid

The dashboard shows one row per habit and one column per day of the current week, with ‹ and › to move between weeks and **Today** to jump back. Each cell is coloured against that habit's target:

| Colour | Meaning |
| --- | --- |
| Green | Target met |
| Amber | Missed, but close (a "near miss") |
| Red | Missed |
| Grey / blank | Nothing logged, or a future day |
| Blue stripes with ⏸ | The habit was paused that day |

The **Week** column counts days met this week up to today, and **Streak** shows the current run of days met. An unfinished today doesn't break your streak until the day is over. Paused days are skipped: they neither add to a streak nor break it.

**Entering a value.** Click a cell. A small form opens directly underneath that habit's row, pushing the rows below it down:

- Type a value and press **Enter** or click **Save**.
- **Clear** removes the day's value. **Close**, or **Esc**, folds the form away without saving.
- The **+** buttons add a fixed step (for example +500 steps) to what's already there. Set the steps per habit.
- Durations accept `7h 30m`, `7:30` or a bare number, which is read as hours or minutes according to the habit's setting.
- A habit can have an alternative unit, so water set up with a "glass = 250 ml" accepts `3 glasses`.

**Yes/no habits** have no form: click the cell to toggle it.

### Setting up a habit

Click **+ Habit** to create one, or click a habit's name to edit it. The form has:

- **Name** and **type**: Number (with a unit), Duration (hours and minutes), or Yes/No.
- **Daily target**: *At least*, *At most*, *Exactly*, *Just done (any value)*, or *No daily target (just record)*.
- **Quick-add steps**: comma-separated, for example `500, 1000`.
- **Weekly goal** (optional): either a *total across the week* (for example 40,000 steps) or a number of *days meeting the daily target* (for example 5 of 7). A weekly goal can be "at least" or "at most".
- **Near miss from (%)**: how close a missed day must be to show amber. For an "at least" habit with a 2 litre target and a setting of 75, anything from 1.5 litres up shows amber. Set it to 0 to switch it off. The amber band narrows the red; it never changes whether the target was met.
- **Archive** hides a habit but keeps its history.

Because success is computed when the page is drawn, editing a target re-colours the whole history. If you want old days judged against the old target, record the change in a note or create a new habit.

### Pausing habits

Click **Pause…** to pause one or more habits for a holiday, an illness or an injury. Choose a start date and an end date, or leave it open-ended with *Until I resume*. Add a short note if you like. Paused days:

- show a striped ⏸ cell and don't count as missed;
- are skipped by streaks;
- reduce weekly goals in proportion. The scaled target is rounded up for "at least" and "exactly" goals and down for "at most" totals.

The panel lists every current and upcoming pause, with **Remove** and **Resume today**. Each habit can have its own pauses.

### Heat maps

**Heat maps** opens a calendar view of any habit, month by month, coloured the same way as the grid, with the pause stripes. There is an overview of all habits and a detail page per habit. Use the order toggle to put the newest or the oldest month first.

### The journal panel

Under the grid, the selected day's journal is shown. Click a day's header to choose it.

- **Open day note** (or **Create day note**) opens the real Trilium day note.
- **Add to day note** appends the text you've typed under a "Habit reflection" heading. Ctrl+Enter does the same.
- **Write habit summary to day note** writes, or refreshes, a "Habits" section listing that day's values against their targets.

The script uses Trilium's own day notes (those labelled `#dateNote`), so it needs your Journal/calendar set up the usual way. It never duplicates your writing.

### Weather

There are two ways to record weather.

**Current weather in one click.** On the dashboard, paste an OpenWeatherMap key into the weather row once. Then type a place (or use **My location**), pick Morning, Afternoon or Evening, and insert the current conditions into the day note. The key is stored as a label (`#owmKey`) on the dashboard note, and the place as `#vhPlace`. **Treat the dashboard note as private**: don't publish or share an export of it without removing the key.

**The Weather page.** Click **Weather…** to open a page where you build an entry from icons:

- **Conditions** (any number, 29 of them), with a sun or moon automatically drawn for Clear, Mostly Clear and Partly Cloudy depending on whether it is dark at the time you set. A **Auto day/night / Day / Night** dropdown overrides it.
- **Temperature** (one of ten bands) and **Wind** (one of the 13 Beaufort forces).
- **Cloud types** (the ten main kinds plus 28 others and variations), **optical phenomena** (rainbows, halos, sun dogs and so on), and **cloud cover** in oktas (0 to 8, or 9 for sky obscured).
- **Date, time and slot.** Leave the time empty to use the moment you press Insert. *Auto slot* picks Morning, Afternoon or Evening from the time.
- **Fill temp & wind from OpenWeatherMap** pre-selects those two from the current reading. You choose the conditions yourself.
- An optional **note** (a line or two) that goes under the entry, and *Add names as text* if you want the condition names written out too, so the day note is searchable.

**Insert into journal** writes a time line and a row of captioned picture cards into the day note under the right "Morning Weather", "Afternoon Weather" or "Evening Weather" heading. The pictures are stored once per day note as image attachments.

### Mood

Click **Mood…** for the mood page:

- **Overall mood**, **stress level** and **energy level**, each on five levels as icons (all optional, choose one, click again to unselect).
- **Emotions**: a tick-list in three columns (Positive, Mixed, Challenging). Choose any number.
- **My emotions**: type your own into "Add your own…". They're kept on the Mood note and appear every day until you remove them with ✕.
- An optional **note**, and date and time fields as on the Weather page.

**Insert into journal** adds a time line such as `08:15 - Feeling: Content, Hopeful`, then the icon cards and any note, under a "Mood and Energy" heading in the day note. You can log several times a day. The same reading is saved as a small note in a "Mood log" book, with labels you can search or chart: `#vhDate`, `#vhTime`, `#vhMood`, `#vhStress`, `#vhEnergy` (1 to 5), `#vhEmotions` and `#vhNote`.

### How day notes are arranged

New sections go in where you'd expect. Weather entries stay together and in time order, and nothing is inserted below the bottom-pinned headings. By default that is a heading called "Task log", which suits generated task lists. List other headings in the `KEEP_AT_END` setting if you have more.

---

## Customising

Open the script and search for **SETTINGS YOU MAY WANT TO EDIT** near the top. It holds:

- `TEMP_BANDS`: the temperature bands and their labels (the lowest whole degree C in each band).
- `BEAUFORT`: the wind force names and ranges.
- `KEEP_AT_END`: headings that must stay at the bottom of the day note.
- `MOOD_LEVELS`, `STRESS_LEVELS`, `ENERGY_LEVELS`: the names of the five levels.
- `EMOTIONS`: the default emotion list, grouped into columns. Add, remove or regroup freely.

After editing, press **Ctrl+R**. Settings stored on notes (your own emotions, the key, your place) are not affected.

## How your data is stored

Everything is plain Trilium notes under the dashboard note, so you can search, link, export or script against them:

| Note | Labels |
| --- | --- |
| Habit | `#vhRole=habit`, content is the habit's definition as JSON |
| Entry (one per habit and day) | `#vhRole=entry` `#vhHabit` `#vhDate` `#vhValue` |
| Mood reading | `#vhRole=mood` `#vhDate` `#vhTime` `#vhMood` `#vhStress` `#vhEnergy` `#vhEmotions` `#vhNote` |
| Weather, Mood and Heat map pages | `#vhView=weather`, `mood`, `heatmap` or `habit` |

Whether a day counts as met is never stored, only the value.

## Troubleshooting

- **"Setup needed" on the dashboard.** The `#vhRoot` label is missing from the Render Note. Add it and press Ctrl+R.
- **A blank page, or the old version after an update.** Press Ctrl+R to reload the frontend after pasting.
- **Weather button does nothing.** Check the OpenWeatherMap key, and remember a new key can take a little while to activate.
- **Sun or moon icons look wrong.** Day and night are worked out from your saved place. If no place is set it assumes 07:00 to 19:00. Use the Day/Night dropdown to override.
- **Drop-down lists hard to read in a dark theme.** The script matches your theme's text colour, so if a custom theme confuses it, reload the note.

## Tests

The repository includes a Node test suite for the logic and a browser suite (Playwright and Chromium) that drives the dashboard against an in-memory mock of Trilium:

```
node test-core.js
NODE_PATH=$(npm root -g) node test-ui.js
```

The mock follows Trilium's rules as closely as practical, but the real application is the final judge, so please report anything that behaves differently there.

## Licence

Value Habits is free software, released under the [GNU Affero General Public License v3.0](LICENSE).

# Tracker

A simple weight tracker. You log one weight a day, see it on a chart, and keep a copy in a Google Sheet you own. It works like its sibling app, [Envelopes](https://github.com/vaiseys/envelopes).

**Live app:** https://vaiseys.github.io/tracker/

- **Log a weight** with the **+** button. It starts at your last weight, so most days you just tap **−** or **+** a few times and save. Each day has one weight; adding another for the same day replaces it.
- **See the trend.** The chart covers 1 month, 3 months, 6 months, 1 year, 5 years, or everything, with low, average and high for that range. Touch or drag across it to read any point. A gap of more than 60 days between weigh-ins is drawn dashed.
- **Set a goal** (⋮ → Set a goal weight). It shows as a dashed line, and changes toward it show in green.
- **Kilograms or pounds** (⋮ → Units). Weights are stored in kilograms, so you can switch back and forth freely.
- **Works offline** and installs on Android like a regular app. There's no app store and no account.
- **Optional sync to a Google Sheet you own.** It backs up your weights, lets several devices share them, and gives you a spreadsheet to chart.

It's plain HTML, CSS and JavaScript, with no build step and no dependencies.

---

## Install on Android

1. Open **Chrome** and go to https://vaiseys.github.io/tracker/.
2. Tap Chrome's **⋮** menu, then **Install app** (or **Add to Home screen**).
3. Open **Tracker** from your home screen.

## Bring in past weights

**⋮ → Import weights (CSV)** reads a CSV file with a **Date** column and a weight column:

- `Weight (kg)` or `Weight (lb)` says the unit.
- A column named only `Weight` is read in whatever unit the app is set to.
- A `Note` column comes along too, if there is one.

Dates can look like `2026-12-02` or `12/2/2026`. Before anything changes, the app tells you how many weights it found and whether any would replace weights already there.

You can also type weights straight into the sheet. See [Adding weights in the sheet](#adding-weights-in-the-sheet).

---

## Set up Google Sheets sync

This takes about 10 minutes, once. After that, every device connects with just a URL and a key.

### 1. Create the sheet
Go to [sheets.new](https://sheets.new) and name it something like **Tracker**.

### 2. Add the script
1. In the sheet, choose **Extensions → Apps Script**. The editor opens in a new tab.
2. Delete the placeholder code, then paste in all of [`sheets-sync/Code.gs`](sheets-sync/Code.gs).
3. In the app, tap the sync status line at the top (or **⋮ → Google Sheets sync**), then tap **Copy** next to the sync key.
4. In the script, replace `PASTE-YOUR-SYNC-KEY-HERE` on the `SECRET_KEY` line with your key. Keep the quotes.
5. Click the 💾 save icon.

> The script must be created from inside the sheet (Extensions → Apps Script). A project started directly at script.google.com isn't attached to a sheet, and syncing will fail.

### 3. Deploy it as a web app
The **Deploy** button is the blue button in the **top-right corner of the Apps Script tab**, next to Run and Debug. It isn't in the Google Sheet itself.

1. Click **Deploy ▾ → New deployment**.
2. Click the small ⚙️ gear next to **Select type** (top left of the dialog) and choose **Web app**.
3. Set **Execute as: Me** and **Who has access: Anyone**. Don't choose "Anyone with Google account".
4. Click **Deploy**, then **Authorize access** and pick your Google account.
   - Google warns that it "hasn't verified this app." That's expected, because it's your own script. Click **Advanced → Go to (project name) (unsafe) → Allow**.
5. Copy the **Web app URL**. It ends in `/exec`.

### 4. Connect the app
Paste the URL into the app's sync screen and tap **Connect**. Within a few seconds the sheet gets a **Weights** tab (and a **Settings** tab for your goal) holding every weight on the phone.

### Adding another device
On the new device, open the app, tap the sync status line, and enter the **same URL and sync key**. The device then copies your weights down from the sheet.

### Updating the script later
If `Code.gs` changes, update the copy in Apps Script without changing its URL:

1. Copy your `SECRET_KEY` line, paste in the new code, and put your line back.
2. Click **Deploy → Manage deployments → ✏️ Edit → Version: New version → Deploy**.

Don't use **New deployment** for this. It creates a new URL, which you'd have to enter on every device again.

---

## How sync works

- **Each device keeps its own copy** and works offline. A few seconds after each change, and whenever the app opens, it sends its changes to the sheet and receives everyone else's. If the same day was changed in two places, the most recent change wins.
- **The Weights tab** has one row per day: Date, Weight (kg), Weight (lb), Note, Deleted and Updated, oldest first. The Date column holds real dates, so you can chart it with **Insert → Chart**.
- **Deleted weights** stay in the sheet for 30 days (marked **Deleted = TRUE**, with the weight blanked) so other devices can learn about the deletion. Then they're removed automatically. To change the wait, edit `PURGE_AFTER_DAYS` in `Code.gs`.

### Adding weights in the sheet
Add a row at the bottom with a **Date** and a **Weight (kg)**, or only a **Weight (lb)**, and leave **Updated** empty. On the next sync the script picks the row up, fills in the rest, and sends it to your devices.

To change an existing weight from the sheet, edit it and **clear its Updated cell**. Otherwise the app keeps its own copy. In general, make changes in the app.

### Privacy
- This repository contains **no weights and no keys**. Your data lives in the app on each device and in your own Google Sheet.
- **Treat the web app URL and sync key like a password.** Anyone with both could read and change your weights.

---

## What's in this repo

| Path | What it is |
| --- | --- |
| `index.html` | The page that loads the app |
| `app.js` | All app logic: weights, chart, import and export, sync, settings |
| `styles.css` | Look and feel, including light and dark themes |
| `sw.js` | Service worker that makes the app work offline |
| `manifest.webmanifest`, `icon*`, `apple-touch-icon.png` | What makes it installable, plus its icons |
| `sheets-sync/Code.gs` | The Google Apps Script that runs inside your sheet |

**Run it locally:** from this folder, run `python3 -m http.server 8124` and open http://localhost:8124.

**Publish a change:** commit and push to `main`. GitHub Pages updates the live site within a minute or two, and installed apps pick up the change the next time they're opened online. If you add or rename app files, also update the file list and bump `CACHE` in `sw.js`.

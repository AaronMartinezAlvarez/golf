# Golf Shot Tracker (Phase 1)

A free, offline-capable iPhone web app (PWA) for recording where golf shots land on your own hole images, with scores, history overlays, dispersion stats, backup and CSV export.

No accounts, no server, no paid services. Everything is stored on the phone.

---

## 1. Review of the requirements: risks and limitations

These are the points that matter most. Where I am not certain, I say so.

1. **Phone storage is not a backup.** Data lives in the browser's IndexedDB on the phone. It is lost if you delete the home-screen app, clear Safari website data, or lose the phone. The app has a full backup (JSON with images) and restore, and reminds you if you haven't backed up for 14 days with 10+ shots recorded. **Back up after every round or two** and save the file to iCloud Drive/Files.
2. **The home-screen app and Safari keep separate data.** As far as I know, iOS gives a home-screen web app its own storage, separate from the same site opened in a Safari tab. Data entered in a Safari tab will not show up in the home-screen app. **Only ever use the home-screen icon.** I'm fairly confident about this, but please verify on your phone (test step 8 below).
3. **Safari's 7-day storage cleanup.** Safari can delete website storage for sites you haven't visited in 7 days. WebKit has said that home-screen web apps are exempt from this. I am fairly, but not completely, certain that this is still current, so the backup routine is your real protection. The app also asks for "persistent storage" (`navigator.storage.persist()`) and Settings shows whether it was granted. Support for this request on iOS may vary by version.
4. **Images are not maps.** (See also the traced map below.) A scorecard drawing has no real scale, so distances in yards are only shown for images you mark as a **to-scale overhead image** (a satellite screenshot) and calibrate. Everything else, like markers, overlays, left/right counts and green hits, works on any image.
5. **GPS accuracy.** iPhone GPS is typically good to about 5 to 10 m in open sky (approximate, and it varies). On a par-3 course that is a large fraction of a green. So GPS will be a helper for choosing the hole and a rough "Use my location", never the main way to place shots. The GPS features also need a geo-calibrated image (Phase 2).
6. **PDF import.** Rendering PDFs in the browser needs a fairly large library (pdf.js, free and open source). That is planned for Phase 2. **For now, take a screenshot of the PDF page on your iPhone** and use "Import holes from one image", which crops several holes out of one picture.
7. **GIR (green in regulation).** The app works it out in two ways.
   - **From shots:** on a par 3, a tee shot whose recorded spot is inside the green outline you drew counts as GIR. So **tap where the ball finished**, not where it first bounced.
   - **From scores:** for any par, if strokes − putts ≤ par − 2, the green was reached in regulation. This shows on the scorecard and needs putts entered.

   For par 4 and 5 holes the shot markers can't tell which stroke reached the green, so GIR there comes from the scores only.
8. **Hosting.** Free GitHub Pages needs a free GitHub account and a **public** repository. The app *code* is public. Your *data* never leaves your phone.

## 2. Architecture (simplest thing that works)

- **Plain HTML/CSS/JavaScript, no build step, no frameworks, no third-party libraries.** Nothing to install or compile. The files you upload are the app. This keeps maintenance simple and the cost at zero.
- **PWA:** `manifest.webmanifest` (icon, standalone mode, portrait) and `sw.js` (a service worker that caches all app files so the app opens with no signal).
- **IndexedDB** (`js/db.js`) for all records **and images** (stored as binary JPEG data, downscaled to a maximum of 2048 px).
- **Hosting:** GitHub Pages (free, HTTPS, required for PWA + service worker).

Why it stays free: static files on free hosting, all processing on the phone, no APIs, no map tiles, no database service, no accounts.

```
index.html, manifest.webmanifest, sw.js, css/app.css, icons/
js/db.js          IndexedDB wrapper + schema versions (upgrades)
js/model.js       data model: courses, holes, images, players, rounds, shots, scores, settings
js/geom.js        pure maths: coordinates, scale, target-relative axes, ellipses
js/analytics.js   filters + statistics
js/backup.js      backup/restore + CSV
js/mapview.js     zoom/pan image with markers
js/imageproc.js   crop/rotate/downscale uploads
js/views/*.js     the four tabs + shot editor
tests/            automated tests (not needed on the phone)
```

## 3. How images, coordinates and calibration fit together

- Every point (shot, tee, green centre, outline, flag) is stored as **normalised image coordinates**: x and y as fractions (0 to 1) of the image width and height. Markers are redrawn from these numbers at every zoom level, so they cannot drift when you zoom, rotate the phone or change screen.
- **Image pixels are never edited.** Re-cropping or replacing a hole picture creates a *new* image record. Shots remember which image they were recorded on, so old shots never become misaligned. Analysis lets you switch to the earlier image to see them.
- **Each shot stores a snapshot** of the flag position used (and whether you moved it) and the tee position. Moving the flag later, or in a future round, never changes old shots.
- **Scale calibration (now):** for a to-scale overhead image, mark two points and enter the real distance between them (one tap: "tee → green centre = hole yardage"). That gives yards-per-pixel. Without it, no yardages are shown.
- **Geo calibration (Phase 2):** mark 2 or more points on the image and give their GPS coordinates. You can stand on them and press "Use my location", or long-press in Google Maps to copy coordinates. A best-fit transform then lets GPS positions appear on the image, gives real distances, and enables automatic hole detection. Drawings that aren't to scale can't be geo-calibrated, and the app will say so.
- **Left/right and short/long** are measured along each shot's own **tee → flag line**, using pixel geometry (never raw pixel subtraction across holes). That is what makes the cross-hole "vs flag" analysis valid.

### Traced hole map (v1.1)
You trace the fairway, bunkers, water, tee box and trees over your satellite screenshot. The app then draws a crisp, Garmin-style map in the same coordinates as the photo, so shots and measurements stay exact. The traced shapes also give **"Finished in bunker / water" %** in Analysis and a `lie` per shot (water > bunker > green > fairway > rough) in the shot details and the CSV. The smoothed outline you see is exactly the shape used in the calculations. Hole images are now kept at up to 3072 px, so detail isn't lost.

## 4. What works offline

| Works with no signal (after first open) | Needs something extra |
|---|---|
| Opening the app, all screens | First install and updates need internet |
| Viewing hole images, recording shots, moving the flag | GPS features (Phase 2) need location permission and a sky view, not internet |
| Scores, scorecard, editing shots | Sending a backup to iCloud/email needs signal (saving to "On My iPhone" doesn't) |
| Analysis, filters, CSV/backup creation | |

## 5. Roadmap

- **Phase 1 (this delivery).** Done: courses, holes, image upload + crop/rotate + multi-hole import, tee/green/green-edge setup, scale calibration, players with a main player, rounds, fast shot recording, clubs, good/bad, shot types, flag per round/hole, undo, editing and moving shots, scores and putts, scorecard, resume rounds, history overlay with filters, backup/restore, CSV.
  - Added early because they were cheap: club suggestion for the main player, dispersion stats and ellipse, GIR %, by-club and by-player tables, and a basic target-relative ("vs flag, all holes") plot.
- **Phase 2 (done in v2.0):** GPS hole suggestion (with no flip-flopping, and a manual choice always wins), "Use my location" for a shot, geo calibration. PDF import was dropped.
- **Phase 3 (done in v2.0):** player-vs-player overlay view, club comparison tab, trends charts.
- **Phase 4:** refine the target-relative analysis (per-club ellipses, trends over time).

## 6. Statistics used (Analysis tab)

- **GIR %:** par-3 tee shots finishing inside the green outline ÷ par-3 tee shots shown. If the filter includes other shot types, "Finished on green (all shown shots)" is listed separately.
- **Average landing** (yellow diamond): the mean of the shot positions.
- **Dashed ellipse = 95% prediction region:** where about 95% of *individual future shots* should land if the pattern continues and the scatter is roughly bell-shaped. It is calculated from the sample covariance with a Hotelling-type correction (F distribution), so it is deliberately wider when there are few shots. Hidden below 5 shots, and also hidden when the shots fall almost on a line.
- **Small solid ellipse (vs-flag view) = 95% confidence region for the *average*:** how precisely the average is known. It is not shot spread.
- **SD left-right / short-long** in yards: only with scale calibration.

## 7. Testing done

These were run in this development environment, not on an iPhone:

- **22 unit tests** of the maths, filters, stats, scoring and CSV (`node --test tests/unit.test.js`). Examples: F-quantiles checked against table values, ellipse orientation, left/right sign conventions on rotated holes, invalid coordinates, empty and tiny samples.
- **62 end-to-end checks** in headless Chrome emulating an iPhone 13 screen with touch (`node tests/e2e.mjs`). These covered:
  - creating players and a course
  - multi-hole crop and single-image upload
  - tee, green, outline and scale setup
  - starting a round, recording shots for two players, clubs, good/bad, undo
  - a pan not creating a shot
  - flag moves keeping old shots' flags
  - zoom and resize keeping markers aligned
  - a 320 px wide screen
  - editing a shot, scores without shots, a hole with no image
  - persistence after reload and resuming a round
  - the scorecard totals
  - history overlay, filters, stats, the vs-flag eligibility rules
  - backup export, CSV, erase, restore with byte-identical images, rejecting a bad backup file
  - offline start from the cache
  - no JavaScript errors

- **31 v2.0 checks** (`node tests/e2e-v2.mjs course.json`): GPS position and blue dot, distance to flag, the Here button (and hiding it when accuracy is poor), a GPS shot saved with its source, the hole suggestion banner (not switching by itself, Go to hole, dismiss), GPS set-up on a hole by standing on tee and green, compare players, the Clubs and Trends tabs. It found one real bug (the Here button never showed) which is fixed.
- **24 tee-set and v1.5 checks** (`node tests/e2e-tees.mjs course.json [older-course.json]`): importing the real course with White and Red tees, per-tee yards on the course and hole pages, moving only the Red tee in the hole editor, choosing Red at round start, a second player on White, moving today's tee and resetting it, shots saving the right tee, the flag and tee not overwriting each other, and the tee filter in Analysis.

  The tests found and fixed 5 real bugs: buttons over the map not responding, an invisible notification blocking taps, a touch "ghost click" closing pop-ups instantly, and two scale-setup glitches.
- **Not yet tested, and needs your iPhone:** real Safari/WebKit behaviour (the tests used Chrome's engine), pinch-zoom feel, Add to Home Screen, the iOS share sheet for backups, storage persistence over days, sunlight readability. GPS (v2.0) was tested only with simulated positions in Chrome, not on an iPhone on the course.

---

## 8. Deployment: step by step (about 15 minutes, once)

You need a computer (Mac or PC) for the upload and your iPhone. It's free, with no credit card.

**A. Get the files**
1. Download `golf-tracker.zip` from this project and unzip it. You get a folder called `golf-tracker` containing `index.html`, `sw.js`, `css`, `js`, `icons` and so on.

**B. Create a free GitHub account** (skip if you have one)
2. Go to https://github.com/signup and follow the steps (email, password, username). Your username becomes part of the app's address.

**C. Create the repository**

A repository is just a folder on GitHub.

3. When signed in, open https://github.com/new
4. Repository name: `golf` (any short name works; it becomes part of the URL).
5. Select **Public**. Free Pages hosting needs this. Only the app code is public; your golf data stays on your phone.
6. Click **Create repository**.

**D. Upload the files**
7. On the new repository page, click the link **"uploading an existing file"**. If you don't see it: **Add file → Upload files**.
8. Open the unzipped `golf-tracker` folder on your computer, select **everything inside it** (not the folder itself), and drag it all onto the GitHub page. Folders such as `js` and `css` must come along. Dragging folders works in Chrome, Edge and Safari.
9. Wait until the list of files finishes uploading, then click the green **Commit changes** button.
10. Check that the repository's main page lists `index.html` at the top level, not inside a `golf-tracker` folder.

**E. Turn on GitHub Pages**
11. In the repository, click **Settings** (top menu) → **Pages** (left menu).
12. Under "Build and deployment" → Source: **Deploy from a branch**. Branch: **main**, folder **/ (root)**. Click **Save**.
13. Wait 1 to 3 minutes, then refresh the page. It will show "Your site is live at `https://YOUR-USERNAME.github.io/golf/`". That is your app's address.

**F. Install on iPhone**
14. On the iPhone, open **Safari** (not Chrome) and type the address from step 13.
15. Tap the **Share** button (square with an arrow) → **Add to Home Screen**. If you see an "Open as Web App" switch, leave it on. Then tap **Add**.
16. From now on, **always open the app from the home-screen icon**. It opens full-screen without Safari's bars.

**G. First setup in the app**
17. Settings → **+ Add player** → your name, tick "This is me". Add friends.
18. Courses → **+ New course** → name and number of holes → for each hole: par and distance, **Choose hole image**, then mark **Tee**, **Green centre** and **Green edge**. Optionally, under **Fairway & hazards**, trace the fairway, each bunker and each pond: pick the type, tap 5–12 points around its edge (the outline is smoothed), then tap **Finish shape**. For satellite screenshots, also do **Scale**. Once shapes exist, Play and Analysis show a clean drawn map. The **🗺 Map / 📷 Photo / ◐ Both** button switches between the drawing and the photo.

**H. Check that data persists** (important)
19. Record a test shot. Swipe the app away completely (app switcher, swipe up), reopen it from the icon, and confirm the shot is still there under Analysis.
20. Optional check: open the same address in a Safari tab. You will probably see an empty app. That is normal and shows why you should only use the icon.

**I. Make a backup**
21. Settings → **Export full backup** → in the share sheet choose **Save to Files** → iCloud Drive → a folder such as "Golf backups". Do this regularly.
22. To restore (new phone, or after data loss): install the app as above → Settings → **Restore from backup…** → pick the file → **Replace everything**.

**J. Updating the app later without losing data**
23. When I give you new files, open your repository on GitHub → **Add file → Upload files** → drag in the new files and folders (they overwrite the old ones) → **Commit changes**.
24. Wait a couple of minutes. Open the app on the phone (with signal). A message "App update ready → Update" appears. Tap it. If it doesn't appear, close and reopen the app once or twice.
25. Your data is unaffected because it lives on the phone, not in these files. **Never rename the repository or change your GitHub username.** A different address counts as a different app with empty storage. If that ever happens, restore your backup.
26. Make a backup before each update, just to be safe.

## Sharing your course with friends
1. Your friends open the same app address and add it to their home screen. Each phone keeps its own data.
2. On your phone, go to Courses → your course → **Share course file**, and send the file by AirDrop, Messages or email.
3. Your friend saves the file to Files, then opens the app and taps Courses → **Import a shared course…**

The file contains only the course set-up: holes, par, distances, images, tee, green, traced shapes and scale. It never contains players, rounds or shots. If you improve the course later, share it again. Importing it again updates the course in place and keeps your friend's rounds.

## 9. Using it during a round

Play → pick players → pick **Tees** (if the course has more than one set) → **Start round**. If friends play different tees, use **☰ → Tees** to choose per player. The header shows the hole length for the selected player's tees, with a small W/R badge.

- The current hole picture fills the screen. Tap where the ball finished, drag to fine-tune, pick a club (your last club on this hole is pre-selected with ★ for you), then tap Good/Bad and **Save shot**. Use **Undo** in the message if you made a mistake.
- Tap a friend's name to switch player.
- **T Tee:** drag the tee marker to where you actually teed off today, or tap the spot. It only changes this hole in this round. **Course tee** puts it back. Shots remember the tee they were hit from.
- **Distances:** while you place or drag a marker, the top of the map shows "yd from tee · yd to flag" (needs a scale; the OpenStreetMap course has one).
- **Big misses:** pinch out past the picture edge and tap beyond it. Shots off the picture are kept and counted.
- **⚑ Flag:** drag the flag to today's pin position (red flag = set, yellow = default green centre).
- **Score:** strokes and putts per player. A hole with no score yet shows a grey suggestion (par, 2 putts). Tap **Next** to accept it, or change it with + / −. **Next: hole N** moves on.
- **‹ ›** or tapping the hole title jumps to any hole. Tap an existing marker to edit, move or delete it.
- **☰** → Finish round / Pause / add players.
- Pinch to zoom and drag to pan. Panning never places a shot. **⤢** resets the zoom.

## Tee sets (v1.4)

A course can have several sets of tees (e.g. White and Red). Courses → your course → **Tees** → **+ Add tee set**. Then, for each hole, open it, choose **Tee**, pick the set, and tap where that tee box is. Each set has its own yardage field. Where a set has no position of its own, the first set's tee is used.

The Outdoor Resort course file has White and Red tees from the scorecard. Positions were placed inside the OpenStreetMap tee boxes so the distance to the green centre matches the card. On holes 4 and 14 the Red tee is in a separate box. On hole 8 OpenStreetMap shows only one tee box, so both tees sit in it: check it on the course and drag the Red tee if needed.

Analysis → By hole has a **Tees** filter (All / White / Red). Shots recorded before v1.4 count as the first set.

## Analysis options (v1.5)

- **Vs flag · all holes** has a toggle: **All** (default) uses every shot, measuring to the green centre where you did not move the flag. **Moved flag only** is the stricter view.
- The hole map zooms out automatically when a shot lies outside the picture. You can also pinch out yourself.

## Satellite backgrounds (v1.6)

The Outdoor Resort course file now has satellite pictures made from Google Maps screenshots, lined up with the OpenStreetMap course map by matching the ponds, greens and bunkers. Each hole also has a picture of its surroundings, and the drawn map continues around the hole, so you can zoom out and drag to neighbouring holes. Use the 🗺 / 📷 / ◐ button to switch between the drawn map, the satellite photo and both.

- Shots you already recorded stay in place: the pictures keep exactly the same size and position, so a course update may now replace a picture that has shots, but only when the frame is identical.
- Areas the screenshots did not cover show the drawn map colours instead.
- The tool is `tools/add_satellite.py`; the alignment steps (feature matching between screenshots, then matching water, greens and sand against the map) were done once by Claude and stored in an alignment file.
- Google's imagery is shown with a credit line. Google's terms may not allow passing these pictures on, so think twice before sharing this course file outside your household.

## GPS (v2.0)

Tap **📍** on the Play screen to turn GPS on. It only shows on holes that know where they are on the earth: every hole of the Outdoor Resort course file does already.

- **Blue dot:** where the phone thinks you are. The pale circle is its accuracy. The hint above the map shows **yards to the flag** from where you stand.
- **📍 Here:** puts the shot marker at your position (walk to your ball, tap Here, then pick the club and Save). You can still drag it. It only appears when the phone reports accuracy of about ±25 m (27 yd) or better. Shots record whether they came from GPS, GPS then dragged, or a tap (the `coord_source` CSV column).
- **Hole suggestion:** when you stand near a tee of another hole for about 6 seconds, a banner asks "Go to hole N". It never changes hole by itself. Tap × and it won't ask again for that hole until you have walked away from it.
- **Accuracy:** phone GPS is typically within roughly 5 m (about 5 yd) in open sky, but this varies by phone and conditions and I have not measured it on your course. Treat GPS yardages as a guide, and expect the dot to wander a little.
- **Permission:** the first time, iOS asks to allow location. If you said no, turn it on under Settings › Privacy & Security › Location Services (for Safari or the home-screen app). I am not certain how iOS handles the permission for home-screen web apps on your iOS version, so check it once at the course.
- **Battery:** GPS uses more battery. It stops when you leave the Play screen or tap 📍 again.
- **Other courses:** new courses built from OpenStreetMap get GPS automatically. For a hole that has none (e.g. a photo you uploaded), open the hole in Courses, choose **GPS**, then stand on the tee marker and tap step 1, walk to the green centre and tap step 2, and Save. If the picture has no distance scale yet, it can use the GPS distance as the scale (only for a to-scale overhead picture).

## Analysis (v2.0)

- **Tabs:** Hole, Vs flag, Clubs, Trends.
- **Compare players** (Hole and Vs flag, when at least 2 players have shots): each player gets their own average diamond and ellipse in their colour. An ellipse needs at least 5 shots from that player.
- **Clubs:** distance from the tee point to where the ball finished, per club, in your bag order. The chart shows a dot per shot and a dark tick at the average; the table shows count, average, spread (SD), shortest-longest, average left/right, % on the green and % in bunker or water. It uses the filters (tee shots by default). This is total distance including roll, not carry.
- **Trends:** one point per round on this course from the scorecard: score to par, putts per hole and greens in regulation. Pick the player with the chips. Filters don't apply here because it uses scores, not shot marks. With only a few rounds the lines mean little.

## 10. CSV columns

Open it with Excel, MATLAB `readtable`, or Python `pandas.read_csv`. Empty cell = not available. `scale_status` = `uncalibrated` means no yardages for that row, and `on_green` = `no_green_outline` means no outline has been drawn. `gir` is 1/0 for par-3 tee shots and blank otherwise. `lie` is blank when nothing relevant has been traced on that hole. Coordinates are normalised image coordinates (y points down). `lateral_yds_right_pos` is positive when right of the tee→flag line, and `long_yds_past_pos` is positive when past the flag. `tee_set` is the tee set name, and `tee_manual` is 1 when the tee was moved for that round.

## Back 9 course from screenshots (v2.0.1)

The little back 9 in the park is not on OpenStreetMap, so its course file was built from Google Maps screenshots on which Aaron drew a line from each tee to its green. The lines and hole numbers were painted out. Each hole is turned so the tee is at the bottom. Distances come from Google's scale bar. The 3/4 screenshot has no scale bar, so its scale comes from the hole 3 card yardage. The green edges were found automatically as circles. There is no GPS until you do the GPS set-up on each hole (Courses › hole › GPS). Scripts and screenshots are in `back9/` in the project files.

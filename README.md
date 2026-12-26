# Constellation Board

Warburg style arrangement. Drop images and text on an infinite canvas, arrange them, export to PDF or JSON.

Live at: https://constellation.classroomtools.io/

Boards are private until you share them. Shared boards are listed for the whole class with the names of the people working on them, so students can start their own and the teacher can open any of them. See "The shared list" below.

## Where boards are saved

By default every board is saved in the browser you made it in (IndexedDB). That is why a board made on one computer does not appear on another. To move a board between computers by hand, use **Export JSON** on one machine and **Import** on the other.

Boards made before this used local storage, which held only about a dozen photos. They are copied across the first time the page opens; the old copy stays in local storage as a backup and is not updated. If a save ever fails, a bar at the top says so and offers **Export All**.

## Finding and opening boards

The site opens on **All boards**: what you opened last, then one panel for each folder, with up to three pictures from every board. Click a board to open it, and **All boards** above the list to come back. A shared link still goes straight to its board. On a phone the list is the front page.

The list on the left holds every board: the folders, your private boards under **My boards**, and the rest of the class's under **Shared**. A click opens a board beside it. The button at the left of the top bar hides and shows the list; while it is hidden, the neighbouring boards are at the bottom left. On an upright iPad the list is under the board. On a phone the list comes first, and the arrow at the top goes back to it.

A board opens with everything on it in view. Scroll or drag to move in any direction, and pinch or use the buttons at the bottom right to zoom, fit everything, or fill the screen. **⋯** at the top holds renaming, duplicating, exports and the image library.

## Organising boards

- **Pin to the top**, in a board's **⋯** menu, keeps any board, private or shared, at the top. It shows which folder it came from, and unpinning puts it back there.
- **Units** have a folder of their own in every browser: Food and Ethics; Narrative, Myth, and Allegory; Images, Mediation, and Modernity. Boards with a similar name are shown there by themselves, small spelling differences included ("Food & Ethics (New)", "Animals & Ethics"). Moving a board to another folder, or to **No folder**, comes first. To change the units, edit `UNITS` in `index.html`.
- **Folders** are one level deep. Make one with **New folder**, then drag boards in, or use a board's **⋯** menu and **Move to folder**. The folder under the name of the open board does the same. Drag boards or folders to reorder them, or use **Move up** and **Move down**. Folders can hold private and shared boards together. Deleting a folder never deletes the boards in it.
- **Group by** arranges the shared boards that are in no folder, once there are more than three, by topic, newest or person. Topic puts boards with the same name together ("Food & Ethics" and "food and ethics" count as one) and lists them by who made them. Each group is a bar that opens and closes like a folder. The choice is remembered in this browser.
- **Find a board or a person** searches board names, folder names, and the people and codes of shared boards, ignoring accents.
- Rename a private board from its menu, or by clicking its name at the top. Deleting is in the menu. For a shared board, use **Edit name and people**.
- Dragging never shares a private board. Only **Share** does that.

Pins and folders belong to this browser: nobody else sees them, and they are not included in exported files.

## Using the keyboard

**Tab** goes from item to item on a board. The **arrow keys** move an item (hold **Shift** for small steps), **+** and **−** resize it, **Enter** edits its caption or text, **Escape** goes back to the item, and **Delete** removes it. An image's caption is also what a screen reader says about it, so captions are worth writing.

## Sharing a board with a class

Sharing puts a board online so any number of laptops, plus the projector, see and edit the same thing in real time. Every change (adding, moving, resizing, typing, deleting, new pages, background colour) reaches everyone within a moment. The board stays saved online, so you can come back to it next lesson.

Shared boards need a free Firebase Realtime Database. This is a one-time setup, about five minutes.

### 1. Create a Firebase project

1. Go to https://console.firebase.google.com and sign in with a Google account.
2. **Create a project**, give it any name (for example `constellation-board`). Google Analytics can be turned off.

### 2. Create the database

1. In the left menu choose **Build → Realtime Database → Create database**.
2. Pick the location closest to your school.
3. Choose **Start in test mode** and click Enable.
4. Open the **Rules** tab, replace the contents with the rules below, and click **Publish**. Test mode rules switch themselves off after 30 days, these do not.

```json
{
  "rules": {
    ".read": false,
    ".write": false,
    "rooms": {
      "$room": {
        ".read": true,
        ".write": true,
        ".validate": "$room.matches(/^[A-Z0-9]{4,12}$/)"
      }
    },
    "directory": {
      ".read": true,
      "$room": {
        ".write": "$room.matches(/^[A-Z0-9]{4,12}$/)",
        "name":      { ".validate": "newData.isString() && newData.val().length <= 80" },
        "names":     { ".validate": "newData.isString() && newData.val().length <= 120" },
        "createdAt": { ".validate": "newData.isNumber()" },
        "updatedAt": { ".validate": "newData.isNumber()" },
        "$other":    { ".validate": false }
      }
    }
  }
}
```

Shared boards used to be called rooms. The database still uses that word (`rooms`, `$room`), so keep the rules exactly as they are: existing boards, codes and links depend on them.

These rules let anyone who knows a board's code read and edit that board, and nothing else. The code is the only thing protecting a board, so treat it like a classroom door code: share it with the class, not publicly.

The `directory` block is what makes the shared list possible. It holds one small entry per shared board (its name, the names of the people on it, and when it was last used), readable by everyone, and never the boards themselves. **If you set the database up before the shared list existed, open the Rules tab, add the `directory` block, and publish.** Until then the app keeps working, and the **Shared** section says that the rule is missing.

### 3. Get the web config

1. Click the gear next to **Project Overview → Project settings**.
2. Scroll to **Your apps** and click the web icon (`</>`).
3. Give the app a nickname, leave Firebase Hosting unticked, click **Register app**.
4. Copy the `firebaseConfig = { ... }` object it shows you.

### 4. Put the config in this project

Open `firebase-config.js`, replace the line `window.FIREBASE_CONFIG = null;` with your config so it reads:

```js
window.FIREBASE_CONFIG = {
  apiKey: "AIza...",
  authDomain: "your-project.firebaseapp.com",
  databaseURL: "https://your-project-default-rtdb.firebaseio.com",
  projectId: "your-project",
  storageBucket: "your-project.appspot.com",
  messagingSenderId: "1234567890",
  appId: "1:1234567890:web:abcdef"
};
```

Commit and push to `main` (or edit the file directly on GitHub). The site at constellation.classroomtools.io redeploys from `main` within a minute or two. The web config is safe to publish: what people can do is governed by the database rules, not by the config.

### Using a shared board in class

1. On your computer, open the board you want to share and click **Share → Share this board**. A shared copy goes online with a six character code and a link. Your private copy stays in **My boards** and no longer changes with it.
2. Put the link or the code on the projector. Students open the link, pick the board under **Shared**, or use **Join with a code** in that section.
3. Everyone edits together. The top of the board shows how many people are connected; **Share** shows the code and link again.
4. **Leave this board** under **Share**, or opening any other board, takes you away from it. The shared board keeps everything; open it again from the list.

### The shared list

**Shared** lists every shared board in the database, most recently used first, with who is working on it, when it was last used, and how many people are on it right now. A shared board you pin or put in a folder moves there in your own list only.

This is how a class makes its own boards:

1. A student (or a pair) clicks **New shared board** under **Shared** for an empty board, or **Share** for the board on screen, then gives it a name and types their names ("Ayşe, Bora"). It appears in the list for everyone.
2. A partner opens the site and clicks the board in the list, or opens the link. Both edit the same board.
3. The names sit under the title at the top. Click the title, or **⋯** and **Edit name and people**, to change the board's name or the names; everyone sees the change at once.
4. The teacher sees every shared board, with names and who is online, and opens any of them.

A shared board can have several pages. **Add a page** is in its menu, and the pages are listed under it while it is open. Rooms from before that held several boards show them as pages.

Old links (`?room=CODE`) and codes keep working. Boards shared before the list existed have no entry in it. Each one appears the first time anyone opens it again (by code or link), named after its first page and without names until someone adds them with **Edit name and people**.

Two things to know before turning this on. Anyone who opens the site sees the list and can open any board from it, so a shared board is never private to the people named on it. That is the point for a class. And there is no way to delete a shared board, from the list or otherwise; it stays until it is removed in the Firebase console (Realtime Database → Data → `rooms` and `directory`).

Notes:

- While a shared board is open, **Duplicate** adds a page to it, for everyone. **New board** and **Import** are under the list and always make private boards.
- Export JSON and Export PDF work on a shared board exactly as they do on private ones.
- Images are shrunk to at most 1600 px on their longest side when added, so a class full of photos stays fast. The free Firebase plan allows 1 GB of storage and 10 GB of downloads per month, which is plenty for classroom use.
- If two people edit the same text box at the same moment, the last edit wins.

## Image library

Under **Images** is a small library: one press puts a picture on the open board, and **From this device** adds your own. Click **Library** to browse images currently used on shared boards. Search by image label, board name, or page name, and filter by board or page. Click a thumbnail to preview the full image; use its checkbox to select it. Selections stay checked when you change filters.

Identical image sources appear once, with every board where they are used listed underneath. Renaming an image on a source board updates its searchable label. Removing an image, clearing a board, or deleting a page removes that usage from the library. When no shared board uses an image, it disappears. Private boards saved on your device are not included.

The boards list stays beside the library, so you can go straight to any board. On a phone there is no room for both; **Close** leads back to the list.

To add images to a board you already have, select them and click **Add to a board**, then choose any private or shared board (each page of a shared board is offered separately). You can also drag an image, or the whole selection, onto a board in the list. The copies are placed under what is already there. On a shared board, everyone sees them.

To start a new board from the selection:

1. Select images in the library, then click **New board from selection**.
2. Give the board a name. Leave **Share it with the class** ticked for a shared board with its own code and link, and optionally list who is working on it. Untick it for a private board on this device.
3. Click **Create board**. The selected images are copied into a starting grid.
4. Arrange the images with the usual canvas tools. Share the link for collaboration, or export PDF or JSON as usual.

These images are independent copies. Editing or removing them does not change the source boards. If an image is removed from its original board but remains on another shared board, it stays in the library, listed under that board.

The first time an older shared board is opened or loaded in the library, the app creates its thumbnail index. This can take a moment for large boards. Future library visits load the small index and fetch full images only for previews and master-board creation. **Refresh** retries boards that failed to load. Older boards missing from the shared list appear after someone opens them with their code or link. Images removed before indexing cannot be recovered.

The index is stored at `rooms/{CODE}/imageLibrary/{boardId}/{itemId}`, with a SHA-256 source identifier, thumbnail, intrinsic dimensions, and label; `meta/libraryVersion` records completed backfill. It uses the existing rules above, with no new Firebase service or rules required. New image writes and index updates are atomic, as are removals, board clearing, imports, and duplicates. Backfill uses a transaction so concurrent edits are preserved. Reload browser tabs running an older version of the app before editing: older clients do not maintain this index. Deduplication compares exact image sources, so separately compressed or edited versions can appear as separate images.

### Development checks

Serve the project locally with `python -m http.server 8765 --bind 127.0.0.1`, then run `node tests/image-library.spec.cjs` in another terminal. The tests require Playwright and Chromium in your Node environment; set `CHROMIUM_PATH` if Chromium is not at `/usr/bin/chromium`, or `TEST_BASE_URL` for another server address. Firebase requests are replaced with an isolated, persistent database simulation; the tests do not touch classroom rooms. Set `CAPTURE_REVIEW=1` to save desktop/mobile screenshots in `/tmp/constellation-review`.

`node tests/boards.spec.cjs` covers private boards: saving, the move from local storage, text cleaning, layering, Fit and PDF bounds, pins and folders. It needs the same Playwright setup but serves the project itself, so no separate server is required.

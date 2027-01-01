# Prism Drift online

This folder is the whole website: the game, and the small server that connects players in a room.

| File | What it is |
|---|---|
| `index.html` | The game |
| `media.bin` | The music, voices, map and racer pictures, sent after the game opens so it starts fast |
| `server.js` | Shows the game and passes messages between players |
| `icon-180.png`, `icon-192.png`, `icon-512.png` | The icon for phone Home Screens |
| `manifest.webmanifest` | The app's name and icon for phones |
| `sw.js` | Lets the game open without internet after the first visit |
| `package.json` | Tells the host how to start it |
| `render.yaml` | Optional settings for Render |

## Put it online with Render

You need a free GitHub account and a free Render account. Nothing to install.

1. **GitHub:** sign in at github.com, choose **New repository**, name it `prism-drift`, and create it.
2. On the new repository page choose **uploading an existing file**. Select every file in this folder (unzip it first) and press **Commit changes**.
3. **Render:** sign in at render.com with your GitHub account. Choose **New**, then **Web Service**, and pick your `prism-drift` repository.
4. Check these settings, then create it:
   - Language: **Node**
   - Build command: `npm install`
   - Start command: `npm start`
   - Instance type: **Free**
5. Wait for it to say it is live. Your game is at the web address shown at the top of the page, ending in `.onrender.com`.

## Play

Open the address, tap **Play online**, then **Create room**. Send friends the code, or tap **Share invite** to send a link.

## On a phone

Open the address, then add it to your Home Screen (on iPhone: **Share**, then **Add to Home Screen**). It opens full screen from its own icon.

## Good to know

- On the free plan the site goes to sleep after 15 minutes with nobody on it. The next visit takes about a minute to wake it.
- Rooms live in memory. If the site restarts or updates, open rooms close.
- Anyone who has a room's code can join it. Names are typed by players and are not checked.
- To update the game, upload the new files to the same GitHub repository. Render updates the site by itself.
- To run it on your own computer: install Node 18 or newer, open this folder in a terminal, run `node server.js`, and visit http://localhost:3000.

## Playing offline

Open the game once with internet and wait for "Saved. You can now play offline too." After that it opens without a connection. Grand Prix, Quick Play and Open World work offline; online rooms need internet. When a new version is out, the game asks each time it is opened: **Update now** installs it, **Maybe later** keeps the current one. Online rooms need the newest version.

## Watching a race

In a room, switch **Race** to **Watch** to sit out and spectate, or press **Watch race** to join one already running. Up to 8 people can watch on top of the 12 racers. Switch karts with the arrows on screen or the left and right keys.

Players who finish a race watch the ones still driving until everyone is home, then the results appear.

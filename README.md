# gps-dials

Free, open-source telemetry overlays for action camera footage: speed, heart rate, gradient, maps and more, lined up automatically with your GPS data.

![Ride footage with a map, speed and heart rate dials, lean angle and an elevation profile overlaid](docs/screenshots/overlay.jpg)

It is a community successor to Garmin VIRB Edit, which Garmin no longer develops. The app imports your clips and FIT or GPX files, syncs them, lets you lay out dials on a WYSIWYG canvas, and either exports an overlay for your video editor or edits and exports the finished video itself, with titles, transitions, music, voiceovers, screen recordings and picture in picture.

> **Status: early but working.** Sync, the layout editor, source comparison, the video editor and export all work. Expect rough edges, and tell us what you find.

## Download

Get the latest version from the [Releases page](https://github.com/dirk1978/gps-dials/releases). Everything it needs is included, so there's nothing else to install.

| System | File |
|---|---|
| Windows 10 or 11 (64-bit) | `.exe` installer |
| macOS on Apple silicon | `.dmg` |
| Linux | `.AppImage` or `.deb` |

The downloads aren't commercially code-signed yet, so your system will warn you. On Windows, choose **More info**, then **Run anyway**. On a Mac, right-click the app and choose **Open**, or allow it under **Privacy & Security** in System Settings.

## The workflow

1. Copy a day's videos and FIT files into a folder and open it. You can also open one video, and the app looks in its folder for the FIT or GPX file that matches.
2. The app finds the matching activity and syncs every clip.
3. Check each clip beside the map and correct any that are off. **Auto-sync this clip** redoes just the one that's open and leaves the rest alone.
4. Optionally, cut the video together on the **Edit** tab, with titles, transitions, music, a voiceover, a screen recording and picture in picture.
5. On the **Export** tab, make a finished video, or generate one overlay file per video for your editor, in an `overlays` folder beside your clips. Each overlay is named after its clip and fits it exactly, so it drops straight onto the track above it.

![The Sync tab, with a list of synced clips, the video and its position on the map](docs/screenshots/sync.jpg)

| Format | Best for | Size at 4K |
|---|---|---|
| Transparent (PNG in MOV) | PowerDirector | About 0.3 GB a minute |
| Transparent (ProRes 4444) | Resolve, Premiere, Final Cut | About 0.5 GB a minute |
| Green screen (H.264) | Any editor with a chroma key | About 4 MB a minute |

Transparent overlays run at 10 frames a second, the rate the dials update, which editors place correctly by time. Storing every frame would make them five times larger.

## Edit your video

The **Edit** tab is a video editor built for ride footage, so you don't need another one. Drag clips onto the timeline in any order, trim them, and the gaps close up by themselves.

![The Edit tab with three clips joined by transitions, a title over the picture, music with its waveform and a voiceover, and the dials drawn on](docs/screenshots/edit.jpg)

- **Cutting:** split at the playhead with S, drag clips to reorder them, drag either end to trim, and undo anything. Drag a clip to the edge of the timeline and it scrolls along, faster the longer you hold it there. Music, titles, blurs and subtitles stay with the moment in the clip they belong to, so adding an intro at the start, or trimming or removing a clip, moves everything after it along. A clip from outside the folder, such as your channel's intro, joins the list when you open it with **Open video**. Each clip shows frames from the moments it covers, with its own sound underneath so you can find the talking. Drag the time ruler left or right to zoom, and press the back-to-start button to jump to the beginning.
- **Titles:** eight built-in styles, from a lower third to an end card, with your own words, colours, font, size, position, logo and motion in and out. Save a look as your own template to use in any project.
- **Transitions:** click the **+** between two clips for a crossfade, a dip to black or white, a wipe, a slide or a circle, at the length you choose.
- **Fades and volume:** fade any clip in or out by dragging the handles at its corners or typing the length, with the dials fading along with the picture, and click its sound strip to add volume points you drag up and down, to fade the sound or quieten a loud bit.
- **Music:** press **Add music** to collect songs in the music bin, several at once, then drag each onto the music track where you want it. You can also drop a song straight onto the music track. Trim it, set its volume and fades. Music still playing when the video ends fades out with it, or tick **Keep playing after the video ends** to let it carry on over black, with titles still showing, until it ends. Tick **Lower the music while people in the clips talk** and it dips whenever someone speaks.
- **Free music:** press **Free music** to search Creative Commons music on [Jamendo](https://www.jamendo.com), by mood, tempo and whether it has singing, or on [Openverse](https://openverse.org), which also covers ccMixter, Freesound and more. Listen first, dragging along the preview to hear any part of it, then add the tracks you like to the music bin. Only music you can use in any video, even a monetised one, is shown. When a track asks for a credit, the app keeps it with the music and saves a credits file beside your export, ready to paste into the description.
- **Voiceovers:** press **Record voice** and talk over the pictures as they play. Each take is saved beside your clips, and the music dips under your voice by as much as you like.
- **Subtitles:** press **Find speech** and the app listens to your clips and writes subtitles from what's said, on your own computer, with nothing sent anywhere. Add your own with **Add subtitle** or C, correct the words, change the timing, and drag them on the picture to keep them clear of the dials and titles. The first time, it downloads a speech model of 74 to 465 MB, depending on the accuracy you pick. Finding speech works on Windows. It isn't available on Mac or Linux yet, but you can add subtitles by hand with C.
- **Record your screen:** press **Record screen**, pick the whole screen or one window, your webcam and microphone, and whether to include the computer's own sound (on Windows). GPS Dials hides while you record, and a small Stop bar sits at the top of the screen without showing up in the recording. The screen and the webcam are saved as two MP4 files in a Recordings folder beside your clips, then go straight onto the timeline with the webcam in the corner.
- **Picture in picture:** drag any clip onto the **Picture in picture** track to show it in a window over the others, such as your webcam over a screen recording or a dashcam over a helmet cam. Drag the window to move it, drag its corner to size it, scroll over it to zoom in on just your head, and hold Ctrl while dragging to move what it shows. Choose rounded or square corners or a circle, a square, 4:3, 16:9 or portrait window, a white border, and how loud its sound is. **Add video** brings in recordings from anywhere, such as ones made with another screen recorder.

![The Edit tab with a second camera in a round picture in picture window over a riverside run, and its settings open](docs/screenshots/picture-in-picture.jpg)

- **Blurs:** press B to put a blur over a face or a number plate, drag and size it on the picture, and have it follow something that moves by setting where it is at a few moments.
- **Crop and zoom:** frame any clip in, up to 4x, or have it zoom or pan slowly from one framing to another.
- **Dials:** synced clips show their dials in the editor, exactly as the export draws them. Untick **Show the dials on this clip** in a clip's settings to leave them off a chat or a cutaway; they come back on the next clip.

The Edit tab plays your clips from small preview copies, so cuts play straight through without a pause. The export uses the original footage.

## Export a finished video

Everything leaves the app from the **Export** tab, as overlay files for your editor or a finished video. Don't want another editor in the way? Choose a finished video and the app trims and joins your clips, burns the dials in and writes an MP4, using your GPU where it can. When the Edit tab has clips on its timeline, the export follows the timeline, with its titles, subtitles, blurs, picture in picture, transitions, music and voiceovers.

- **Advice:** the app reads your clips and suggests the resolution, frame rate, format and data rate that suit most of your footage. One button uses them.
- **Trim:** without an Edit timeline, go to a point in a clip and press **Start here** or **End here**, and untick any clips you don't want.
- **Frame shape:** keep the original, or crop to 16:9, 9:16, 1:1, 4:5, 4:3 or 21:9, and slide the crop to frame the shot. Dials are placed in the cropped frame, so nothing gets cut off, and the Design tab shows the same shape.
- **Quality:** choose the resolution, frame rate, format (H.264, H.265 or AV1, where your PC can write them) and data rate, or keep them the same as the video.
- **Output:** one joined video or one per clip, with or without the sound.
- **Progress:** the bar shows how far the clips are, then the last steps of joining them and adding the music, which copy gigabytes at 4K and can take a few minutes. **Cancel** stops the export at any point and removes the unfinished files.

![The Export tab suggesting 4K, 50 fps, H.265 at 100 Mbps from the footage, beside the clips and format settings](docs/screenshots/export.jpg)

HDR footage comes out as standard dynamic range.

## Design your own overlay

The **Design** tab works straight on top of your footage. Any data can be shown any way:

![The Design tab with the heart rate dial selected and its settings open](docs/screenshots/design.jpg)

- **Data:** speed, average and top speed, pace, heart rate, cadence, power, zones, temperature, altitude, gradient, climbing, climb rate, heading, distance, progress, coordinates, time and date.
- **Forces:** lean angle, pitch, G-force, acceleration, cornering force and corner speed.
- **Timing:** laps from your device, with the change from the lap before, lap distance and lap average, kilometre and mile splits, and a standing start timer to a speed you choose.
- **Camera:** ISO, shutter speed, aperture and white balance.
- **Displays:** dial, zero-centre dial, arc, compass, sliding tape, tilt indicator, artificial horizon, G-force scope, bar, zone blocks, number, min, average and max, a table of every lap, lap bars, graph over time or distance, road profile, map, route and custom text. Your own images can be a logo, a dial and needle, or a picture that fills or grows with the value.

![Every kind of display on one frame, including dials, a compass, an artificial horizon, zones, graphs, a route and a map](docs/screenshots/gauges.jpg)

The data lists show what matters for your activity first.

The app recognises cycling, running, drone, boating and flying recordings and starts with a layout to suit. Each gauge has a next best choice, so where your file has no power data, for example, the space shows G-force instead. If you change a layout, the app leaves it as it is. Heart rate and power zones come from your own max heart rate and FTP, set in the Theme panel.

Lean angle and G-force are worked out from GPS, which updates about once a second, so they smooth out quick movements. Where a camera records its own orientation, its reading is used instead. On a helmet, that follows your head rather than the bike. Drones report which way they're pointing, so a drone's compass shows that rather than its direction of travel.

Not sure what's possible? **Load all dials** fills the picture with every gauge your activity and file have data for, as worked examples. Remove the ones you don't want and rearrange the rest, or press Undo to go back.

![Load all dials, with 38 maps, dials, graphs and readouts filling the picture](docs/screenshots/all-dials.jpg)

Recorded laps have their own gauges. The lap table lists every lap with its time and an average of any data you choose, and marks the current and fastest laps. Lap bars show the shape of the whole activity at a glance.

![A lap table for speed, another for heart rate, lap bars and lap counters over ride footage](docs/screenshots/laps.jpg)

Start from one of the built-in presets, or from nothing. Drag and resize on the picture, with snapping to the centre and to other widgets. Each widget has its own colours, thickness, size, opacity, fonts, scale, ticks, colour zones and more, and a theme sets everything you haven't changed yourself. More than 40 themes are built in, grouped by activity and feel. Layouts can be saved and shared as files.

![The theme gallery beside an overlay in the Grand tour theme](docs/screenshots/theme.jpg)

![The same frame in six themes: Race day, Trail, Synthwave, Vintage speedo, Glass cockpit and Paper](docs/screenshots/themes.jpg)

## Maps in your overlays

The **Map** display shows your track on a real map, either following you, or fitted to the clip or the whole activity. Choose the zoom, whether it turns with your direction of travel, its shape, opacity, darkness, colour, brightness and contrast, and style the route and position marker however you like.

![The map widget selected in the Design tab, with its settings open](docs/screenshots/map.jpg)

OpenStreetMap works with no setup. Its credit stays on the map, because that's a condition of using it. The app fetches only the map images each clip needs and keeps them on your PC, as [its tile policy](https://operations.osmfoundation.org/policies/tiles/) asks. Mapbox styles, including satellite, use your own token from **Map settings**, which explains the free allowance and how to get one. Any other provider can be added by its tile address. Check your provider's terms before publishing its maps in video.

## Compare your sources

Recorded the same ride on two devices? The **Compare sources** tab shows where they agree and differ on position, altitude, speed, heart rate and gradient, and can build a combined track from the best of each. An optional check against terrain data sends your route to [Open-Meteo](https://open-meteo.com/) only when you press its button. Terrain data comes from the Copernicus GLO-90 elevation model.

![Compare sources, with findings about two devices and their altitude traces on one chart](docs/screenshots/compare.jpg)

## Projects

The **Project** menu keeps a piece of work together: your clips, GPS sources, sync, corrections, rotations and layout. Save a project, close it, start a new one, and open it again later. The project file only points to your videos, so they stay where they are, and the app tells you if any have moved.

To start completely afresh, **Clear cache** at the bottom of the Project menu removes video previews, downloaded map images and sync results. It shows what each takes up first, and leaves your videos, activity files, saved projects, layouts and Mapbox token alone.

## What works today

Sync finds where a clip belongs in an activity by comparing the camera's turning with the turns in the GPS track, so it does not depend on the camera's clock being right. A camera's clock is wrong by about the same amount all day, so clips that match well also settle the short or straight clips that can't be matched alone.

Clips can also be lined up by hand: find a frame you recognise, click that spot on the track and match them. The track still works if map images can't load.

![Lining up a clip by hand, with the video and map moving separately and a button to match the two points](docs/screenshots/adjust.jpg)

Previews and green screen exports use the GPU when they can. NVIDIA is tested; Intel, AMD and Apple are built in but not yet tested on real hardware, and anything else falls back to the CPU.

To run from source instead, you need [Node.js](https://nodejs.org/) 24 or later and [FFmpeg](https://ffmpeg.org/) on your PATH.

```bash
npm install
npm run app
```

There is also a command-line version for one clip. Use `--device <id>` to choose a device instead of detecting it.

```bash
npm run sync -- path/to/clip.mp4 path/to/activity.fit
```

## Supported devices

| Device | Motion data | Camera data | Status |
|---|---|---|---|
| DJI Osmo Action 4 | Orientation track, plus vibration | Lean, pitch, ISO, shutter, white balance | Tested on a 72-clip ride, with Garmin and Wahoo tracks |
| DJI Neo | Its own GPS track, so sync is exact | Heading, roll, pitch, ISO, shutter, aperture, white balance | Tested on one flight, with and without its `.SRT` file |
| Insta360 GO 3 | Picture motion | Shutter | Tested on one 26-minute clip |
| GoPro (HERO5 Black and later) | GPS time, so sync is exact where the clip has a fix. Otherwise its gyro | ISO, shutter, white balance | Built from GoPro's published format; not yet tested on real footage |
| Other DJI cameras | The Action 4's orientation track if it fits, otherwise picture motion | Settings where the layout matches | Should work; not tested |
| Other Insta360 cameras | Picture motion | Shutter | Should work; not tested |
| iPhone, Android and anything else | Picture motion | None | Should work; not tested. Best when the phone is mounted, because picture motion follows the phone rather than the route |

GoPro models without GPS, such as the HERO12 Black, use their gyro instead. Lean angle and pitch on a GoPro come from GPS, as they do for other cameras without an orientation reading. Long GoPro recordings split into chapters are treated as separate clips.

| Track format | Status |
|---|---|
| FIT, including laps | Supported |
| DJI `.SRT` | Supported |
| GPS inside a DJI Neo or GoPro video | Supported |
| GPX, including heart rate, cadence and power | Supported |

## Add your camera

Device support is built by the community, and each device is one small file. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[MIT](LICENSE). The Barlow Condensed typeface is used under the SIL Open Font License. The downloads include FFmpeg as a separate program under the GPL, with its licence alongside it. Its source is available from [FFmpeg](https://ffmpeg.org/download.html#get-sources), and the builds come from [BtbN](https://github.com/BtbN/FFmpeg-Builds) and [ffmpeg-static](https://github.com/eugeneware/ffmpeg-static). This project is not affiliated with Garmin, DJI, Insta360 or Wahoo.

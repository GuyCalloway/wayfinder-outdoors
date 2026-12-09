# Store listing draft

Drafts for App Store Connect and the Google Play Console. Character limits are in brackets. Edit freely.

## Name and subtitle

| Field | Draft | Limit |
|---|---|---|
| App Store name | Wayfinder: Walk From Memory | 30 |
| App Store subtitle | Real streets. No map. Your brain. | 30 |
| Play title | Wayfinder: Walk From Memory | 30 |
| Play short description | Walk a real loop from memory. Hints if you need them, a score when you're back. | 80 |
| Home screen name | Wayfinder | |

"Wayfinder" on its own is probably taken on both stores. Check availability in App Store Connect before you settle on the name. The home screen name can stay "Wayfinder" either way.

## Description (App Store and Play)

Put your phone in your pocket and find your own way.

Wayfinder builds a walking loop on real streets near you, shows it to you, then hides the map. Walk it from memory, reach each stop, and get back to the start. When you're home you get a score and a map of the path you actually took, with every wrong turn in red.

HOW IT WORKS
• Paste a map link, search for a place, or use where you are
• Get a 15, 30 or 45 minute loop with 2 to 4 stops at cafés, parks and landmarks
• Change it: tap the map to add a stop, swap or remove stops, pick easy, medium or hard
• Walk it without the map. Stuck? Ask for a hint, take a 5-second map check, or tap "I'm lost"
• See how you did: a memory score, how much of your walk was on the route, and your path on the map

PRACTISE MODE
Study the route against the clock, point the way home from each stop, then rebuild your route on a blank map. A workout for your sense of direction.

PRIVATE BY DESIGN
No account, no ads, no tracking. Your walks and GPS path stay on your phone. GPS recording is optional.

Map data © OpenStreetMap contributors. Routes come from community map data and may be inaccurate. Always obey traffic signals and stay aware of your surroundings.

## Keywords (App Store, 100 characters, comma-separated, no spaces needed)

```
navigation,memory,walking,orienteering,brain training,sense of direction,map,explore,city walk,route
```

## Categories

- App Store: primary **Navigation**, secondary **Health & Fitness**
- Google Play: **Maps & Navigation**

## Other fields

| Field | Value |
|---|---|
| Age rating | 4+ (App Store), Everyone (Play). No objectionable content. Answer "No" to all content questions. |
| Price | Free |
| Privacy policy URL | https://guycalloway.github.io/wayfinder-outdoors/privacy.html (live once GitHub Pages is on) |
| Support URL | https://github.com/guycalloway/wayfinder-outdoors/issues (or a page of your own) |
| Marketing URL | Optional: https://guycalloway.github.io/wayfinder-outdoors/ |
| Copyright | © 2026 [your name] |

## What's New (version 1.0.0)

First release.

## App Review notes (App Store Connect → App Review Information → Notes)

> Wayfinder works without signing in. To try it without going outside, tap "Try the demo town (works offline)" on the first screen, then "Walk it from memory". Use "I've arrived" to move between stops.
>
> Location: used to start a walk where you are and, if the user leaves "Record my path with GPS" on, to record the path walked. Background location (UIBackgroundModes: location) keeps recording while the phone is locked during a walk, which is the normal way to use the app (phone in pocket, walking from memory). Recording stops when the walk ends. Location never leaves the device.

## Screenshots

Generated from the demo town by `npm run screenshots` (in `store/screenshots/`):

| Folder | Size | Use for |
|---|---|---|
| `iphone-6.9/` | 1320 × 2868 | App Store, 6.9" iPhone (the one set App Store Connect requires; it scales down for smaller iPhones) |
| `iphone-6.5/` | 1284 × 2778 | App Store, 6.5" iPhone (optional) |
| `android-phone/` | 1080 × 2340 | Google Play phone screenshots (2 to 8) |
| `../google-play/feature-graphic.png` | 1024 × 500 | Google Play feature graphic |
| `../google-play/icon-512.png` | 512 × 512 | Google Play app icon |

Suggested captions if you add text frames later: 1 "Get a walking loop anywhere", 2 "Walk it from memory", 3 "Stuck? Take a 5-second look", 4 "See every wrong turn", 5 "Train your sense of direction".

The screenshots show the synthetic demo town. Screenshots of a real area taken on your phone will look better and avoid any "doesn't reflect the app" question from review.

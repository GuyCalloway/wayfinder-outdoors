# Wayfinder Outdoors

Real-world walking routes from OpenStreetMap, built on the device, for walking from memory. This is a static PWA in plain ES modules, with no dependencies and no build step.

## How the app works

**Default flow:**
1. Choose **To a finish** or **Circuit from start**, then enter the start (and the finish): a place name, an OpenStreetMap or Google Maps link, coordinates, or 📍 your location. Start and finish must be within 5 km of each other. The app reopens your last trip next time.
2. Pick a route. For a circuit: **Short**, **Medium** or **Long** (about 15, 30 or 45 minutes) with easy, medium or hard turns, a loop past 2 to 4 landmark stops back to the start. To a finish: **Shortest** (the shortest safe walk, avoiding busy roads), or one of up to three suggested longer distances (about 1.3×, 1.6× and 2× the shortest) that go via landmarks such as cafés, parks and monuments. You can still change it: tap the map to add a stop, swap or remove stops, or ask for a new route at the same distance.
3. **Study the map.** North-up, with landmarks at turns marked ★ and named. **Show more landmarks** adds three more each tap: places within 50 m of the route first, then up to 120 m, preferring turns and junctions, and named corners ("Mill Lane & High Street") where there are few places. Extra landmarks also show on the map checks during the walk.
4. **Walk it from memory.** The map is hidden. **Hint** reveals a bit more each time: how far, how many turns, then the turn directions. **Quick map check** shows the map for 5 seconds. **I'm lost** shows the full map with your path so far and, if you turn it on, a live "you are here" dot. An optional gentle note, "You may be off the route", appears when GPS sees you more than 40 m from the route for two fixes in a row. It never says which way to go. Optional GPS records your path and detects arrival at each stop.
5. **Results:** a score (from memory, and % of your path on the route) and a map of the route you actually took. Green is on the route and red is off it.

**Practise mode** is the longer drill from the build plan: timed north-up study, then at each stop you point to the start on a dial, then you take the shortcut home and place the stops on a blank map. It's reached from the route screen or from results.

## What's in Phase 1

| Plan item | Where |
|---|---|
| Link parser: OSM `#map`, `mlat/mlon`, `/node|way|relation`, `osm.org/go` short links, `geo:` URIs, Google long URLs (prefers `!3d/!4d` over `@`), OsmAnd, plain coordinates, free text | `src/linkParser.js` |
| Typed search: Nominatim on submit only, 1 request/s, Photon fallback. OSM object URL lookup | `src/geocode.js` |
| One combined Overpass query per area (streets, POIs, park and water polygons), endpoint fallback on 429/5xx, IndexedDB cache | `src/overpass.js`, `src/storage.js` |
| Street graph with walk-cost multipliers and safety exclusions (motorway/trunk, `foot=no`, private access, driveways, primary/secondary with `sidewalk=no`, steps in step-free mode). Keeps only the largest connected piece | `src/graph.js` |
| A* (admissible heuristic) and Dijkstra | `src/routing.js` |
| Loop generator for 15/30/45 min with easy/medium/hard turn targets, salient stops (named, distinctive, at intersections), edge-reuse penalty, landmarks at turns, precomputed shortest way home from every stop | `src/generator.js` |
| Swap / change type / remove stop with instant re-route (pulled forward from Phase 2 because it was cheap) | `stopAlternatives`, `rerouteStops` |
| Routing in a Web Worker | `src/worker.js`, `createRoutingWorker()` in `src/index.js` |
| North-up canvas map with north arrow, scale bar and always-visible "© OpenStreetMap contributors". Study, blank and review modes | `src/render.js` |
| Scoring: blank-map placement (survey), dial pointing home, peeks and "I'm lost" (map-free) | `src/scoring.js` |
| Editable route: tap to add a stop (`stopsWithAddedPoint`), swap, remove | `src/generator.js` |
| Walk hints (3 levels) | `src/hints.js` |
| Optional GPS: `watchPosition` + Screen Wake Lock, accuracy gating (>50 m ignored), arrival after 2 fixes inside max(25 m, 1.5 × accuracy) of the stop or its route access point, off-route detection (>40 m for 2+ fixes). Pulled forward from Phase 3 for the "show the route you took" result | `src/tracking.js` |
| App shell, service worker, manifest with Android share target | `index.html`, `app.js`, `sw.js`, `manifest.webmanifest` |

## Run it

```
npm test                       # 48 tests, Node 20+
npx serve .                    # or any static server, then open the root page
```

GPS and the service worker need HTTPS (localhost is fine). The home screen has a **Try the demo town** button that uses a synthetic town, so the whole flow works with no network. **Developer mode** is on automatically on `localhost`, or add `?debug=1` to the URL. It shows the full technical cause under any error (every server tried, its HTTP status and its error text) and exposes app state as `window.__wo`. Everyone else sees a short message for the kind of failure (bad request, area too big, server errors, busy, offline). The details are always logged to the console with a `[wayfinder]` prefix.

To deploy, put the folder on any static host (GitHub Pages, Cloudflare Pages).

## iPhone and Android apps

The same files are wrapped with [Capacitor 9](https://capacitorjs.com/) in `ios/` and `android/`. There's still no bundler: `npm run build` copies the app into `www/` (git-ignored) and vendors `@capacitor/core` so `src/platform.js` can reach the native plugins.

```
npm ci                 # Node 24+
npm run ios            # build, sync and open Xcode (needs a Mac with Xcode 27+)
npm run android        # build, sync and open Android Studio
npm run assets         # regenerate native icons and splash screens from assets/
npm run screenshots    # regenerate store screenshots from the demo town
```

In the apps, walk recording uses a native location watcher that keeps going with the screen locked. `src/config.js` lists the OpenStreetMap services and reads `config.json` from the website on start, so servers can be switched or turned off without an app update. Store submission steps, the listing draft and screenshots are in [`store/`](store/release-checklist.md). The privacy policy is `privacy.html`.

## Choices I made (the plan left these open)

- **Plain JS, no framework, no bundler.** I couldn't see the existing app, so this is the easiest form to drop in. It can be converted to TypeScript or the app's framework when it's wired in.
- **Walking speed 4.8 km/h.** 15/30/45 min gives a target of 1.2/2.4/3.6 km. The Overpass radius is the walk length ÷ 2.5, kept between 500 m and 2.5 km.
- **Stops per difficulty:** easy 2, medium 3, hard 4. Turn targets are 4/8/12 as in the plan. A turn is a bearing change over 35° at a junction with three or more ways.
- **Primary/secondary roads with no sidewalk tag** are allowed at 3× cost rather than excluded, because untagged sidewalks are common and excluding them breaks the network in many towns. Roads tagged `sidewalk=no` are excluded.
- **Scoring for the default walk:** "From memory" starts at 100 and loses 8 per hint, 12 per quick map check and 35 for "I'm lost". With a GPS track, the overall score is half that and half the % of your path on the route.
- **The point-home dial is in the north-up map frame** ("imagine the map, point to the start"), so it needs no compass. The compass comes in Phase 3.
- **Organic Maps links are not decoded.** The user is asked to copy coordinates instead, as the plan allows.

## Not done yet, or not verified

- **Not tested against live OpenStreetMap data.** Overpass and Nominatim are blocked from the sandbox where this was built, so every test uses a synthetic town that mimics Overpass output. The first real check should be loading a real area in a browser.
- On a dense grid, hard walks can overshoot the turn target (25 turns against a target of 12 in one benchmark). Length matching is good: within 0–10% of target.
- Performance on a synthetic area with 3,600 nodes: 110 ms to build the graph, 120 ms to generate a route, in Node on a server. This still needs measuring on a mid-range phone.
- GPS was tested only with simulated positions in headless Chrome, not on a real walk.
- Saved walks reopen on the map, but editing one needs the area reloaded first.
- Short Google links (`maps.app.goo.gl`) show the "paste the long URL" fallback. The Cloudflare Worker is Phase 1b.

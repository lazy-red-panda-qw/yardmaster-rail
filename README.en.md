# Yardmaster

**Work a freight yard between passenger trains.** Couple a cut of wagons, decide where to split it, and clear the route before the next express arrives. A more powerful locomotive can pull a longer train, but it also takes up room on the headshunt.

[简体中文](README.md) · [Map credits](DATA_LICENSE.md) · [MIT](LICENSE)

![A passenger train entering platform M6-2 at Yokkaichi](docs/reverse.jpg)

Yardmaster is a top-down railway shunting and dispatch game built with TypeScript, React and Canvas. The game interface is in Simplified Chinese.

- **Oakridge** starts with a compact SW-07, a four-wagon inbound train and three industrial sidings. Learn coupling, brake preparation, splitting and delivery.
- **Yokkaichi** brings passenger services, freight movements, a refinery and a cement terminal into the same timetable. Set routes by hand or use automatic routing. The dispatch desk shows conflicts, upcoming arrivals and route locks.

## Run locally

Tested with Node.js 22.21.0 and pnpm 11.22.0.

```sh
git clone https://github.com/lazy-red-panda-qw/yardmaster-rail.git
cd yardmaster-rail
pnpm install --frozen-lockfile
pnpm dev
```

Open the address printed by Vite. The included maps work without a map service or API key.

## First shift

1. Start in Oakridge and press **1** to select SW-07. Under **连挂** (couple), choose train #402 and click **派发连挂**.
2. Wait for the brakes to charge. Use **推解** (push and uncouple) to choose a coupler and click a track label to select the destination.
3. Confirm with **推送并解挂**. Watch the loading indicators and arrange pickup when the order is ready.

Scroll to zoom. Drag with the middle or right mouse button to pan. **F5** saves and **F8** restores the current map. Use **系统 → 导出** to back up a save before changing browsers, ports or hosts. Yokkaichi's 44-signal layout keeps separate progress from older 51-signal saves.

Click or press a key to enable audio. Open **系统 → 音频设置** for master volume, mute and previews for trains, equipment and dispatch alerts. Web Audio mixes [railway recordings and synthesized effects](src/audio/CREDITS.md) locally. Zoom out to soften yard sounds or pan to follow an engine in stereo. The browser remembers your mix separately from saved games.

## Build and test

```sh
pnpm run check:maps
pnpm run check:surveys
pnpm test
pnpm build
pnpm preview
```

Run `pnpm dev:signals44` to practice [manual dispatch](http://127.0.0.1:5144/?case=manual), [reverse arrivals](http://127.0.0.1:5144/?case=reverse) or [blocked routes](http://127.0.0.1:5144/?case=blocked) with separate saves.

![A signal protecting the entrance from Nagoya](docs/manual.jpg)

## License

Original game code is available under the [MIT License](LICENSE). The Yokkaichi map includes © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) data under ODbL 1.0. Some harbour landmarks were estimated from Geospatial Information Authority of Japan aerial imagery. See [data sources and terms](DATA_LICENSE.md). Railway operations are simplified for gameplay.

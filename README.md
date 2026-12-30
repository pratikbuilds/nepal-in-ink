# Nepal in ink

Nine landscapes of Nepal in ink and watercolor, on one sheet of paper you can move around in. Every line, wash and person is drawn by code written in the [Blood](https://github.com/anomalyco/blood) language. No picture, photo or image generator was used.

**[Open it: nepal-in-ink.pages.dev](https://nepal-in-ink.pages.dev/)**. Drag to move, scroll or pinch to zoom.

[![Nine landscapes of Nepal](pictures/nepal-in-ink.jpg)](https://nepal-in-ink.pages.dev/)

The Khumbu is at the top, the hills and the Terai are at the sides, and four places of the Kathmandu valley run down the middle and front.

## Built on Gothic World

This is built on the engine of [Gothic World](https://github.com/kevintngo/gothic-world) by Kevin Ngo (MIT, see `LICENSE`). The pen, the washes, the people and the page's viewer come from Gothic World; the landscapes, buildings, animals and trees in `src/himal.blood`, `src/newar.blood` (carved temples, doors, windows), `src/bazaar.blood` (street goods), `src/hills.blood` (what stands and lies about in the hills: tents, swings, taps, boats, honeycombs), `src/herds.blood` (mules, goats, hens, peacocks, the tiger, the elephants), `src/valley.blood` and `src/nepal/` are new.

## The places

| Landscape | File | What is in it |
| --- | --- | --- |
| Khumbu | `src/nepal/khumbu.blood` | A peak like Ama Dablam, a monastery, a yak train, a trekkers' camp |
| Phewa lake | `src/nepal/phewa.blood` | Machapuchare, the Tal Barahi temple, rowing boats, paragliders |
| Annapurna gorge | `src/nepal/gorge.blood` | Rhododendrons, a footbridge, mule trains, rafters, a honey hunter |
| Rice terraces | `src/nepal/terraces.blood` | The middle hills at planting and at harvest, a swing, a plough |
| Swayambhu | `src/nepal/swayambhu.blood` | The stupa above Kathmandu and its long stair |
| Chitwan | `src/nepal/chitwan.blood` | Rhinoceroses, elephants, a tiger, gharials, Tharu houses |
| Boudhanath | `src/nepal/boudha.blood` | The great stupa, its wall of prayer wheels, the ring of houses |
| Durbar Square | `src/nepal/durbar.blood` | Kathmandu's old palace, its pagodas, Kala Bhairava, the market |
| Pashupatinath | `src/nepal/pashupati.blood` | The golden temple on the Bagmati and the evening lamps |

They are imagined from what these places are like, not surveyed from maps.

## Draw it again

You need Blood 0.0.25 in `~/.blood`, or its path in `BLOOD`.

    ./build.sh                    # the drawing program
    ./build.sh pictures khumbu    # a large picture
    ./build.sh page khumbu        # what the page loads
    ./build.sh ink                # the inking program, Blood compiled to WebAssembly (needs wasm-ld)
    ./build.sh site               # only what a web server needs, in .site/

`src/` is all the drawing. `page/` holds the finished drawings, packed for the browser; its two scripts `city.js` and `moving.js`, from Gothic World, load them, place them and handle the mouse. `pictures/` has each landscape as a large picture.

To look at the page on your own machine, serve this folder with any web server and open `index.html`.

## License

MIT, as Gothic World. See `LICENSE`.

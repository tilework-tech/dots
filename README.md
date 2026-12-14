# Dots

Dots is a real-time strategy game for browsers and phones. Play the campaign, try skirmishes
against the computer, or challenge a friend online.

[Play Dots](https://dots.noriagentic.com)

Use Node.js 22.12 or later. Run `npm ci` and `npm run dev`, then open the
local URL printed by Vite. Run `npm run typecheck` and `npm test` to check
the game. Use `npm run build:web` to build the browser client.

## License and credits

Dots is available under the [MIT License](LICENSE). The browser build
includes [notices for Three.js, PostHog and their bundled code](public/THIRD-PARTY-NOTICES.txt).
The [bundled fonts](public/fonts/README.md) retain their SIL Open Font
License 1.1 terms. Keep those notices with redistributed builds.

The field art, portraits and visual studies include images generated with
OpenAI tools. The game also draws terrain and sprites procedurally and
synthesizes sound effects with Web Audio. The adaptive score uses the kick
and two low toms from Karoryfer Samples’ [Big Rusty Drums](https://github.com/sfzinstruments/karoryfer.big-rusty-drums)
([CC0 1.0](https://github.com/sfzinstruments/karoryfer.big-rusty-drums/blob/main/LICENSE)).
The [audio credits](public/THIRD-PARTY-NOTICES.txt) identify each recording.
Trailer recordings have separate licenses
and are outside the game's MIT grant.

The MIT license grants no trademark rights. GitHub, Nori Agentic and Jiro
marks belong to their respective owners. The menu links identify their
destinations.

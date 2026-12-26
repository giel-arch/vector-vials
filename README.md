# Vector Vials

[![Made with pollinations.ai](https://raw.githubusercontent.com/pollinations/pollinations/main/packages/ui/src/brand/badge-made-with.svg)](https://pollinations.ai/?ref=badge)

**Daily semantic alchemy.** Every puzzle is a tiny piece of vector arithmetic:
mix `A − B + C` into a secret target vector, then brew words until your guess
lands close enough. The scores are real cosine similarities computed from
Pollinations embeddings.

Play at **[vector-vials.pollinations.app](https://vector-vials.pollinations.app)**.

![Vector Vials screenshot](docs/screenshot.png)

## How it works

1. A formula such as `king − man + woman = ?` defines a target. Pollinations
   embeds the three ingredients (`openai/text-embedding-3-small`) and the app
   computes `A − B + C`, then normalizes it.
2. Each guess is embedded through the same model and scored by cosine
   similarity against the target.
3. Reach the puzzle's target strength within five brews. Nearby words can win
   too — the vectors decide, not a hard-coded answer list. Every puzzle also
   lists a reference brew, a threshold calibrated slightly below that brew's
   score against a common-word vocabulary.
4. **Daily** deals one formula for everyone and rolls over automatically at
   00:00 UTC without a reload (progress is stored locally in `localStorage`).
   **Practice** deals random formulas from the pool whenever you want another
   round.

The puzzle pool lives in `puzzles.js`; pure rules and vector helpers live in
`game-logic.js` and `vector-math.js`.

## Pollinations usage

- **Embeddings:** every brew sends `POST https://gen.pollinations.ai/v1/embeddings`
  with the bearer token from the connect widget. The first brew for a puzzle
  embeds the three ingredients and the guess in one request; later guesses send
  only the new word, and ingredient vectors are cached per puzzle in memory.
  Requests are sequential.
- **Sign-in and billing:** the header embeds the official
  `<polli-connect>` widget from `@pollinations/ui`. There is no `app-key` and
  no key to paste: the button runs the Pollinations Pay OAuth consent flow, the
  key stays in the browser tab's `sessionStorage`, and each player pays from
  their own Pollinations balance or quest credit. The widget markup requests
  `budget="0.5"`, `expiry="7"` and the embedding model below.
- **Model:** `openai/text-embedding-3-small` (a free model —
  `paid_only: false` — so the complete default experience works on quest
  credit). Embedding requests cost fractions of a cent; a single brew is one
  short request.
- **Backend:** none besides Pollinations. The app is static HTML, CSS and ES
  modules with no build step and no other network calls beyond loading the
  connect widget from jsDelivr, the Pollinations badge image, and Pollinations
  APIs.

## Run locally

No build step or dependencies are required. Serve the folder over HTTP (ES
modules do not run from `file://`):

```sh
npm start          # tiny zero-dependency static server on http://localhost:4173
# or: npx serve .
```

Then open the printed URL. Browser sign-in with the connect widget works on
`http://localhost` and on any HTTPS host; the consent screen shows the hostname.

Run the tests (Node 20+):

```sh
npm test
```

Generate a played-state screenshot (`docs/screenshot.png`) with Playwright (uses
the real app, a captured embedding fixture for the `king − man + woman` daily
puzzle, and stubbed account responses so the connect widget renders signed in
without a secret):

```sh
npm install --no-save playwright@1.49.1
npx playwright install chromium
npm run screenshot
```

## Repository layout

```text
index.html                 page shell, connect widget, badge
styles.css                 dark apothecary theme and responsive layout
app.js                     game state, Pollinations calls, rendering
game-logic.js              pure daily selection, validation, grading helpers
vector-math.js             dot product, normalization, cosine, A − B + C
puzzles.js                 calibrated puzzle pool and model id
favicon.svg                cauldron mark
test/                      node:test suites and embedding fixture for screenshots
docs/screenshot.png        real app screenshot for the catalog listing
scripts/serve.mjs          tiny local static server
```

## Quest

Built for Pollinations quest
[#23936 — A game played with embeddings](https://github.com/pollinations/pollinations/issues/23936).

## License

[MIT](LICENSE)

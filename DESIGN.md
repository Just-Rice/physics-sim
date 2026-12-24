# Design: Marble

Read this before changing anything people see. The app is a place you step into, not a tool with a dashboard. Its genre is **atmosphere**: dark, quiet, slow, with very little text.

## One object

A swirled glass marble is time, and it is everywhere. It is the control at the bottom of the screen, it starts the dominoes, it holds each scene in the picker, it greets you the first time, and it is what's left when the graphics fail. If a new screen needs a picture, it is the marble or something seen through one. Don't add a logo, a mascot or an icon set beside it.

## Time

- Rolling right makes things happen. Rolling left means they never did. **Undo is the same roll**, so there is no separate undo button.
- Everything that happens goes on a tape (`src/sim/Timeline.ts`): objects, cloth, jelly, water, and what the person did. Each dot on the rail is something they did.
- Scenes open held, and wait. Undo leaves time held, so you can look. Letting go from the past carries on from there.
- Each scene waits at the moment you left it.

## Every screen answers three questions

| Where | Says | Example |
|---|---|---|
| Left, above the marble | What just happened | "7 of 20 dominoes down" |
| Middle | The one thing you can do now | "Let go", "Hold", "From the start", "Add something" |
| Right | What to try next | "Roll left to undo" |

This line is the only place the app speaks. No pop-up messages, badges or banners. The scene's name is always top left, the tool always top right, and neither moves.

Anything else (adding things, light and gravity, one object's details) is a sheet that is closed until asked for. `Esc` closes it.

## Words

Write the way a calm person talks. Full, short sentences. No jargon, no exclamation marks, no "Oops".

- Be specific: counts, names, times. "Cleared 8 things", not "Scene cleared".
- When something fails, say what, and offer the way on: "There is no room for more cloth, jelly or water. **Allow more**".
- New things worth counting get a rule in `src/app/story.ts`.

## The worst moment

The browser can take the graphics away. The scene is held outside the graphics card, the screen says so with the scene's name, time and count, and it comes back by itself, with ray tracing if it was on. If it doesn't, "Try again now" reloads the page and returns to the same moment. Treat any new failure the same way: first say what is safe.

## Look

| | |
|---|---|
| Type | Jost, one family, weights 400 and 500. Sentence case. |
| Sizes | 46 titles, 26 scene name, 20–22 status and tool, 18 hints and buttons, 16 and 15 inside sheets |
| Near-black | `#020607`, and `#071215` for sheets |
| Cream | `#ece6da`, for words and for the one solid button |
| Dim | `#a9b9b8`, for anything secondary |
| Warm | `#ffb37a`, from the marble. Only for selection, dots on the rail and a link inside the status line. |
| Trouble | `#ffb0a0` |
| Corners | pills are fully round, sheets are 20 |

Buttons are an outlined pill or plain words. One solid cream button per screen at most. The colours are variables at the top of `src/ui/styles.css`.

The default light (`quiet` in `src/render/environment.ts`) is a dark room with one warm lamp. The floor fades to black a few steps away. Scenes that need another light (space, the moon, water, glass) set their own.

## Movement

Things settle, they don't bounce. The marble turns exactly as far as it travels. Everything stands still for people who ask for less motion.

## Phones

Same three answers, stacked, with the pill beside them. Sheets rise from below. Nothing a finger needs is smaller than 44 pixels.

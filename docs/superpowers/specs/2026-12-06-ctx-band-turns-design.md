# ctx 0.9.0: the turn count in the band, and no `ctx` word

Short design, approved in conversation on 2026-12-06.

## Intent and why

The pane already says `· 5 turns` beside the trend (`register.tsx`, from `$.session.turns()`), because the
sparkline is capped and skips repeats and cannot be counted by eye. The person wants the same count in the
band, so the figures there (`+2k`, `+$0.79`) have a visible denominator without opening the pane. The band's
`ctx` word comes out in the same release: the 🧠 says what the band is, and its 4 columns (word and gap) pay
for the 4 the count adds, so the band is no wider at 120 columns.

## Goals

- A dim turn count in the band from 120 columns: `·5t` at 120 to 159, `5 turns` (`1 turn`) from 160.
- The band starts with 🧠 and then the bar. No `ctx` word, calm or hot.
- Bands under 120 columns draw exactly as they do today, except for the missing word.

## Non-goals

- No other pane stat moves into the band. The session total, cache hit, requests, `~N/turn` and "last turn
  was N% of it" are already in the band (at the right widths, or only when abnormal) or are pane material.
- No setting, no command. The count has no switch: it is a number, not a dollar figure.

## Anti-goals

- A band that wraps or loses a piece it has today at any width. 80 columns must not change in width terms.
- A count that reads as part of the delta (`+2k·5t` reads "+2k over 5 turns", which is wrong), so it is its
  own item, never glued to `+2k`.

## Approaches considered

1. **Own dim item after the delta, wide bands only** (chosen): smallest, no misreading, narrow bands untouched.
2. **Folded into the trend (`+2k·5t`, from 100 columns)**: one tier earlier, but misreads as a rate.
3. **Leave it in the pane**: no change; the count stays a keypress away.
4. **Show it only at milestones**: matches the band's exceptions-only habit but is useless as a reference.

For the `ctx` word: **drop it entirely** (chosen) over showing it only while a warning stands, which keeps the
alarm but shifts the band by 4 columns when the warning appears.

## Decisions

- Pure helper `bandTurns(turns, cols)` in `fmt.ts`; the band calls `$.session.turns()` as the pane does, and a
  failed call hides the count.
- The near-auto-compact signal is now the foam breathing, the `⚠ ~N turns` badge in the hot colour, and the
  fill colour. With `animation: off` the badge stays still in the hot colour.
- The `Context` text drawn before the first reading stays.
- Version 0.9.0 (a visible change), `plugin.json` and `hooks/version.ts` together.

## Left to the builder

Placement among the band's `Box` children (after the delta, before the cost suffix), the exact `dimColor`
styling, and dead code the word's removal leaves behind (`CLAUDE_ORANGE`, `heat`).

## Open

`DESIGN.md` records that nobody has checked whether `session.turns()` counts a resumed conversation's earlier
turns. The band shows whatever the pane shows.

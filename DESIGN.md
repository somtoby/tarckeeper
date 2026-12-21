# tarcKeeper design rules (part of the reusable TARC kit)

## One step drives everything
- `--ds` is the dot step: the spacing of the background dot grid. App pages use 16px; the sign-in page uses 24px on phones and 28px from 1000px wide.
- Gaps, paddings, card and tile sizes, button heights and text line heights are whole multiples of `--ds`, so the layout and the pattern can't drift apart.

## Where things sit on the grid
- **Box edges** (cards, tiles, fields, buttons, tab strips) sit midway between dot rows and columns. A box's width and height are whole steps, so if one edge is midway, the other edge is too.
- **Lines of text** sit on a dot row: a line is one step tall (or three steps for big titles), and it starts midway, so its centre lands on a row.
- **Free-standing text** (outside a card) gets a background-coloured mask, so it hides the dots on its own line as if it replaces them.
- **The logo** is exactly three steps wide, and its nine circles sit on nine grid dots. Background marks are the same logo, swapping in for 3x3 groups of dots.

## The dot field
- The base grid is faint pinpricks everywhere. Away from the content, dots grow in slow moire bands (a nod to the dotted colour-vision test plates) and faint logo marks appear, absent near the content and nearly solid at the window edges (exponential curve).
- Each mark differs a little in size, tilt and shade, and its orange-cross slot points up, down, left or right, never matching its neighbours. A fresh layout is drawn on every page load, with the same rules.
- After sign-in, the field fills only the empty sides on wide screens, never behind content.

## Checking
- Measure, don't eyeball: every box edge and text line is checked against the grid at phone, tablet and desktop widths in light and dark before release. Report each fix as a "Grid catch".

## Ethos
- Favour compounded, self-referring symmetry: one element echoing another (logo dots replacing pattern dots, one spacing driving every size).

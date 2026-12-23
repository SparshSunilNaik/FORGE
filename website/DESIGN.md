# Design of the website

Name of the concept: **The Foundry.** The website shows one object, an application taken apart, and lets you handle it.

## The object

Every block is a capability from the registry of the released version, and it lies over exactly the blocks that it
needs. The plan comes from the workbench (`apps/workbench/web/plan.ts`), where a test holds it against the
registry. So the drawing cannot show a relation that does not exist.

It is drawn in the browser by a small renderer of its own (`src/scene`), without a 3D library: machined metal, milled
signs, one lamp, and the light of the foundation from below. It draws only while something moves, and then stops. All
drawings of a page share one WebGL context. Without WebGL a still takes its place, and without scripts everything can be
read.

## Two openings

Two compositions were built and compared at 1440 by 900 pixels.

| | A, “Overlap” | B, “Drawing sheet” |
| --- | --- | --- |
| Layout | A headline of four lines at the left, the object behind its end at the right | The question across the whole width, the object in the middle with names on both sides, the answer at the lower right |
| Good | Everything can be read at once | The sentence takes the time that the eye needs for the object. The names make it a technical drawing |
| Weak | A usual split layout. The last line stood in the glow and was hard to read. No room for names | In the first draft the object hid words, and names ran into letters |

**B was chosen**, with the object below the question instead of in front of it. On narrow screens the same order goes from top to
bottom: question, object, answer, copy, actions.

## Rules

- **Colour:** Graphite `#141310`, Carbon `#201E19`, Alloy `#36322A`, Molten amber `#F39A32`, Ceramic `#EDE8DC`. Amber is for what is
  hot: the foundation, a choice and what it needs, and the main action.
- **Rhythm:** Dark sections are the foundry. Light ones are the manual: reasons, installation, evidence and documentation.
- **Type:** Archivo, wide for headings and normal for text. Martian Mono only for what you could type. Both are served from
  here.
- **Shape:** Cut corners as in the wordmark, for buttons and code. No rounded cards, no shadows under boxes.
- **Motion:** One entrance, in which the parts arrive in the order of their needs. After that, only answers to a person. With
  “reduce motion” everything is in place at once.
- **Words:** Plain, and honest about limits. Limits have the same size as strengths.

## What the review changed

- The names ran into the text of the opening. They now end above it.
- The list of capabilities in the builder pushed the result out of sight. It shows what can be added, and sums up the rest.
- Commands were hidden behind their button for copying. They wrap between words, and on phones the button is below.
- The main button was below the first screen of a phone.
- WebKit cut the light of the bench off at a hard edge. Colours no longer exceed their alpha.
- Every section had the same head. Those with one column of content now have one column of head.

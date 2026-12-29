# Keep original pixels

Choose this when the supplied character should keep the exact original drawing at rest. The artist separates the visible artwork and draws continuations that movement will reveal. Use **Redraw** when changing proportions or inventing another framing. An existing chibi illustration can keep its own pixels with the proportions switch off.

## Prepare a registered stack

Set `artwork` to `"cutout"` in commission.json. Place `reference.png` in the kit root. Use 8-bit, non-interlaced RGB or RGBA PNGs. Every part uses the same width, height and origin as the source. Use RGBA for transparent layers and masks. Keep the original reference intact. If the common canvas exceeds the [kit limits](README.md#layer-contract), report it before resizing.

1. Assign each visible character sample to exactly one owner. A hidden strand is still attached to its visible tip. Separate the sleeve from the jacket front, hair from the earring, hand from cuff and leg from boot. Keep ink, shadows and glints with the surface that carries them.
2. Make a **binary alpha mask** per owner. Set alpha to 255 where selected and 0 elsewhere. The checker reads original RGB and alpha directly from the reference, including partially transparent pixels. Alternatively, supply exact visible RGBA layers. Never retouch visible samples or flatten the whole portrait over a rig.
3. Paint missing extensions separately. Continue the scalp behind a fringe, skin behind the eyes and clothing, the back of a collar, wrist inside a cuff and ankle inside a boot. All added samples in the neutral stack must be behind opaque owners. Draw new expression interiors separately. Check that controls hide them at rest.
4. Record the stack back to front in `parts-01/manifest.json`. Use [rig roles](README.md#layer-contract) and preserve the same stack for each take. This minimal example assumes a transparent portrait whose artwork consists of the face, two eyes and mouth.

```json
{
  "width": 1200,
  "height": 1440,
  "layers": [
    {"id":"head","role":"face","mask":"masks/face.png","hidden":"fills/face.png"},
    {"id":"eye_R","mask":"masks/eye_R.png"},
    {"id":"eye_L","mask":"masks/eye_L.png"},
    {"id":"mouth","visible":"visible/mouth.png"}
  ]
}
```

- For an opaque source, include `"background":"paper.png"` at the top level when needed. Put unassigned background pixels there exactly as supplied. The background stays out of the character rig. Never use it to hide missing character parts. A partly transparent character edge must have transparent paper beneath it. An opaque image with baked-in edge colors can retain a fringe on another backdrop. Inspect it on light and dark.
- Use unique IDs and roles. The role defaults to the ID. Use letters, digits, underscores and hyphens for names. PNG paths are relative to the stack folder, with forward slashes.
- Each entry accepts `mask` or `visible`, plus optional `hidden`. A wholly occluded layer may have only `hidden`. An optional `file` supplies a combined PNG that must agree with the split. Blank layers fail.
- For an extra expression surface use `alternate` alone as the PNG path. Supported roles are `mouth_inner`, `mouth_teeth`, `mouth_tongue`, `lip_lower`, `blush_L` and `blush_R`. Follow the mouth grouping in the layer contract. Alternates are excluded from the painting check. Inspect their actual visibility in the export.

## Start from one flat picture

This step is experimental. `npm run split` turns rough shapes into the masks, hidden paint and manifest described above. You decide what the parts are and where they continue. The tool moves each rough edge to the drawn one, keeps every visible pixel and paints what lies behind a part in front. It needs `reference.png` in the kit root.

1. **Look through a grid.** Save the whole picture first, then every area with detail. The numbers along the edges are pixels of the original, so points can be read off directly.

   ```sh
   npm run split -- --grid grid-all.png
   npm run split -- --grid grid-eye.png 420,455,160,110
   ```

   Make a separate view for each eye, the mouth, the fringe, the side hair and the collar. An area of 100 to 200 pixels gives points that are right to about a pixel.
2. **Write the shapes** in `shapes.json`, from back to front. Describe each part as if nothing covered it, like a paper cutout. The face continues below the fringe, the eye white below the iris, the neck below the chin.

   ```json
   {
     "parts": [
       {"id":"hair_back","shapes":[[[270,405],[640,120],[985,500],[640,770]]]},
       {"id":"face","shapes":[[[430,400],[850,400],[800,700],[640,810],[480,700]]]},
       {"id":"eye_R","slack":3,"shapes":[[[452,510],[490,486],[562,503],[545,547],[482,550]]]},
       {"id":"mouth_inner","alternate":true,"color":"#6e2430","shapes":[[[600,698],[674,698],[637,725]]]},
       {"id":"lip_upper","ink":true,"shapes":[[[592,688],[676,688],[676,708],[592,708]]]}
     ]
   }
   ```

   - `slack` is how many pixels an edge may move. It has to be larger than the error of your points. Set it once next to `parts` for the whole picture, where the default is about 1% of the longer side, and per part where neighbors are close. Use about 3 on eyes read from a close view.
   - `ink` picks only the drawn line inside a loose shape. Use it for a mouth line or a thin brow. Where hair covers the line, it continues in the same course, width and colors, so a brow stays whole when the fringe moves away. Draw the shape to the real end of the brow, also below the hair, and leave some free skin inside it on both sides. A ring or a forked line is not continued. Where two `ink` shapes overlap, the later one takes the drawn line there.
   - `color` sets the hidden paint when nearly nothing of a part is visible.
   - `alternate` draws an expression surface that the picture does not show, in one flat color.
   - `holes` takes shapes to leave out, such as the opening of a sleeve.
3. **Separate what moves on its own.** Give the upper lash and the lower lash (`lash_lower_R`, `lash_lower_L`) their own parts. In one part the lower lash stays behind when the eye closes, and the lid sits too high. Separate the side hair from the fringe, and the neck and the inside of a collar from the body.
   A mouth that is drawn shut needs care, because the three lip layers expect an open one and would pull it together at rest. Make only the drawn line `lip_upper`, leave a shadow under the lip on the face, and add `mouth_inner` and a skin colored `lip_lower` as alternates below the line. Then give the rig the height of the drawn line in a fitting module: `export const rigOptions = { closedMouth: { line: [[596,698],[637,697],[678,698]] } }`.
4. **Split and look.** Run `npm run split -- shapes.json parts-01` and open `parts-01/check.png`. It shows who owns which pixel and every part with its hidden paint. Correct the points of a part that is incomplete, holds a piece of its neighbor or has the wrong hidden color, then split into a new folder. A plan with a wrong id, shape or color stops before the folder is written.
   On a transparent picture, paint that touches a shape always joins a part, also where it lies beyond the rough edge. The tool counts those samples, and the visible samples that touch no shape, such as a cast shadow, which stay in `paper.png`.
5. Continue below with `npm run cutout`. Then check the closed lids, the smile, raised brows and both turns of the rig up close. That is where a wrong cut shows first.

Flat, clearly outlined drawings work best. Soft shading, thin brows and hair behind the body need more correction by hand, and hidden paint is a calm continuation without drawn folds or strands. Paint over a fill in `parts-01/fills` where more detail is needed.

## Verify, fit and review

Run from the kit root with unused output folders.

```sh
npm run cutout -- parts-01 proof-01
npm run rig -- --cutout parts-01 take-01
npm run review -- take-01 check-01 --reference reference.png --painting take-01/painting.png
```

The first command writes `painting.png` for the neutral character, `flattened.png` with its background restored and `cutout.json` with pixel counts and hashes. The check covers every visible RGBA sample at native resolution. It ignores RGB under zero alpha. A wrong color, missing pixel, double owner or exposed fill stops the build. The rig command repeats this check, assembles editable layers and writes a player and Iki model. A trusted optional fitting module can follow the output folder, as in `npm run rig -- --cutout parts-01 take-02 fit.mjs`. Use it for `follow` and `calibrate` only.

**Review the actual rig separately.** Matching hashes prove the layered reconstruction. They cannot guarantee the artist chose good cuts, the right background or correct neutral visibility in the player. Open the saved model, compare the exported rest against the painting and inspect turns, blinks, mouth openings, weight shifts and spring settling. Look for bright seams, floating ink and duplicates. Repair mask ownership, hidden coverage or the rig where the error starts. Keep previous proofs. Use `--previous check-01` on a new review for a matched comparison.

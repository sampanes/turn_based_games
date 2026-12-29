# Sci-fi stopwatch asset kit

This kit contains the original generated concept sheet, procedural vector artwork reconstructed from the earlier interactive prototype (not individually AI-rendered high-fidelity assets), and independent prompts for generating the high-fidelity replacements. Reference sheet and preview are opaque by design. All files under assets/ are SVG or actual RGBA PNG with transparent negative space.

## Layering
- Screen chassis and header behind functional UI.
- Center planet, grid, mechanical ring, radial tick marks, then energy arcs, then live time digits. All chronometer assets share the same 300 x 300 SVG viewBox.
- Rotate the cyan/violet energy layers around their center; draw the elapsed minute progress arc separately in SVG or Canvas.
- Put waveform and emitter below the timer; animate waveform in code.
- Use blank button shells with live labels and separate icons. All three button shells have identical dimensions.
- Use telemetry housing behind live lap/status text.

## Transparency
PNG alpha channel verified with Pillow: RGBA, minimum alpha zero, nonzero visible pixels, all four corners fully transparent. See alpha_validation.json. These checks verify the generated exports, not future AI output. The generation prompts require true alpha explicitly, but prompts alone cannot guarantee that a particular model supports it.

The exact procedural prototype was an inline interaction; this kit exports its design primitives, not a complete stopwatch application. Some decorative vectors are newly reconstructed approximations.

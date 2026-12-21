# Certificate templates

Certificates are drawn in the Worker: [Satori](https://github.com/vercel/satori) lays the template out, resvg turns it into the 3508 × 2480 PNG, and pdf-lib wraps that in an A4 PDF. The same drawing is the image for posts and the preview on the public verify page.

The admin has four built-in templates (Classic, Modern, Badge, Minimal) and "Your design", which places the fields on artwork you upload. To add your own template in code:

1. Open `certificates/index.tsx` in your copy of the repo.
2. Add an entry to `codeTemplates`, with a `name`, a `blurb` and a `render` function that returns the page as React elements. Start from one of the built-in templates in `server/certificates/templates.tsx`.
3. Deploy. The template shows in the admin's template picker and on Certification › Templates.

Satori supports a subset of CSS: flexbox only (no grid), and every element with more than one child needs `display: "flex"`. Sizes in `em` are a percent of the page width. `render` gets the learner's name, the course, the date, the ID, the verify link and the design's colors.

## Fonts

`fonts/` holds the fonts the templates can use: Geist, Geist Mono, Instrument Serif, Noto Sans Devanagari and Noto Sans Hebrew. See `fonts/README.md` to add or update them.

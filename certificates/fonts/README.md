# Certificate fonts

TrueType fonts used to draw certificates in the Worker. Satori uses them to lay the page out and
resvg uses them to shape the text (Devanagari, Hebrew). They have a `.bin` extension so the Worker
imports them as binary data. `npm run fonts` rebuilds them from the @fontsource WOFF files.

| File | Font | License |
| --- | --- | --- |
| geist-400.bin, geist-600.bin | Geist (Latin), by Vercel | SIL Open Font License 1.1 |
| geist-mono-500.bin | Geist Mono (Latin), by Vercel | SIL Open Font License 1.1 |
| instrument-serif-400.bin, -400-italic.bin | Instrument Serif (Latin) | SIL Open Font License 1.1 |
| noto-sans-devanagari-400.bin, -600.bin | Noto Sans Devanagari | SIL Open Font License 1.1 |
| noto-sans-hebrew-400.bin, -600.bin | Noto Sans Hebrew | SIL Open Font License 1.1 |

Copied from the @fontsource packages. The full license text is at https://openfontlicense.org.

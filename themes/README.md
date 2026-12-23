# Themes

Templates you add to your copy of the repo. Each one is a folder with a `theme.json`; after the next deploy it shows in Settings › Appearance next to the built-in Classic, Editorial and Studio, and the Appearance editor can change it like any other.

```json
{
	"name": "Midnight",
	"description": "Shown under the name in Settings › Appearance.",
	"base": "studio",
	"preset": "ocean",
	"mode": "dark",
	"radius": "sharp",
	"font": "geist",
	"headerLayout": "classic",
	"footerLayout": "columns",
	"footerDark": false,
	"colors": { "primary": "#0C4A6E", "accent": "#0284C7" },
	"css": ".site-header { backdrop-filter: blur(8px); }"
}
```

| Key            | Values                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------ |
| `base`         | `classic`, `editorial` or `studio`: which home page, header and footer layouts it uses     |
| `preset`       | `default`, `forest`, `sunset`, `ocean` or `violet`                                         |
| `mode`         | `light`, `warm`, `dark` or `auto` (follows the visitor's device)                           |
| `radius`       | `sharp`, `soft` or `round`                                                                 |
| `font`         | `geist`, `inter` or `serif` (Instrument Serif headings)                                    |
| `headerLayout` | `classic`, `centered` or `minimal`                                                         |
| `footerLayout` | `simple` (one line) or `columns`                                                           |
| `footerDark`   | `true` for a dark footer band                                                              |
| `colors`       | Optional hex colors: `primary`, `accent`, `background`, `foreground`                       |
| `css`          | Optional CSS added after the theme's own                                                   |

Everything is optional except the folder name, which becomes the template's ID (lowercase letters, numbers and dashes). Unknown values fall back to the base template's. The example in `midnight/` is a working theme.

Admins don't need the repo: Settings › Appearance › Theme file exports the current theme as JSON and imports one.

The CSS variables a theme sets, for your own CSS: `--primary`, `--link` (the accent), `--background`, `--foreground`, `--muted-foreground`, `--border`, `--radius`, `--button-radius`, `--font-body` and `--font-heading`.

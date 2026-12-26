# Code components

HTML and CSS components you add to your copy of the repo, for the page builder. Each one is a folder:

```
components/
  webinar-banner/
    component.json   name, description and fields
    component.html   the HTML, with {{ field }} placeholders
    component.css    the CSS (optional)
```

```json
{
	"name": "Webinar banner",
	"description": "A slim band for your next live session.",
	"fields": [
		{ "key": "text", "label": "Text", "type": "text", "perLanguage": true, "required": true },
		{ "key": "link", "label": "Link", "type": "link", "perLanguage": false, "required": true },
		{ "key": "hide_after", "label": "Hide after", "type": "date", "perLanguage": false, "required": false }
	]
}
```

- **Fields** are what editors fill in when they add the component to a page. Types: `text`, `longtext`, `image`, `link`, `date`, `number`, `bool`, `course`, `color`. Text, long text, image and link fields can be written per language; a language without a value shows the default language's.
- **Placeholders**: `{{ text }}`, or `{{ text: a fallback }}`. For an image field called `photo`, `{{ photo.alt }}` is its description from Settings › Assets, in the page's language. Values are HTML-escaped, and links must be site paths or http(s) addresses.
- **Hiding by date**: a date field called `hide_after` hides the component after that day.
- **Your template's colors**: `var(--primary)`, `var(--link)`, `var(--background)`, `var(--foreground)`, `var(--border)`, `var(--radius-lg)`, `var(--font-body)`, `var(--font-heading)`. The fonts include your own from Appearance › Fonts.

Components run in a sandboxed iframe with a strict content policy: they can't read the academy's cookies, sessions or admin, can't make network requests, and run no scripts unless the Owner turns scripts on in Settings › System. Links open in the page itself.

Repo components show in Settings › Components as "From the repo" and can be used on pages as they are. To change one in the admin, open it and choose "Copy to your library". Admins can also write components there without the repo.

(The site's own React components live in `app/components/`.)

# Videos

## Adding a video

In the admin: **Courses › New course**, then **Add video**. Drop an MP4 or a complete folder, check the captions and chapters, and **Publish**.

**An MP4 is enough.** The academy makes a cover and scrub pictures in your browser, and captions from the video's sound with Cloudflare's Workers AI. Expect a few wrong words in a hundred in English, mostly names, and more in other languages: correct them on the review page, before or after you publish. A video can't be published without captions, unless you say that nobody speaks in it.

- Speech to text uses your own Cloudflare account. The free daily allowance covers about 3.5 hours of video, and beyond that an hour costs about $0.03 on the Workers Paid plan ([pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/)). There's nothing to set up.
- It's off in `npm run dev`. To try it locally, sign in with `npx wrangler login` and start with `ACADEMY_AI=1 npm run dev`. It then counts toward your account's usage.

**Chapters, other languages and translated voices** can be added on the same page, or come together in a folder. To have one made for you, use **Copy prompt** on the review page and paste it into the chat in [CoAnimator](https://coanimator.com/download). The prompt has private links to the video and its captions that work for a day. Upload the folder it makes with **Replace video**, and have someone who speaks each language check the translation. The academy itself translates nothing.

### A course's cover

A course's card shows its first video's cover until you add one for the course itself: open the course, then **Details › Upload cover**. WebP, PNG or JPG, and 16:9 works best. It also shows at the top of the course page and as the picture of links shared to it. Each change is live at once.

### Changing a video later

Choose **Edit video** in the video's menu, on its course. You can add or remove languages, audio, captions and chapters, change titles in every language, and pick a new cover, also while the video is published. New audio and pictures reach learners once they're uploaded, captions with **Save captions**, and titles and chapters with **Save changes**.

The language switches on the page all move together: they choose the title you write, the captions you see, and the audio the preview plays. To add a caption, play to where the words start and press **Add line**. Each line's start and end time can be typed over.

For another language's audio, use an .m4a file, or any audio file or dubbed .mp4 that your browser can turn into one.

### The folder

The video's own audio is the original language; other languages add files:

```
what-shipped-2026-07/
  what-shipped-2026-07.mp4   the video (required)
  poster.webp                cover (optional)
  storyboard.webp            frames shown when scrubbing (optional)
  audio/es.m4a …             one per extra language (optional)
  captions/en.vtt …          one per language; the original's are made for you if missing
  chapters/intro.webp …      one thumbnail per chapter (optional)
  lesson.json                titles, description and chapter times per language (optional)
```

`lesson.json` holds what file names can't say. Times are in seconds:

```json
{
  "title": { "en": "What shipped in July", "es": "Novedades de julio" },
  "description": { "en": "Seven updates in two minutes.", "es": "Siete novedades en dos minutos." },
  "chapters": [
    { "start": 0, "image": "chapters/intro.webp", "title": { "en": "Intro", "es": "Introducción" } }
  ]
}
```

A file can be at most 30 GB, and a folder 40 GB with up to 200 files.

To check a folder before you upload it, download `/tools/check-video-folder.mjs` from your academy and run `node check-video-folder.mjs "my-video" --original en --languages en,es`.

[`samples/academy-sample/`](../samples/academy-sample) is a 30-second example with Spanish audio and English and Spanish captions; [`scripts/make-sample-folder.sh`](../scripts/make-sample-folder.sh) rebuilds it (needs ffmpeg and cwebp).

A video without audio in a learner's language plays the original audio with captions in their language (you can change this rule in **Languages**).

## Video delivery: R2 or Cloudflare Stream

Every uploaded video stays in your R2 bucket. **Settings › System › Video delivery** chooses where lessons play from:

- **R2** (the default) plays the uploaded MP4 through the Worker: one file, at the quality you uploaded.
- **Cloudflare Stream** plays adaptive HLS, where the quality follows each learner's connection. A queue job copies each published video from R2 to Stream (Stream fetches a signed link from your academy). A lesson plays from Stream once its copy is ready, and from R2 until then, or if Stream fails in the browser.
  - Playback uses signed tokens. The academy makes a Stream signing key and signs a token per page view, so a lesson plays from Stream only for the people who can watch it from R2.
  - Per-language audio, captions, chapter images and progress keep coming from R2, as before.

To use Stream:

1. Create a Cloudflare API token with **Account › Stream › Edit**.
2. Add it to your Worker as the secret `STREAM_API_TOKEN`. Stream uses `R2_ACCOUNT_ID` as the account; without it, it uses the only account the token can see.
3. In **Settings › System**, choose **Check Stream**, then **Cloudflare Stream**, then **Send existing videos to Stream**. Videos published after that are copied on their own.

Your academy's address must be reachable from the internet, because Stream fetches each video from it. If you point the token at another Cloudflare account, **Send existing videos to Stream** copies everything into the new account. Copies in the old account stay there, and so does their storage cost, until you delete them in that account's Stream dashboard. Deleting a lesson deletes its Stream copy too. Going back to R2 keeps the copies on Stream, and their storage cost, until you delete them in the Stream dashboard.

### What each costs

Cloudflare's prices as of December 2026 ([Stream](https://developers.cloudflare.com/stream/pricing/), [R2](https://developers.cloudflare.com/r2/pricing/)):

|                    | R2                                                                                     | Stream                                                     |
| ------------------ | -------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Storage            | $0.015 per GB-month ($0.0185 for new pay-as-you-go accounts from January 1, 2027)      | $5 a month per 1,000 minutes of video, bought in blocks    |
| Playback           | Free egress. Reads are Class B operations, $0.36 per million                          | $1 per 1,000 minutes watched                               |
| Free each month    | 10 GB-month, 1 million Class A and 10 million Class B operations                      | None                                                       |
| Encoding           | None: plays the file as uploaded                                                       | Free                                                       |

For example, 100 lessons of 5 minutes (500 minutes, around 10 GB at 1080p), watched for 60,000 minutes a month:

- **R2:** storage fits the 10 GB free tier (beyond it, about $0.15 to $0.19 a month), and the reads usually fit the free operations too.
- **Stream:** $5 for storage (one 1,000-minute block) and $60 for delivery, about $65, on top of keeping the R2 copy.

Either way, R2-served video passes through the Worker, so its range requests count toward your Workers usage.

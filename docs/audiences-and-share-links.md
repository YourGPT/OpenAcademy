# Audiences, events and share links

**Audiences** are rule-based lists of learners: progress in a course, last watched, finished a course, passed an exam, certified, where they came from, videos or minutes watched, when they signed up, language, and whether they opted in to course emails. Everyone who matches is in the audience. Only learners who opted in ("Can email") are sent to tools.

Give an audience a webhook URL (any tool that takes JSON, an n8n Webhook node, a Zapier Catch Hook or a Make custom webhook). Every hour the cron puts one message per audience on the job queue, and each message makes one POST:

```json
{
  "event": "audience.sync",
  "audience": { "id": "…", "name": "Stopped mid-course" },
  "total": 186, "count": 121, "part": 1, "parts": 1,
  "people": [{ "email": "ana@example.com", "name": "Ana", "language": "es", "source": "call", "courses": [{ "title": "…", "progress": 60 }] }],
  "added": ["ana@example.com"], "removed": []
}
```

`X-Academy-Signature: sha256=<hex>` is an HMAC-SHA256 of the body with the audience's signing secret. A send that doesn't get a 2xx answer is retried by the queue (3 times, then the dead-letter queue). Lists over 1,000 people go in parts. Audiences can also be exported as CSV, and "Send now" queues a send straight away.

**Events** (`signed_up`, `course_started`, `video_completed`, `course_completed`, `exam_passed`, `certificate_shared`, `tutor_question`, `call_booked`, `link_opened`) are kept 90 days in D1 and feed the Overview. Turn on "Send events to" under Audiences to post new ones to a webhook every hour, with the learner's email and whether they can be emailed.

**Share links** are short addresses such as `/webinar-dec` that open the "Before your call" page or a course, in a set language or the visitor's own, with an optional email gate and an expiry date. Visits are counted, and people who sign up afterwards show as coming from the link.

**Before your call** (`/before-your-call`) shows the videos of a course you pick, what the call covers, and "Ask the tutor". Connect Calendly or Cal.com under **Share links**: each booking then gets a learner record and a personal link (`/b/…`) that shows the meeting, lets them add it to their calendar, reschedule or cancel, and tell the host what to focus on. What they watch on that link is tracked without them signing in. Cal.com adds webhooks in Settings › Developer › Webhooks; Calendly adds them through its API. Google Calendar's booking pages have no webhooks, so use the plain pre-call link there.

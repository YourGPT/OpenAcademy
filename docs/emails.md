# Emails

**Settings › Emails** (Owners and Admins) lists every email with the event that sends it, a switch and an editor.

| Group       | Emails                                                                                                                                                   |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Learners    | Learner invite, welcome, course completed, exam passed (with the certificate), exam not passed, certificate revoked, before your call                    |
| Course news | New video, exam open again, inactivity reminder. Only for learners who opted in to course news                                                           |
| Your team   | What to cover on a call, folder ready for review, folder missing a file, weekly summary (Mondays from 8:00, off until you turn it on) |
| Getting in  | Sign-in code, test code, team invite. Always on, since people can't get in without them                                                                  |

- **The editor** builds an email from blocks (heading, text, button, image, two columns, highlight, divider, space, logo) that you drag into order, with text per language and a live preview at desktop and phone width. Variables such as `{name}` and `{course}` fill in when it's sent; a line whose variable is empty is left out. "Send me a test" sends what's on screen, with sample values, to you only. "Reset to default" brings back the built-in version, which exists in all four languages.
- **Look and timing** sets the colors, logo, footer and the days before the inactivity reminder for every email. Email apps don't show SVG, so an SVG logo is replaced by the academy's name.
- **Unsubscribe.** Every course news email has a link that turns course news off without signing in, and a List-Unsubscribe header for the email app's own button (when `SITE_URL` is https). Learners can turn it back on there or under My learning.
- **Sending.** Each event is stored once in `email_sends` under a key that names it, so an event that repeats doesn't send twice. Each email has its own queue message: one that fails is tried four times and doesn't hold up the rest. When Email Sending's daily limit is reached, the rest wait and the hourly job sends them once the limit allows more. An email that was cut off mid-send is marked failed rather than risking a second copy. "Recent emails" shows the last 15. Addresses are removed from the log after 90 days.

Team notices go to the contact email in Settings › General. The default texts are in `locales/emails/`.

# Exams and certificates

Each course can have one multiple-choice exam. Open **Certification**, pick the course, and add questions one by one or import a CSV:

```csv
id,question,answer_a,answer_b,answer_c,answer_d,correct,why,lesson,chapter
,When does a lesson count as watched?,At 90% of the video,At 50%,When you open it,Only at 100%,A,The academy marks a lesson watched at 90%.,1,2
```

`correct` is A to D, `why` is shown after the exam with a link to rewatch the lesson (its number in the course) and chapter (its number in the lesson). Import the same questions once per language. To translate, export the bank in a language (blank cells where it's missing), fill it in and import it with the `id` column kept.

- Each attempt draws 15 questions from the bank (24 suggested), unseen ones first; 12 right (80%) passes. Three tries, 24 hours apart, with an email when the next try opens for learners who get course emails. All of these can be changed per course.
- The exam unlocks when every published lesson is watched to 90%, and is offered in a language only when every question has it.
- Learners who pass get a certificate with a random ID like `YGA-7K3M-92QD`. The ID is stored in D1, and looking it up is the proof. They can fix their name for 7 days, download the PDF and a 3508 × 2480 image, add it to their LinkedIn profile, and share it on LinkedIn, X or Facebook.
- `/verify/YGA-…` is public: valid, expired, revoked (red) or unknown. Revoking keeps the record and emails the learner.
- A course that has issued certificates can't be deleted, because they'd be deleted with it. Hide it instead: they stay valid.

**Designs.** Four built-in templates (Classic, Modern, Badge, Minimal) or your own artwork with the fields dragged into place, in five colors, landscape or portrait, with your text in each language and up to two signatures. One design for every course, and any course can have its own. The Worker draws every certificate (Satori, then resvg for the image, then pdf-lib for the PDF) on first request and keeps the files in R2. Developers can add templates in code; see [certificates/README.md](../certificates/README.md).

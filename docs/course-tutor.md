# The course tutor

Enter your YourGPT chatbot's widget ID in **Course tutor** (or in the setup wizard). It's on the chatbot's **Integrations** page in YourGPT. The chat opens inside the lesson page, beside each video. On the other pages a chat bubble in the corner opens the same chat, and the conversation goes on from one to the other. The exam has no chat. Links to your academy in the chat open in the same tab. Learners sign in to chat.

With every message the chatbot already knows what's open: the page, what it shows and where its links go, or the lesson, chapter, time and what's being said. The academy gives it to the widget as each message is sent (`context:data`), as `academy_now` with the page's language, and the Agent Persona tells the chatbot how to use it. It isn't saved in the learner's YourGPT profile. You can turn it off under **Course tutor**. The chatbot gets this with Agent Mode on, but not from an autonomous agent in a YourGPT Studio flow.

The chatbot isn't trained on your videos. It reads the rest of what the learner has open through two [AI Copilot Actions](https://docs.yourgpt.ai/chatbot/developer-guide/widget/ai-copilot) that the page answers:

- `get_current_page`: in a lesson, the video's chapters, transcript and where the learner is, with the course's lessons and your other courses. A long transcript comes in parts. On any other page, including the ones you build, it gives the page's text and every course and lesson with its link. Either way it says which courses have an exam and certificate, the rules, and how far the learner is, but never an exam's questions.
- `go_to_time`: plays the video from a moment.

**Course tutor** has the text to copy into YourGPT for both, and the Agent Persona and Restrictions that make the chatbot a tutor. They replace what's there: a support chatbot's own text turns down questions about the video. Use a chatbot that's only for the academy, with Agent Mode on.

The chat's colors, welcome message and layout are set in YourGPT, under **Widget**. The bubble itself is the academy's, in its primary color; to hide it, add `.site-chat { display: none; }` to the custom CSS. The academy uses the widget's embedded mode, as in YourGPT's [web SDK](https://www.npmjs.com/package/@yourgpt/widget-web-sdk).

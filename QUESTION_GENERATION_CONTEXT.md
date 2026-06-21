# Question Generation Context

This document explains how the project decides:

1. what kind of question to ask next
2. what context is used to generate that question
3. how the context changes after each answer

The explanation below is based on the current backend flow in:

- `backend/api.py`
- `backend/manager.py`
- `backend/workflow.py`

---

## 1. High-level idea

The system does **not** ask completely random questions.

Each question is generated from a combination of:

- the candidate's **resume**
- extracted **skills / technologies / projects / subjects**
- the candidate's **name**
- the selected **plan**
- optional **practice section** or **module topic**
- the **current interview stage**
- the candidate's **previous answer**
- the list of **previous questions already asked**
- the list of **topics already covered**

So the AI interviewer is not working from one static prompt. It is working from a **structured interview flow** plus **resume-grounded context**.

---

## 2. Where the context comes from

## Resume data

When the candidate uploads a resume, the backend:

- saves the resume file
- extracts text from the PDF
- stores that text in memory
- extracts structured entities from the resume text

The main stored context is:

- `candidate_name`
- `resume_text`
- `skills_mentioned`
- `technologies_mentioned`
- `projects_mentioned`
- `core_subjects`
- `resume_score` (from ATS analysis, used mainly for reporting)

This happens in the interview manager when the resume is loaded and parsed.

### Result

The question generator can ask:

- about a specific skill listed in the resume
- about a specific project named in the resume
- about a tool / technology mentioned in the resume
- about a subject or domain from the resume

---

## 3. Interview flow control

The system first decides the **category** of the next question before generating the exact wording.

Examples of categories:

- `greeting`
- `warmup`
- `intro`
- `resume_skills`
- `resume_projects`
- `resume_overview`
- `scenario_technical`
- `technical_core`
- `technical_advanced`
- `case_study`
- `scenario_behavioral`
- `scenario_hr`
- `leadership`
- `teamwork`
- `adaptability`
- `future_goals`
- `code`
- `conclusion`

This means the interview follows a planned sequence rather than freestyle random questioning.

### What decides the flow?

The flow changes based on:

- the user's **plan**
- whether it is **practice mode**
- the selected **practice section**
- the selected **module topic**

For example:

- a lighter plan asks a shorter interview sequence
- practice mode can focus only on intro / projects / technical / behavioral
- a module like `System Design` biases technical rounds toward system design topics

---

## 4. How the first question is chosen

When the frontend calls:

- `GET /api/interview/question`

the backend does the following:

1. loads the workflow session
2. syncs plan / practice mode if needed
3. gets the next category from the interview flow
4. generates a question for that category
5. stores the last question and category in workflow state

So the first meaningful question depends on:

- what phase the session is in
- what plan the user has
- whether a module or practice section was selected
- what resume has already been loaded

---

## 5. How the next question is chosen after every answer

When the frontend submits an answer to:

- `POST /api/interview/answer`

the backend does this in order:

1. receives the current question and the user's answer
2. evaluates the answer
3. stores evaluation and transcript
4. gets the next category from the flow
5. generates the next question using the previous answer as context
6. stores answer history in workflow session

So every next question is affected by:

- the **previous answer**
- the **current category**
- all **previous questions**
- all **asked topics**
- the **resume context**

---

## 6. What the question generator actually uses

Inside `generate_question(...)`, the backend builds the prompt from these values:

- `category`
- `current_topic`
- `previous_answer`
- `previous_questions`
- `asked_topics`
- `resume_text`
- extracted resume entities
- `candidate_name`
- `module_topic`

### Resume-grounded categories

For the categories below, the question is strongly based on the resume:

- `resume_skills`
- `resume_projects`
- `resume_overview`
- `scenario_technical`

Examples:

- ask about a skill explicitly listed in the resume
- ask about a named project from the resume
- connect one project with one listed skill
- ask a scenario based on listed projects / tools

### Technical categories

For:

- `technical_core`
- `technical_advanced`

the system uses:

- module topic if selected
- projects mentioned in the resume
- skills mentioned in the resume
- technologies mentioned in the resume

If no useful resume context exists, it falls back to general technical areas like:

- debugging
- code quality
- scalability
- testing
- collaboration

### Behavioral / HR categories

For:

- `scenario_behavioral`
- `scenario_hr`
- `leadership`
- `teamwork`
- `adaptability`
- `future_goals`

the system uses topic buckets such as:

- handling pressure
- conflict resolution
- mentoring
- collaboration
- career growth

If the chosen module is `HR & Leadership`, the topics become more leadership-focused.

### Coding category

For `code` / `coding`, the system usually does not ask an open interview question.
Instead, it transitions the user into the coding editor and coding problem flow.

---

## 7. How repetition is avoided

The backend stores:

- `history` = all previously asked questions
- `asked_topics` = topics already covered

Before returning a new question, it checks:

- whether the question is too similar to a previous question
- whether the topic was already asked

If a duplicate is detected, it tries again.

This is why the system usually avoids asking the same question twice in one session.

---

## 8. How previous answers affect the next question

The previous answer is passed into the generation prompt as:

- `PREVIOUS ANSWER GIVEN BY CANDIDATE`

The prompt explicitly tells the model to:

- acknowledge the answer naturally
- continue conversationally
- ask only one new question
- avoid giving correctness feedback

That means the interviewer tries to sound like a real conversation, not a disconnected questionnaire.

### Example effect

If the user just answered about:

- React
- a project architecture
- a production issue

the next technical question may naturally continue around:

- deeper implementation details
- trade-offs
- debugging decisions
- scalability choices

depending on the active category.

---

## 9. How answers are evaluated

Each submitted answer is evaluated by the backend and stored with:

- score
- correctness
- accuracy
- depth
- clarity
- confidence
- fluency
- knowledge
- feedback
- verbatim transcript

This evaluation is mainly used for:

- reports
- analytics
- preserving session state

It also contributes to adaptive behavior conceptually.

### Important current note

The code calculates a difficulty bucket such as:

- basic
- intermediate
- advanced

However, in the current implementation this difficulty instruction is computed but not clearly injected into the final LLM prompt in a meaningful way.

So in practice, the current questioning is driven much more by:

- category flow
- resume grounding
- previous answers
- module topic
- previously asked topics

than by true score-based difficulty escalation.

---

## 10. Session state / workflow context

The workflow state machine tracks interview progress using states like:

- `CREATED`
- `RESUME_UPLOADED`
- `FACE_VERIFIED`
- `INTERVIEW_IN_PROGRESS`
- `INTERVIEW_FINISHED`

It also stores session context such as:

- last question
- last category
- question count
- previous submitted answers

This workflow state ensures the interview continues in a controlled order and does not jump randomly between stages.

---

## 11. Simple summary

In simple terms, the system asks questions based on:

1. **Where the candidate currently is in the interview flow**
2. **What is written in the candidate's resume**
3. **What plan / practice mode / module topic is active**
4. **What has already been asked**
5. **What the candidate just answered**

So the interview questions are mainly:

- **resume-aware**
- **stage-aware**
- **history-aware**
- **conversation-aware**

and only secondarily influenced by evaluation score.

---

## 12. One-line explanation for presentation

**The platform generates questions by combining interview stage, resume-derived skills/projects, selected module or plan, and the candidate's previous responses, so each session stays structured, relevant, and adaptive.**


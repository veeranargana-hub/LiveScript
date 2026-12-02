# Verification

| Check | Local result |
| --- | --- |
| Frozen npm install, frontend production build and embedded Go executable | Passed |
| TypeScript transcript reconciliation | 2 passed |
| Go race tests | 3 passed, including authorization, credential request schema, 50-viewer delivery, invitation revocation and WER |
| Chromium Playwright integration | 1 passed with fake capture and a mocked provider, including consent, private viewing, correction, pause, resume and microphone release |
| Vite development server and its Go proxy | Passed page, health and owner authorization checks |
| Container build and startup | Passed with the Cloud trust bundle mounted at build time. The nonroot image served the embedded page and health response |
| npm audit | No findings |
| Go vulnerability database | Blocked by the Cloud proxy before advisory retrieval |

The embedded build serves its page and responds to `/healthz` without provider configuration. With the owner password and provider key absent, `/readyz` returns 503 as expected. Provider acceptance of the session options, WebRTC audio delivery, recognition accuracy and an hour-long run remain pending. The tests use zero OpenAI API credit.

Review the Cloud configuration draft before running a new environment from it. A paid integration run needs secure credentials and a user-approved test budget. GitHub publication and production deployment each have a separate approval gate.

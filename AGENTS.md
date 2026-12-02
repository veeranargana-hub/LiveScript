# LiveScript

Use the existing checkout in an isolated Codex cloud task. Create a Git worktree only if the user requests one.

Keep vanilla TypeScript and Go as the application stack. Build the frontend before compiling or testing Go because the executable embeds the resulting assets. Use `npm ci`, `npm run build`, `npm test`, `go test -race ./...`, and `npm run test:e2e`. The browser suite mocks OpenAI. Keep audio on the browser-to-OpenAI path and keep provider credentials and invitation tokens out of logs and source.

Live API tests require authorization and an agreed spending limit. GitHub publication and production deployment each require separate, explicit user approval after local verification.

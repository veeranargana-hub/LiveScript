# LiveScript

LiveScript displays English speech as provisional text and replaces it with final transcript segments as OpenAI completes each turn. The speaker can share an expiring, revocable invitation so viewers receive live text without microphone access.

## Run locally

Install Node 24, Go 1.26.11, and npm. From this directory:

```sh
npm ci
npm run build
go build -o livescript .
./livescript
```

Open `http://127.0.0.1:8080`. Set `LIVESCRIPT_OWNER_PASSWORD` and `OPENAI_API_KEY` securely in the server process environment to enable live recording. Use a strong random owner password and an isolated OpenAI project key. The server serves the interface with no credentials and reports an unavailable live integration via `/readyz`. Set `LIVESCRIPT_ORIGIN` to the exact HTTPS origin in production. See [.env.example](.env.example) for settings. The executable reads the process environment directly.

To use Vite hot reload, run the Go service first, set `LIVESCRIPT_ORIGIN=http://localhost:5173`, and run `npm run dev`. Use the Vite origin consistently for speaker and viewers. When the Go server uses a different port, set `LIVESCRIPT_BACKEND_URL` for Vite to the corresponding loopback URL.

## Use

Confirm participant consent, choose a microphone or a browser-supported shared tab with audio, and select **Start transcription**. Open a private session first if viewers need to follow along. The recording indicator shows the live state. Stop releases the source tracks and closes the peer connection. Copy or download the transcript to retain it. To remove existing viewers and invalidate old links, select **Revoke invitations**.

Audio goes from the speaker's browser to OpenAI under its [API data policies](https://openai.com/enterprise-privacy/). The server handles text and access controls. Shared text stays in memory until the room ends or expires. Each viewer has access to the transcript and can copy it. Treat the invitation as a password.

## Verify

```sh
npm test
go vet ./...
go test -race -v ./...
go build -o livescript .
npx playwright install chromium
npm run test:e2e
```

The browser tests use Chromium fake capture and mock OpenAI. They do not consume API credit. For an installed Chromium, set `LIVESCRIPT_CHROMIUM` to its executable. Test results and remaining live checks are in [Verification](docs/VERIFICATION.md).

[Architecture](ARCHITECTURE.md) · [Performance](docs/PERFORMANCE.md) · [Deployment](docs/DEPLOYMENT.md)

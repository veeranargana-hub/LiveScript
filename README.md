# LiveScript

LiveScript displays English speech as provisional text and replaces it with final transcript segments as OpenAI completes each turn. The speaker can share an expiring, revocable invitation so viewers receive live text without microphone access.

## Run in VS Code

1. Install Node.js 24 (including npm) and Go 1.26.11. Open the LiveScript folder containing `package.json` in VS Code.
2. In the VS Code Explorer, copy `.env.example` to a new file named `.env` in the same folder. Set `LIVESCRIPT_OWNER_PASSWORD` to a password you choose and `OPENAI_API_KEY` to your OpenAI project key. Keep this file private.
3. Choose **Terminal → New Terminal** and run:

   ```sh
   npm ci
   npm start
   ```

4. Open **http://127.0.0.1:8080** in your browser. Keep the terminal running. Press Ctrl+C to stop the app.

## Use

Select **Create session** and sign in with your owner password. Select **Copy invitation**. Confirm that everyone agrees, select **Start microphone**, allow microphone access, and speak. Live transcription uses your OpenAI project.

Open the invitation in a second tab to test viewing, or select **Join session** and paste the full link. Either participant can select **Transcript window** to open a live text-only window. Keep its original tab open. Select **Stop** to end recording and sharing.

A loopback invitation works on your own computer. To invite someone on another device, serve the app at a reachable HTTPS address and set `LIVESCRIPT_ORIGIN` to that exact origin. Open that address before creating the invitation. See [Deployment](docs/DEPLOYMENT.md).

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

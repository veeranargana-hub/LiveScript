# Deployment

Production deployment requires separate approval. Use an HTTPS reverse proxy and set `LIVESCRIPT_ORIGIN` to its public origin. Forward to the loopback-bound Go service, including WebSocket upgrades. If only approved speakers may create rooms and use your OpenAI project, enforce access at the proxy or network layer. Keep secrets in the deployment platform's secret store, or in a permissions-restricted environment file excluded from source control. Configure the environment and use `docker compose config --quiet` to check configuration without printing values. Build and deploy an immutable image for each approved release. In a managed development environment with a trusted HTTPS proxy, BuildKit can mount the system trust bundle with `docker build --secret id=build_ca,src=/etc/ssl/certs/ca-certificates.crt -t livescript:local .`. The build uses the trust bundle during dependency downloads without embedding it in the runtime image.

Example Caddy site:

```caddyfile
live.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

Verify `/healthz`, `/readyz`, TLS, room creation, and live private viewing over separate browser contexts. Disable access logs for sensitive session paths or redact them. Alert on provider failures, readiness failures and restarts. Room-owner credential issuance is limited per room and across the rolling day within a single process. Restarts clear in-memory limits, rooms, cookies and transcripts. Bound real spending using OpenAI project controls and monitoring. Previously issued credentials and direct browser peer connections cannot be forcibly terminated by closing a Go room.

To roll back, restore the previous image digest and its matching configuration, restart the service, and repeat the same health and private-viewing checks. In-memory sessions will end on restart.

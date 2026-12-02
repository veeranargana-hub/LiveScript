FROM node:24.22.3-bookworm-slim AS frontend
WORKDIR /src
COPY package.json package-lock.json ./
RUN --mount=type=secret,id=build_ca \
    if [ -f /run/secrets/build_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/build_ca; fi; \
    npm ci --no-audit --no-fund
COPY index.html tsconfig.json vite.config.ts ./
COPY src ./src
RUN npm run build

FROM golang:1.26.11-bookworm AS backend
WORKDIR /src
COPY go.mod go.sum ./
RUN --mount=type=secret,id=build_ca \
    if [ -f /run/secrets/build_ca ]; then export SSL_CERT_FILE=/run/secrets/build_ca; fi; \
    go mod download
COPY server.go assets.go ./
COPY --from=frontend /src/web/dist ./web/dist
RUN CGO_ENABLED=0 go build -trimpath -o /livescript .

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=backend /livescript /livescript
ENV LIVESCRIPT_ADDR=0.0.0.0:8080
EXPOSE 8080
ENTRYPOINT ["/livescript"]

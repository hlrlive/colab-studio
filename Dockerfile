FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS web
WORKDIR /src/web
RUN npm install --global pnpm@10
COPY web/package.json web/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY web/index.html web/tsconfig.json web/vite.config.ts ./
COPY web/src ./src
RUN pnpm build

FROM --platform=$BUILDPLATFORM golang:1.23-bookworm AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY embed.go ./
COPY assets ./assets
COPY cmd ./cmd
COPY internal ./internal
COPY plugins ./plugins
COPY --from=web /src/internal/webui/dist ./internal/webui/dist
ARG TARGETOS TARGETARCH
RUN CGO_ENABLED=0 GOOS="$TARGETOS" GOARCH="$TARGETARCH" \
    go build -trimpath -ldflags='-s -w' -o /out/colab-studio ./cmd/colab-studio

FROM ghcr.io/astral-sh/uv:0.13.13 AS uv

FROM python:3.12-slim-bookworm
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssh-client \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 10001 colab-studio
COPY --from=uv /uv /usr/local/bin/uv
COPY --from=build /out/colab-studio /usr/local/bin/colab-studio
ENV HOME=/home/colab-studio \
    PYTHON_KEYRING_BACKEND=keyrings.alt.file.PlaintextKeyring \
    COLAB_STUDIO_KEYRING_BACKEND=file
USER colab-studio
WORKDIR /home/colab-studio
EXPOSE 4780
ENTRYPOINT ["colab-studio", "--host", "0.0.0.0"]

# OpenChat without Cloudflare

Runs [OpenChat](https://github.com/OpenChatRun/OpenChat) v1.19.9 in Docker on your own server, with Claude as the assistant. This is the source of the copy at https://talk.sixteen33.com, published as its license asks. It is not an official OpenChat project.

OpenChat is written for Cloudflare Workers. Here the same Worker runs in workerd through Miniflare, and a small adapter answers what Cloudflare would have:

- Answers and translation: the Claude API, with a daily spending limit (`server/ai.mjs`)
- Search: bge-m3 in llama.cpp, with vectors in SQLite (`server/vectors.mjs`)
- Email: any SMTP server
- Queued jobs: a copy on disk, so a restart loses none (`server/jobs.mjs`)
- Page reading: public addresses only (`server/outbound.mjs`)

Changes to OpenChat itself are made in `Dockerfile`: the model's label, a message with an email address or phone number goes to a person (`adapter/leads.sed`), only a person's reply is emailed to a visitor, that email says replies reach the inbox, and the chat button starts in our green (`#1e4535`) instead of OpenChat's blue.

Miniflare is a development tool, and Cloudflare does not support it in production.

## Run it

1. `docker build -f Dockerfile.base -t openchat-src:v1.19.9 .`
2. `node make-env.mjs https://chat.example.com > .env`, then fill in the mail server and `ANTHROPIC_API_KEY`
3. Put `bge-m3.gguf` in `models/`, and make a `data/` folder owned by user 1000
4. `docker network create proxy`, then `docker compose up -d --build`
5. Point a reverse proxy with HTTPS and WebSockets at `openchat:8787`. It must set `X-Real-IP`.
6. Open the address and set up with the `SETUP_CODE` from `.env`

License: AGPL-3.0-or-later, as OpenChat. OpenChat's widget is Apache-2.0. Both texts are in `LICENSES/`.

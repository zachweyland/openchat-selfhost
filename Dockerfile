ARG OPENCHAT_TAG=v1.19.9
FROM openchat-src:${OPENCHAT_TAG}
ARG OPENCHAT_TAG
COPY --chown=node:node adapter/ services/api/selfhost/
# An email address or phone number in a visitor's message goes to a person, or a lead could sit unseen with the assistant (leads.sed).
# Only a person's reply is emailed to a visitor, never the assistant's messages alone.
# The chat button is our green from the start, not OpenChat's blue until the chat has loaded once.
# The dashboard names the model it was told about; here that model is Claude.
RUN sed -i "s/label: 'Llama 3.3 70B'/label: 'Claude'/" packages/core/src/assistant.ts && grep -q "label: 'Claude'" packages/core/src/assistant.ts \
 && sed -i -f services/api/selfhost/leads.sed packages/core/src/assistant.ts && grep -q '? LEAD_THANKS :' packages/core/src/assistant.ts \
 && sed -i "s/noAnswerByEmail: 'Answers to this email are not read.'/noAnswerByEmail: 'You can also reply to this email. It goes to our inbox.'/" packages/core/src/reply-emails.ts && grep -q 'It goes to our inbox' packages/core/src/reply-emails.ts \
 && sed -i 's/const replies = await repliesForEmail(\(.*\));$/const replies = (await repliesForEmail(\1)).filter((reply) => reply.fromAssistant !== 1);/' services/api/src/email/replies.ts && grep -q 'filter((reply) => reply.fromAssistant !== 1)' services/api/src/email/replies.ts \
 && for f in $(grep -rli --include=widget.js 0a57f5 services/api apps/widget --exclude-dir=node_modules); do sed -i 's/#0a57f5/#1e4535/I' $f; done && ! grep -rqi --include=widget.js 0a57f5 services/api --exclude-dir=node_modules \
 && cd services/api && pnpm exec wrangler deploy --dry-run -c selfhost/wrangler.jsonc --outdir ../dist && ls -la dist && test -f dist/entry.js
COPY --chown=node:node server/package.json /app/host/package.json
RUN cd /app/host && npm install --omit=dev --no-audit --no-fund
COPY --chown=node:node server/*.mjs /app/host/
ENV OPENCHAT_VERSION=${OPENCHAT_TAG}
CMD ["node", "/app/host/server.mjs"]

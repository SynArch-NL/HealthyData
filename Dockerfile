FROM node:22-bookworm-slim

WORKDIR /app

ENV NPM_CONFIG_UPDATE_NOTIFIER=false

CMD ["npm", "run", "dev"]

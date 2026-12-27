FROM node:22-bookworm-slim
WORKDIR /app
COPY server.cjs scenario.json ./
USER node
EXPOSE 3000
CMD ["node","server.cjs"]

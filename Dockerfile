FROM node:22-slim
WORKDIR /app
COPY package.json ./
COPY server.js ./
COPY public ./public
COPY seed ./seed
ENV NODE_ENV=production
ENV DATA_DIR=/data
EXPOSE 3000
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]

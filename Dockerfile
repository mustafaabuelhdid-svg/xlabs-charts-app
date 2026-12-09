FROM node:22-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-pip && rm -rf /var/lib/apt/lists/*
RUN pip3 install --no-cache-dir --break-system-packages 'paho-mqtt>=2.0' 'openpyxl>=3.1,<4'
WORKDIR /app
COPY package.json ./
COPY server.js ./
COPY public ./public
COPY scanjob ./scanjob
COPY seed ./seed
COPY modem ./modem
ENV NODE_ENV=production
ENV DATA_DIR=/data
EXPOSE 3000
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]

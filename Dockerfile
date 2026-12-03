FROM node:20-slim
WORKDIR /app
COPY . .
ENV PORT=7860
EXPOSE 7860
CMD ["node", "server.js"]

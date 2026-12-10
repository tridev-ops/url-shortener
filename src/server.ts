import "dotenv/config"
import { buildApp } from './app'
import cors from "@fastify/cors";

const app = buildApp();

app.register(cors, {
  origin: process.env.FRONTEND_URL ? [process.env.FRONTEND_URL] : false,
});

/**
 * Run the server!
 */
const start = async () => {
  try {
    const port = Number(process.env.PORT) || 3000
    const address = await app.listen({
      port,
      host: process.env.HOST || '0.0.0.0',
    })
    app.log.info(`Server listening at ${address}`)
  } catch (err) {
    app.log.error(err)
    process.exit(1)
  }
}
start()
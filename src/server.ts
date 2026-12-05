import "dotenv/config"
import { buildApp } from './app'

const app = buildApp();

app.get('/', async (request, reply) => {
  return { hello: 'world' }
})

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
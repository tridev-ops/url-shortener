// src/app.ts
import Fastify from "fastify";
import routes from "./routes";

export function buildApp() {
    const app = Fastify({
        logger: true
    });
    routes(app);
    return app;
}
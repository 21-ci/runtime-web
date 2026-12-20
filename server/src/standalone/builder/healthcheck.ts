import { request } from "node:http";

const socketPath = process.env.RTWEB_BUILDER_SOCKET;
const req = request({ socketPath, host: socketPath ? undefined : "127.0.0.1", port: socketPath ? undefined : Number(process.env.RTWEB_BUILDER_PORT ?? 8788), path: "/healthz", timeout: 4000 }, (res) => {
  process.exit(res.statusCode === 200 ? 0 : 1);
});
req.on("error", () => process.exit(1));
req.on("timeout", () => process.exit(1));
req.end();

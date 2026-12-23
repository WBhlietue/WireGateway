import { Hono } from "hono";
import { marked } from "marked";
import apiDoc from "../docs/API.md";
import { admin, isAdmin } from "./admin";
import { api, apiError } from "./api";
import { docsPage, loginPage, panelPage } from "./pages";
import { runScheduled } from "./payments";
import type { Env } from "./types";
import { handleWireWebhook } from "./wireWebhook";

const app = new Hono<{ Bindings: Env }>();

app.use("*", async (c, next) => {
  await next();
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
  if (c.req.path.startsWith("/admin")) {
    c.header("X-Frame-Options", "DENY");
    c.header("Cache-Control", "no-store");
  }
});

app.get("/", (c) => c.redirect("/admin"));
app.get("/health", (c) => c.json({ ok: true }));

app.get("/admin", async (c) => {
  if (await isAdmin(c)) return c.html(panelPage());
  return c.html(loginPage(c.req.query("error") === "1", !!c.env.ADMIN_PASSWORD));
});
app.route("/admin", admin);

let docsHtml: string | null = null;
app.get("/docs", async (c) => {
  docsHtml ??= await marked.parse(apiDoc);
  return c.html(docsPage(docsHtml, await isAdmin(c)));
});
app.get("/docs/API.md", (c) => c.text(apiDoc, 200, { "Content-Type": "text/markdown; charset=utf-8" }));

app.post("/webhooks/wire", handleWireWebhook);
app.route("/api/v1", api);

app.notFound((c) => apiError(c, 404, "not_found", "No such route"));
app.onError((err, c) => {
  console.log("unhandled", err.stack);
  return apiError(c, 500, "internal_error", "Unexpected error");
});

export default {
  fetch: app.fetch,
  scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(runScheduled(env, ctx));
  },
} satisfies ExportedHandler<Env>;

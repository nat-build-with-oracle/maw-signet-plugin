// maw display: wraps webrtc-mcp-poc. `start` runs the server (poc.mjs); every other
// subcommand is one MCP tool call against a running server, so a shell, a script or an
// agent without MCP configured can drive the same display.
import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

type InvokeContext = { source: "cli" | string; args: string[] };
type PluginResult = { ok: boolean; output?: string; error?: string };

const ROOT = resolve(import.meta.dir, "..");
const URL_ = (process.env.DISPLAY_MCP_URL || "http://127.0.0.1:7788").replace(/\/$/, "");

const HELP = `maw display: an agent reads and controls a web page over WebRTC

  maw display start [--host H] [--port P]   run the server (prints MCP endpoint + one-time URL)
  maw display open                          new room, prints a one-time URL to open in a browser
  maw display list                          rooms and whether a display is connected
  maw display state    [--room R]           page state as JSON + declared actions
  maw display snapshot [--room R]           accessibility-style tree with refs
  maw display image    [--room R] [--out F] one JPEG frame (default ./display.jpg)
  maw display act <action> ['{"k":"v"}'] [--room R]   run a page-declared action
  maw display tools                         list MCP tools
  maw display call <tool> '<json>'          any tool, raw
  maw display test                          end-to-end check, no browser

  Server URL: DISPLAY_MCP_URL (default http://127.0.0.1:7788)`;

const fail = (error: string): PluginResult => ({ ok: false, error });

async function rpc(method: string, params?: unknown) {
  const r = await fetch(`${URL_}/mcp`, {
    method: "POST",
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const j: any = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}

export function flags(args: string[]) {
  const pos: string[] = [];
  const f: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith("--")) f[args[i].slice(2)] = args[++i] ?? "";
    else pos.push(args[i]);
  }
  return { pos, f };
}

async function tool(name: string, a: Record<string, unknown>, outFile?: string): Promise<PluginResult> {
  const res = await rpc("tools/call", { name, arguments: a });
  const parts: string[] = [];
  for (const c of res.content || []) {
    if (c.type === "image") {
      writeFileSync(outFile || "display.jpg", Buffer.from(c.data, "base64"));
      parts.push(`saved ${outFile || "display.jpg"}`);
    } else parts.push(c.text);
  }
  return { ok: !res.isError, output: res.isError ? undefined : parts.join("\n"), error: res.isError ? parts.join("\n") : undefined };
}

async function run(cmd: string, args: string[], env: Record<string, string> = {}): Promise<number> {
  const p = Bun.spawn([cmd, ...args], { cwd: ROOT, env: { ...process.env, ...env }, stdio: ["inherit", "inherit", "inherit"] });
  return await p.exited;
}

export async function handler(ctx: InvokeContext): Promise<PluginResult> {
  const [sub, ...rest] = ctx.args;
  if (!sub || sub === "help" || sub === "--help") return { ok: true, output: HELP };
  const { pos, f } = flags(rest);
  const room = f.room ? { room: f.room } : {};
  try {
    if (sub === "start") {
      if (!existsSync(join(ROOT, "node_modules", "werift"))) {
        console.error("first run: installing werift (npm ci)");
        if ((await run("npm", ["ci", "--silent"])) !== 0) return fail("npm ci failed");
      }
      const env: Record<string, string> = {};
      if (f.host) env.HOST = f.host;
      if (f.port) env.PORT = f.port;
      const code = await run("node", ["poc.mjs"], env);
      return code === 0 ? { ok: true } : fail(`server exited ${code}`);
    }
    if (sub === "test") return (await run("node", ["test.mjs"])) === 0 ? { ok: true, output: "all passed" } : fail("test failed");
    if (sub === "open") return await tool("display_open", {});
    if (sub === "list") return await tool("display_list", {});
    if (sub === "state") return await tool("display_state", room);
    if (sub === "snapshot") return await tool("display_snapshot", room);
    if (sub === "image") return await tool("display_image", room, f.out);
    if (sub === "act") {
      if (!pos[0]) return fail("usage: maw display act <action> ['{json args}']");
      return await tool("display_act", { ...room, action: pos[0], args: pos[1] ? JSON.parse(pos[1]) : {} });
    }
    if (sub === "tools") return { ok: true, output: (await rpc("tools/list")).tools.map((t: any) => `${t.name}: ${t.description}`).join("\n") };
    if (sub === "call") {
      if (!pos[0]) return fail("usage: maw display call <tool> '<json>'");
      return await tool(pos[0], pos[1] ? JSON.parse(pos[1]) : {}, f.out);
    }
    return fail(`unknown subcommand ${sub}\n\n${HELP}`);
  } catch (e) {
    const m = (e as Error).message;
    return fail(/fetch failed|Unable to connect|ECONNREFUSED/.test(m) ? `no server at ${URL_}: run \`maw display start\`` : m);
  }
}

export default handler;

if (import.meta.main) {
  const r = await handler({ source: "cli", args: process.argv.slice(2) });
  if (r.output) console.log(r.output);
  if (r.error) console.error(r.error);
  process.exit(r.ok ? 0 : 1);
}

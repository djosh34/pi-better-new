// Drives real interactive pi in a terminal against a fake OpenAI-compatible provider on localhost.
import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

type Request = { model: string; reasoning_effort?: string; messages: { role: string; content: unknown }[] };

const requests: Request[] = [];
const server = Bun.serve({
	port: 0,
	hostname: "127.0.0.1",
	async fetch(req) {
		requests.push((await req.json()) as Request);
		const chunk = (delta: object, finish: string | null) =>
			`data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
		const body = chunk({ role: "assistant", content: "pong" }, null) + chunk({}, "stop") + "data: [DONE]\n\n";
		return new Response(body, { headers: { "content-type": "text/event-stream" } });
	},
});

// Throwaway agent dir: saved defaults are model A at low.
const dir = mkdtempSync(join(tmpdir(), "pi-better-new-test-"));
const fake = {
	baseUrl: `http://127.0.0.1:${server.port}/v1`,
	api: "openai-completions",
	apiKey: "fake",
	compat: { thinkingFormat: "openai" },
	models: [{ id: "a", reasoning: true }, { id: "b", reasoning: true }],
};
writeFileSync(join(dir, "models.json"), JSON.stringify({ providers: { fake } }));
writeFileSync(join(dir, "settings.json"), JSON.stringify({ defaultProvider: "fake", defaultModel: "a", defaultThinkingLevel: "low" }));
afterAll(() => (server.stop(true), rmSync(dir, { recursive: true, force: true })));

let screen = "";
// The package directory, loaded the way an install loads it.
const pi = Bun.spawn([process.env.PI_BIN ?? "pi", "--no-session", "--offline", "-e", resolve(import.meta.dir, "..")], {
	cwd: dir,
	env: { PATH: process.env.PATH ?? "", HOME: dir, PI_CODING_AGENT_DIR: dir, PI_OFFLINE: "1", TERM: "xterm-256color" },
	terminal: { cols: 120, rows: 40, data: (_t, bytes) => void (screen += new TextDecoder().decode(bytes)) },
});
afterAll(() => pi.kill());

async function waitFor(done: () => boolean, what: string) {
	for (let i = 0; i < 200 && !done(); i++) await Bun.sleep(50);
	if (!done()) throw new Error(`timed out waiting for ${what}\n--- screen tail ---\n${screen.slice(-2000)}`);
}

// Types a line and submits it. Escape first closes any autocomplete list, which would take the Enter.
async function type(line: string) {
	pi.terminal!.write(line);
	await Bun.sleep(300);
	pi.terminal!.write("\x1b");
	await Bun.sleep(300);
	pi.terminal!.write("\r");
	await Bun.sleep(500);
}

async function send(text: string) {
	const before = requests.length;
	await type(text);
	await waitFor(() => requests.length > before, `a request for "${text}"`);
	return requests[before];
}

// The conversation part of a request: everything but pi's own system prompt.
const turns = (r: Request) => r.messages.filter((m) => m.role !== "system" && m.role !== "developer");

test("a new session keeps model and thinking level, and starts fresh", async () => {
	await waitFor(() => screen.includes("better-new"), "pi to load the extension");
	const first = await send("hello from the start");
	expect([first.model, first.reasoning_effort]).toEqual(["a", "low"]);

	// Switch in the running session, then put an old turn in the conversation.
	await type("/model fake/b");
	await type("/effort high");
	const old = await send("old marker");
	expect([old.model, old.reasoning_effort]).toEqual(["b", "high"]);

	for (const reset of ["/new", "/clear"]) {
		const first = requests.length;
		await type(reset);
		await send(`fresh after ${reset}`);
		const r = requests[first];
		expect([r.model, r.reasoning_effort]).toEqual(["b", "high"]);
		expect(turns(r)).toEqual([{ role: "user", content: [{ type: "text", text: `fresh after ${reset}` }] }]);
	}

	// A level that does not match changes nothing.
	await type("/effort bogus");
	await waitFor(() => screen.includes('Unknown thinking level "bogus"'), "the /effort error");
	const after = await send("after bogus");
	expect([after.model, after.reasoning_effort]).toEqual(["b", "high"]);
}, 60_000);

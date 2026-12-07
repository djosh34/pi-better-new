import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { type ExtensionAPI, ThinkingSelectorComponent } from "@earendil-works/pi-coding-agent";

type Selection = { provider: string; modelId: string; level: ThinkingLevel };

// pi loads the extension again for every new session, so the handoff from the old
// session to the new one lives at module level, not inside the factory.
let handoff: Selection | undefined;

export default function betterNew(pi: ExtensionAPI) {
	// Every new session (/new, /clear, the new-session key) keeps the model and thinking level.
	pi.on("session_shutdown", (event, ctx) => {
		if (event.reason !== "new" || !ctx.model) return;
		handoff = { provider: ctx.model.provider, modelId: ctx.model.id, level: pi.getThinkingLevel() };
	});

	pi.on("session_start", async (event, ctx) => {
		const kept = handoff;
		handoff = undefined;
		if (event.reason !== "new" || !kept) return;
		const model = ctx.modelRegistry.find(kept.provider, kept.modelId);
		// Model first: setting the model resets the thinking level.
		if (model) await pi.setModel(model);
		pi.setThinkingLevel(kept.level);
	});

	// /clear is pi's own /new.
	pi.registerCommand("clear", {
		description: "Start a new session (same as /new)",
		handler: async (_args, ctx) => {
			await ctx.newSession();
		},
	});

	// /effort is pi's own /thinking, without saving a default.
	pi.registerCommand("effort", {
		description: "Set the thinking level (same as /thinking)",
		handler: async (args, ctx) => {
			// The same status line /thinking shows.
			const setLevel = (level: ThinkingLevel) => {
				pi.setThinkingLevel(level);
				ctx.ui.notify(`Thinking level: ${level}`, "info");
			};
			const levels: ThinkingLevel[] = ctx.model ? getSupportedThinkingLevels(ctx.model) : [];
			const wanted = args.trim();
			if (wanted) {
				const level = levels.find((l) => l.toLowerCase() === wanted.toLowerCase());
				if (level) setLevel(level);
				else ctx.ui.notify(`Unknown thinking level "${wanted}". Available levels: ${levels.join(", ")}.`, "error");
				return;
			}
			const level = await ctx.ui.custom<ThinkingLevel | undefined>(
				(_tui, _theme, _keys, done) =>
					new ThinkingSelectorComponent(
						pi.getThinkingLevel(),
						levels,
						(picked) => done(picked),
						() => done(undefined),
						undefined,
						// "medium" is pi's own default when none is set, as in /thinking.
						pi.getSettings().defaultThinkingLevel ?? "medium",
					),
			);
			if (level) setLevel(level);
		},
	});
}

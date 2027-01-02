import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CaptionRequest, fetchCaption } from "../src/download";

// A stand-in for yt-dlp: writes down how it was called, then does what the
// case says for a run from the listing and for a run that opens the video.
let dir: string;
let runs: string;

const WRITE_EN =
	'printf "WEBVTT\\n\\n00:00.000 --> 00:02.000\\nhello\\n" > "$out.en.vtt"';
const RATE_LIMITED =
	"echo \"ERROR: Unable to download video subtitles for 'en': HTTP Error 429: Too Many Requests\" >&2; exit 1";
const BOT_CHECK =
	'echo "ERROR: [youtube] abc: Sign in to confirm you\'re not a bot." >&2; exit 1';

async function ytDlp(fromListing: string, fromUrl: string) {
	const bin = join(dir, "yt-dlp");
	await Bun.write(
		bin,
		`#!/bin/sh
echo "$*" >> "${runs}"
out=""; info=""
while [ $# -gt 0 ]; do
	case "$1" in
		-o) out="\${2%/*}/abc"; shift ;;
		--load-info-json) info="$2"; shift ;;
	esac
	shift
done
if [ -n "$info" ]; then
	cp "$info" "${dir}/info.json"
	${fromListing}
else
	${fromUrl}
fi
`,
	);
	await chmod(bin, 0o755);
	return { bin, args: ["--skip-download", "--retries", "3"] };
}

const request: CaptionRequest = {
	url: "https://www.youtube.com/watch?v=abc",
	videoId: "abc",
	aliases: ["en-orig", "en"],
	missingMessage: "No subtitles available for language: en",
	listing: JSON.stringify({
		id: "abc",
		webpage_url: "https://www.youtube.com/watch?v=abc",
		automatic_captions: { en: [{ url: "https://x.test/en", ext: "vtt" }] },
	}),
};

async function calls(): Promise<string[]> {
	return (await readFile(runs, "utf8")).trim().split("\n");
}

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "yt-dlp-test-"));
	runs = join(dir, "runs");
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

describe("fetchCaption", () => {
	test("reads the track from the listing without opening the video again", async () => {
		const caption = await fetchCaption(
			await ytDlp(WRITE_EN, "exit 9"),
			request,
		);
		expect(caption).toEqual({ transcript: "hello", lang: "en" });

		const [only, ...more] = await calls();
		expect(more).toEqual([]);
		expect(only).toContain("--load-info-json");
		expect(only).toContain("--sub-lang en-orig,en");
		expect(only).not.toContain("youtube.com");
		// A dead address must not use up the request's 90 s: these come after
		// the shared flags, and yt-dlp takes the last one.
		expect(only.lastIndexOf("--retries 0")).toBeGreaterThan(
			only.indexOf("--retries 3"),
		);
		// With the address of the page yt-dlp would open the video by itself.
		const info = await Bun.file(join(dir, "info.json")).json();
		expect(info.webpage_url).toBeUndefined();
		expect(info.automatic_captions.en).toHaveLength(1);
	});

	test.each([
		["a refused address", RATE_LIMITED],
		["a track yt-dlp did not write", "true"],
		["an empty track", 'echo "WEBVTT" > "$out.en.vtt"'],
	])("opens the video again after %s", async (_name, fromListing) => {
		const caption = await fetchCaption(
			await ytDlp(fromListing, WRITE_EN),
			request,
		);
		expect(caption.transcript).toBe("hello");

		const [first, second, ...more] = await calls();
		expect(more).toEqual([]);
		expect(first).toContain("--load-info-json");
		expect(second).toEndWith(request.url);
		expect(second).not.toContain("--load-info-json");
		expect(second).not.toContain("--retries 0");
	});

	test("answers with what opening the video said", async () => {
		const both = await ytDlp(RATE_LIMITED, BOT_CHECK);
		await expect(fetchCaption(both, request)).rejects.toMatchObject({
			code: "BOT_CHECK",
			statusCode: 403,
		});
		const missing = await ytDlp(RATE_LIMITED, "true");
		await expect(fetchCaption(missing, request)).rejects.toMatchObject({
			code: "NO_SUBTITLES",
			message: request.missingMessage,
		});
	});

	test.each([
		["no listing", undefined],
		["a listing that is not JSON", "not json"],
	])("opens the video with %s", async (_name, listing) => {
		const caption = await fetchCaption(await ytDlp("exit 9", WRITE_EN), {
			...request,
			listing,
		});
		expect(caption.transcript).toBe("hello");
		expect(await calls()).toHaveLength(1);
	});
});

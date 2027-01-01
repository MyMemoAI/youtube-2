// Downloading one caption track with yt-dlp. Kept apart from index.ts so it
// can be tested with a stand-in for yt-dlp (`bun test`).
import { $ } from "bun";
import { parseVTT, pickSubtitleFile } from "./captions";
import { parseYtDlpError, TranscriptError } from "./errors";

// How to run yt-dlp: the binary and the flags every run shares.
export interface YtDlp {
	bin: string;
	args: string[];
}

export interface CaptionRequest {
	url: string;
	videoId: string;
	// The `--sub-lang` regexes for the track, best first (see
	// subtitleLangAliases).
	aliases: string[];
	// What to say when yt-dlp wrote no matching file.
	missingMessage: string;
	autoOnly?: boolean;
	// What `--dump-json` printed for this video moments ago, if at hand.
	listing?: string;
}

export interface Caption {
	transcript: string;
	lang: string;
}

// A track that does not answer must leave time for opening the video again
// within the 90 s the whole request has. Later flags win over `args`.
const FROM_LISTING_LIMITS = ["--socket-timeout", "10", "--retries", "0"];

// The listing as a file for `--load-info-json`. Without `webpage_url`, or
// yt-dlp answers a failed download by reading the whole video again by itself;
// fetchCaption decides that.
function listingFile(listing: string): string {
	const info = JSON.parse(listing);
	delete info.webpage_url;
	return JSON.stringify(info);
}

// One yt-dlp run. Throws NO_SUBTITLES with `missingMessage` when yt-dlp wrote
// no matching file (it exits 0 when the requested language is not in its
// listing), and "Transcript is empty" when the file held no text.
async function runYtDlp(
	ytDlp: YtDlp,
	request: CaptionRequest,
	fromListing: boolean,
): Promise<Caption> {
	const { url, videoId, aliases, missingMessage, autoOnly } = request;
	const outputDir = `/tmp/subs/${videoId}_${crypto.randomUUID()}`;
	await $`mkdir -p ${outputDir}`;
	const writeFlags = autoOnly
		? ["--write-auto-sub"]
		: ["--write-sub", "--write-auto-sub"];

	try {
		let source = [url];
		if (fromListing && request.listing) {
			const infoPath = `${outputDir}/info.json`;
			await Bun.write(infoPath, listingFile(request.listing));
			source = [...FROM_LISTING_LIMITS, "--load-info-json", infoPath];
		}
		const result =
			await $`${ytDlp.bin} ${ytDlp.args} ${writeFlags} --sub-lang ${aliases.join(",")} --sub-format vtt -o ${`${outputDir}/%(id)s`} ${source}`
				.nothrow()
				.quiet();

		if (result.exitCode !== 0) {
			throw parseYtDlpError(result.stderr.toString());
		}

		const files: string[] = [];
		for await (const file of new Bun.Glob("*.vtt").scan(outputDir)) {
			files.push(file);
		}
		const picked = pickSubtitleFile(files, videoId, aliases);
		if (!picked) {
			throw new TranscriptError(missingMessage, "NO_SUBTITLES", 404);
		}

		const transcript = parseVTT(
			await Bun.file(`${outputDir}/${picked.file}`).text(),
		);
		if (!transcript.trim()) {
			throw new TranscriptError("Transcript is empty", "NO_SUBTITLES", 404);
		}

		return { transcript, lang: picked.lang };
	} finally {
		await $`rm -rf ${outputDir}`.nothrow();
	}
}

// Download one caption track and parse it.
//
// The listing already holds the address of every track, so the track is read
// from there first: one request and about a second. Opening the video a second
// time takes 5-20 s and about ten requests, each another chance for YouTube to
// ask whether we are a bot. Whatever goes wrong on that short way, the video is
// opened again as before, and that run decides the answer.
export async function fetchCaption(
	ytDlp: YtDlp,
	request: CaptionRequest,
): Promise<Caption> {
	if (request.listing) {
		try {
			return await runYtDlp(ytDlp, request, true);
		} catch (error) {
			console.warn({
				message: "Caption not read from the listing; opening the video again",
				videoId: request.videoId,
				aliases: request.aliases,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}
	return await runYtDlp(ytDlp, request, false);
}

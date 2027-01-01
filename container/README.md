To install dependencies:
```sh
bun install
```

To run:
```sh
bun run dev
```

To test (caption helpers, yt-dlp errors, and the caption download with a
stand-in for yt-dlp):
```sh
bun test
```

open http://localhost:3000

## Which caption track is used

When yt-dlp names the video's language and the video lists a track in that
language, only tracks in that language are tried: a manual one first, then
the original-speech auto track (`<lang>-orig`). Tracks in other languages,
such as the speech of an auto-dubbed audio track (`ar-orig` on a dubbed
English video) or creator-uploaded translations, are tried only when the
video has no track in its own language or its language is unknown.

The track is then read from the address yt-dlp already listed for it
(`src/download.ts`), which takes about a second. Only if that fails is the
video opened a second time (5-20 s, and one more chance of YouTube's bot
check); that run decides the answer.

## Videos without captions

When a video lists no caption track in any language, or every track tried
(the top two by priority, then the original-language track) comes back
missing or empty, `/transcript` downloads its audio and transcribes it with Cloudflare Workers AI Whisper
(`@cf/openai/whisper-large-v3-turbo`, about $0.03 per hour of audio). The
response then has `metadata.subtitleType: "asr"`. This needs two environment
variables, which the Worker passes in from its `CF_ACCOUNT_ID` var and
`CF_API_TOKEN` secret (an API token made from the dashboard's "Workers AI"
template):

```sh
docker run --rm -p 3000:3000 -e CF_ACCOUNT_ID=... -e CF_API_TOKEN=... <image>
curl 'http://localhost:3000/transcript?url=https://www.youtube.com/watch?v=ElAoPhaOhQ0'
```

Without them, such videos get `404 No subtitles available for this video`.
Videos over 2 hours, and live streams that have not ended, are not
transcribed.

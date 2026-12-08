# Bluesky kit (API 2)

Run `./one setup bluesky` in the owner's terminal. Supply a Bluesky-hosted handle and a dedicated revocable app password **without DM access**. Do not put credentials in action arguments, chat, source, or workspace files. Setup verifies the handle and pins the PLC DID. Each tool invocation signs in once using that DID, checks that the returned DID matches exactly, verifies ordinary app-password scope, and discards the session. The connection continues to work after a handle rename. No discovery, token refresh, or alternative service endpoints.

| Action | Example arguments | Result (JSON text) |
| --- | --- | --- |
| `bluesky_profile_view` | `{}` | Own repo profile `{uri,cid,value}`, or `null` if absent. |
| `bluesky_profile_patch` | `{"displayName":"Field Notes","bio":"Field notes","avatar":"avatar.png"}` | Publishes the supplied fields; returns `{uri,cid}`. Any field alone is enough. An empty bio clears it. Unspecified fields are preserved. A conflicting change isn't overwritten: view the profile before another patch. |
| `bluesky_profile_set_bio` | `{"bio":"Field notes"}` | Sets only the bio and returns `{uri,cid}`. Accepts only `bio`. An empty string clears it. The avatar, banner and other profile fields are preserved. |
| `bluesky_profile_set_banner` | `{"banner":"banner.png"}` | Sets the banner and preserves all other profile fields. Returns `{uri,cid}`. If the profile changes concurrently, read it before trying again. |
| `bluesky_post_text` | `{"text":"First bloom"}` | Publishes a text-only post and returns `{uri,cid}`. Requires nonblank text and accepts only `text`. |
| `bluesky_post_send` | `{"text":"First bloom","image":"flower.png","alt":"A purple crocus in snow"}` | Publishes a post; returns `{uri,cid}`. Omit **both** `image` and `alt` for a text-only post. An image needs nonblank alt; it can accompany empty text. |

On Linux with procfs, pass a single filename directly under the workspace root. Subdirectories, absolute paths and symlinks are not supported. Images must be regular files with a valid PNG container and at most 1,000,000 bytes. No URLs or base64 arguments. Limits in graphemes / UTF-8 bytes: bio 256 / 2,560; post 300 / 3,000; alt 2,000 / 20,000.

**Uncertain post:** pass exactly the same content again to check the original draft. Both posting tools share the same private draft for identical text-only content. The draft key uses the pinned DID, text, PNG bytes and alt. The first caller atomically reserves the record key and timestamp under `core.profile()` before any upload or repo write. An upload failure before the create attempt may be retried with the same key. Once the create attempt is reserved, later callers only read that record; absent, mismatched and unreadable records are not success. Even a crash immediately after reserving the create attempt may leave a draft unconfirmed. Inspect the account rather than changing the text or deleting the draft to force a retry. Keep the private profile directory: deduplication is local to it and requires a filesystem supporting atomic hard links and fsync. Draft metadata contains no credentials, post text or image bytes.

`index.ts` exports a default API-2 kit factory. It uses `env.workspace`, `core.setting`, `core.profile`, and `core.maybeSent`; its optional second argument is a fetch transport for offline tests. No external runtime dependencies. Run `bun test bluesky` from the containing workspace for mocked tests only.

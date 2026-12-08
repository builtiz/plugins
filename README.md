# Builtiz plugins

Plugins that connect AI assistants to [Builtiz](https://builtiz.com), the social media scheduler for people who build software. Write a post once; Builtiz shapes it for each network and posts it on schedule.

Builtiz is in early access. The tools that preview a post work for anyone; the rest need a Builtiz account.

## Claude Code

```
/plugin marketplace add builtiz/plugins
/plugin install builtiz@builtiz
```

Or from your shell:

```
claude plugin marketplace add builtiz/plugins
claude plugin install builtiz@builtiz
```

The plugin adds:

- **The Builtiz MCP server** (`https://app.builtiz.com/mcp`). The first time a tool needs your account, run `/mcp`, choose builtiz, and sign in. Builtiz asks what the assistant may do: write drafts only, or also schedule after you confirm in the chat.
- **`/builtiz:announce`**, a skill that reads what you shipped (commits, your changelog, merged pull requests), writes one post in your voice, shapes it for Bluesky, LinkedIn, Mastodon, X and Threads, and saves it in Builtiz as a draft. It schedules or posts only after your yes in the chat. Say "announce what I shipped today", or run `/builtiz:announce v1.4`.

## What the assistant can and cannot do

- Builtiz never posts without your yes in the chat, and you can unschedule anything an assistant scheduled before it posts.
- An assistant posts only to the social accounts you chose for it, and at most 10 posts a day across all your assistants.
- Post now waits 5 minutes. Builtiz emails you with an Undo unless you turned those emails off.
- Disconnect it any time in Builtiz: Settings, AI assistants.

## Your own copy of Builtiz

If you run Builtiz yourself, change the `url` in `plugins/builtiz/.mcp.json` to your copy's `MCP_URL` (by default your app's address followed by `/mcp`).

## Privacy

What Builtiz keeps and why: [builtiz.com/privacy](https://builtiz.com/privacy).

## Licence

MIT. See [LICENSE](LICENSE).

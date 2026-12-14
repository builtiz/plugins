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

- **The Builtiz MCP server** (`https://app.builtiz.com/mcp`). The first time a tool needs your account, sign in. In your terminal, outside Claude Code, run:

  ```
  claude mcp login plugin:builtiz:builtiz
  ```

  Builtiz opens in your browser and asks what the assistant may do. Keep "Schedule after you confirm in the chat" to let it schedule and post. The assistant is told to ask you first. Or choose "Drafts only". Then press Allow. If you added Builtiz before with [the steps on builtiz.com](https://builtiz.com/assistants/claude-code), Claude Code uses that one. Then run `claude mcp login builtiz` instead. Already inside Claude Code? Type `/mcp`, choose Builtiz's server, then "Authenticate". We tested that on an earlier Claude Code.
- **`/builtiz:announce`**, a skill that reads what you shipped (commits, your changelog, merged pull requests), writes one post in your voice, shapes it for each network you've connected, and saves it in Builtiz as a draft. It is told to schedule or post only after your yes in the chat to the exact words, accounts and time it showed you. Say "announce what I shipped today", or run `/builtiz:announce v1.4`.

## Your terminal

```
npx builtiz login
```

Builtiz's own command line: write drafts, schedule posts and see what is scheduled, with no AI assistant. It signs in with a code you type in Builtiz, and schedules only after you say yes in the terminal. How to use it: [cli/README.md](cli/README.md).

## What the assistant can and cannot do

- The assistant is told to schedule or post only after you say yes in the chat to the exact words, accounts and time. Builtiz cannot see your chat, so it adds its own limits: an assistant posts only if you allowed it to, only to the social accounts you chose for it, and at most 10 posts a day across all your assistants.
- Post now waits 5 minutes, and Builtiz emails you a link to undo any assistant post due within the hour, unless you turned those emails off. You can unschedule anything an assistant scheduled before it posts.
- Disconnect it any time in Builtiz: Settings, AI assistants.

## Your own copy of Builtiz

If you run Builtiz yourself, fork this repository, change the `url` in `plugins/builtiz/.mcp.json` to your copy's `MCP_URL` (by default your app's address followed by `/mcp`), and add your fork as the marketplace instead.

## Privacy

The skill reads your git history on your machine. It adds a link to your repository only if you agree to it, builds it only from the github.com address GitHub gives for a public repository (never from your git remote, which can hold a token), and otherwise leaves it out unless you give the link yourself. The words of the post it writes are sent to Builtiz to count and save; your commits and files are not. What Builtiz keeps and why: [builtiz.com/privacy](https://builtiz.com/privacy).

## Licence

MIT. See [LICENSE](LICENSE); the plugin carries its own copy in [plugins/builtiz/LICENSE](plugins/builtiz/LICENSE).
